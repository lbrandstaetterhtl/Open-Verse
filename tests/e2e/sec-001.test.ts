// SEC-001: failed logins by third parties must never punish or lock out the TARGET account.
//
// HTTP part: anonymous wrong-password floods against a victim (anomaly attribution, auto-punishment, login lock).
// In-process part (needs E2E_DATABASE_URL, the database of the server under test): the auto-punishment engine
// never punishes staff accounts, and anomaly de-duplication / rule cooldown hold under parallel calls.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, ADMIN_USER, ADMIN_PASSWORD } from "./client";
import { makeUser, freshClient, uniqueIp } from "./helpers/auth";

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "";
const needsDb = DATABASE_URL ? false : "E2E_DATABASE_URL not set";

// The server modules read these when they are first imported (in-process engine tests).
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.USE_SQLITE = "false";
  process.env.SESSION_SECRET ??= "sec-001-test-secret-0123456789abcdef";
  process.env.DATA_RETENTION_DISABLED = "true";
  process.env.AUTO_PUNISHMENT_DRY_RUN = "false";
}

let pgClient: any = null;
async function q(text: string, values: unknown[] = []): Promise<any[]> {
  if (!pgClient) {
    const pg = (await import("pg")).default;
    pgClient = new pg.Client({ connectionString: DATABASE_URL });
    await pgClient.connect();
  }
  return (await pgClient.query(text, values)).rows;
}

const createdRuleIds: number[] = [];
after(async () => {
  if (DATABASE_URL) {
    if (createdRuleIds.length) await q("update auto_punishment_rules set is_active = 0 where id = any($1)", [createdRuleIds]);
    await pgClient?.end().catch(() => undefined);
    const { closeDb } = await import("../../server/db");
    await closeDb().catch(() => undefined);
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function wrongLogins(username: string, count: number, ip = uniqueIp(), parallel = false): Promise<number[]> {
  const c = new Client(ip);
  await c.refreshCsrf();
  const one = (i: number) => c.post("/api/login", { username, password: `wrong-${i}-${RUN_ID}` }).then((r) => r.status);
  if (parallel) return Promise.all(Array.from({ length: count }, (_, i) => one(i)));
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(await one(i));
  return out;
}

async function addRule(anomalyType: string, action: string, extra: Record<string, unknown> = {}): Promise<number> {
  const [row] = await q(
    `insert into auto_punishment_rules (name, is_active, anomaly_type, severity_threshold, action, action_duration_hours,
       action_reason, escalate_after_count, escalation_window_hours, cooldown_hours, created_at, updated_at)
     values ($1, 1, $2, 'high', $3, $4, 'e2e sec-001', 1, 24, $5, now(), now()) returning id`,
    [`e2e ${anomalyType} ${action}`, anomalyType, action, extra.durationHours ?? 1, extra.cooldownHours ?? 1],
  );
  createdRuleIds.push(row.id);
  return row.id;
}

// ---------------------------------------------------------------------------------------------
describe("SEC-001 failed logins of a third party", () => {
  test("never create anomalies, freezes, bans or executions against the target account", { skip: needsDb }, async () => {
    const victim = await makeUser("s1victim");
    // Every existing account is older than 24 h (the engine's maturity check)
    await q("update users set created_at = now() - interval '3 days' where id = $1", [victim.id]);

    const statuses = await wrongLogins(victim.username, 12, uniqueIp(), true);
    assert.ok(statuses.every((s) => s === 401 || s === 429), statuses.join(","));
    // activity log flush (2 s) + anomaly detection + engine
    await sleep(6000);

    const [u] = await q("select is_frozen, is_shadow_banned from users where id = $1", [victim.id]);
    assert.equal(u.is_frozen, 0, "victim account was frozen by someone else's failed logins");
    assert.equal(u.is_shadow_banned, 0);
    assert.equal((await q("select id from bans where user_id = $1", [victim.id])).length, 0, "ban against the victim");
    assert.equal((await q("select id from auto_punishment_executions where user_id = $1", [victim.id])).length, 0);
    const anomalies = await q("select id from anomaly_events where user_id = $1", [victim.id]);
    assert.equal(anomalies.length, 0, `${anomalies.length} anomalies attributed to the attacked account`);

    // The attempts are still visible: attributed to the source, the target is only named
    const sourceAnomalies = await q(
      "select evidence from anomaly_events where user_id is null and anomaly_type = 'brute_force_login' and created_at > now() - interval '1 minute'",
    );
    assert.ok(sourceAnomalies.length >= 1, "no brute-force anomaly for the attacking source");
  });

  test("the account lock does not lock the real owner out: right password from another address works", async () => {
    const victim = await makeUser("s1lock");
    const attackerIp = uniqueIp();
    const statuses = await wrongLogins(victim.username, 21, attackerIp);
    assert.equal(statuses[20], 429, "the attacking address is throttled for this account");

    const owner = freshClient();
    const res = await owner.login(victim.username, victim.password);
    assert.equal(res.status, 200, `victim locked out from another address: ${res.status}`);

    // Same address, right password: still throttled (the pair is locked)
    const same = new Client(attackerIp);
    assert.equal((await same.login(victim.username, victim.password)).status, 429);
  });

  test("a distributed attack locks unknown devices, but a browser that signed in before still gets in", async () => {
    const victim = await makeUser("s1dist");
    // 4 addresses × 10 wrong passwords: no single address hits its own limit
    for (let i = 0; i < 4; i++) await wrongLogins(victim.username, 10);

    const unknown = freshClient();
    assert.equal((await unknown.login(victim.username, victim.password)).status, 429, "unknown device during an attack");

    // The victim's own browser (it registered and so holds the known-device cookie) signs in again
    const res = await victim.client.login(victim.username, victim.password);
    assert.equal(res.status, 200, `known device locked out: ${res.status} ${await res.text()}`);
  });
});

// ---------------------------------------------------------------------------------------------
describe("SEC-001 auto-punishment engine", () => {
  let engine: typeof import("../../server/services/auto-punishment-engine").autoPunishmentEngine;
  let detector: typeof import("../../server/services/anomaly-detector").anomalyDetector;

  before(async () => {
    if (!DATABASE_URL) return;
    engine = (await import("../../server/services/auto-punishment-engine")).autoPunishmentEngine;
    detector = (await import("../../server/services/anomaly-detector")).anomalyDetector;
  });

  test("never punishes staff accounts (owner, admin), even with a ban rule", { skip: needsDb }, async () => {
    const type = `e2e_staff_${RUN_ID}`;
    await addRule(type, "temp_ban");
    const owner = await makeUser("s1owner");
    const admin = await makeUser("s1admin");
    const user = await makeUser("s1user");
    await q("update users set created_at = now() - interval '3 days' where id = any($1)", [[owner.id, admin.id, user.id]]);
    await q("update users set role = 'owner', is_admin = 1 where id = $1", [owner.id]);
    await q("update users set role = 'admin', is_admin = 1 where id = $1", [admin.id]);
    try {
      for (const id of [owner.id, admin.id, user.id]) {
        await engine.evaluate({ userId: id, anomalyType: type, severity: "critical", evidence: {} });
      }
      const banned = (await q("select user_id from bans where user_id = any($1) and is_active = 1", [[owner.id, admin.id, user.id]])).map((r) => r.user_id);
      assert.ok(!banned.includes(owner.id), "owner was banned automatically");
      assert.ok(!banned.includes(admin.id), "admin was banned automatically");
      assert.ok(banned.includes(user.id), "control: an ordinary account is banned by the same rule");
    } finally {
      await q("update bans set is_active = 0 where user_id = any($1)", [[owner.id, admin.id, user.id]]);
      await q("update users set role = 'user', is_admin = 0 where id = any($1)", [[owner.id, admin.id]]);
    }
  });

  test("parallel anomalies for one subject are de-duplicated to one", { skip: needsDb }, async () => {
    const u = await makeUser("s1dedup");
    const type = `e2e_dedup_${RUN_ID}`;
    await Promise.all(
      Array.from({ length: 20 }, () =>
        detector.createAnomaly({
          userId: u.id, type, severity: "high", title: "t", description: "d", triggerValue: 1, thresholdValue: 1, autoAction: "none", evidence: {},
        }),
      ),
    );
    const rows = await q("select id from anomaly_events where user_id = $1 and anomaly_type = $2", [u.id, type]);
    assert.equal(rows.length, 1, `${rows.length} anomalies instead of 1`);
  });

  test("the rule cooldown holds for parallel evaluations", { skip: needsDb }, async () => {
    const u = await makeUser("s1cool");
    await q("update users set created_at = now() - interval '3 days' where id = $1", [u.id]);
    const type = `e2e_cool_${RUN_ID}`;
    const ruleId = await addRule(type, "warn", { cooldownHours: 2 });
    await Promise.all(Array.from({ length: 6 }, () => engine.evaluate({ userId: u.id, anomalyType: type, severity: "critical", evidence: {} })));
    const rows = await q("select id from auto_punishment_executions where rule_id = $1 and user_id = $2", [ruleId, u.id]);
    assert.equal(rows.length, 1, `${rows.length} executions inside one cooldown`);
  });
});
