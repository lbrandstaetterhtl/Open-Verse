// SEC-046: auto-punishment actions that do nothing must not be booked as success; ip_ban / hardware_ban must
// act on the anomaly's source; severity thresholds low/medium (allowed by the rule schema) must work.
// In-process engine against the database of the server under test (E2E_DATABASE_URL).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { RUN_ID } from "./client";
import { makeUser } from "./helpers/auth";

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "";
const needsDb = DATABASE_URL ? false : "E2E_DATABASE_URL not set";

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.USE_SQLITE = "false";
  process.env.SESSION_SECRET ??= "sec-046-test-secret-0123456789abcdef";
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

const ruleIds: number[] = [];
const banIds: number[] = [];
let engine: typeof import("../../server/services/auto-punishment-engine").autoPunishmentEngine;

before(async () => {
  if (!DATABASE_URL) return;
  engine = (await import("../../server/services/auto-punishment-engine")).autoPunishmentEngine;
});
after(async () => {
  if (!DATABASE_URL) return;
  if (ruleIds.length) await q("update auto_punishment_rules set is_active = 0 where id = any($1)", [ruleIds]);
  if (banIds.length) await q("update bans set is_active = 0 where id = any($1)", [banIds]);
  await pgClient?.end().catch(() => undefined);
  const { closeDb } = await import("../../server/db");
  await closeDb().catch(() => undefined);
});

async function addRule(anomalyType: string, action: string, severityThreshold = "high"): Promise<number> {
  const [row] = await q(
    `insert into auto_punishment_rules (name, is_active, anomaly_type, severity_threshold, action, action_duration_hours,
       action_reason, escalate_after_count, escalation_window_hours, cooldown_hours, created_at, updated_at)
     values ($1, 1, $2, $3, $4, 1, 'e2e sec-046', 1, 24, 1, now(), now()) returning id`,
    [`e2e ${anomalyType} ${action}`, anomalyType, severityThreshold, action],
  );
  ruleIds.push(row.id);
  return row.id;
}

async function addAnomaly(userId: number | null, type: string, evidence: Record<string, unknown> = {}): Promise<number> {
  const [row] = await q(
    `insert into anomaly_events (user_id, anomaly_type, severity, title, description, evidence, status, created_at, updated_at)
     values ($1, $2, 'critical', 't', 'd', $3, 'open', now(), now()) returning id`,
    [userId, type, JSON.stringify(evidence)],
  );
  return row.id;
}

const randomIp = () => `198.51.${crypto.randomInt(0, 256)}.${crypto.randomInt(1, 255)}`;

describe("SEC-046 auto-punishment actions", () => {
  test("ip_ban acts on the source address of an anomaly", { skip: needsDb }, async () => {
    const type = `e2e_ip_${RUN_ID}`;
    const ruleId = await addRule(type, "ip_ban");
    const ip = randomIp();
    const anomalyId = await addAnomaly(null, type, { source: `ip:${ip}`, ip });
    await engine.evaluate({ id: anomalyId, userId: null, anomalyType: type, severity: "critical", evidence: { source: `ip:${ip}` }, ipAddress: ip });
    const bans = await q("select id from bans where ban_type = 'ip' and ip_address = $1 and is_active = 1", [ip]);
    banIds.push(...bans.map((b) => b.id));
    assert.equal(bans.length, 1, "no ip ban for the source address");
    const [exec] = await q("select success from auto_punishment_executions where rule_id = $1", [ruleId]);
    assert.equal(exec?.success, 1);
  });

  test("hardware_ban bans the source device", { skip: needsDb }, async () => {
    const type = `e2e_hw_${RUN_ID}`;
    await addRule(type, "hardware_ban");
    const device = crypto.randomBytes(16).toString("hex");
    await engine.evaluate({ userId: null, anomalyType: type, severity: "critical", evidence: {}, ipAddress: randomIp(), deviceFingerprint: device });
    const bans = await q("select id from bans where ban_type = 'hardware' and device_fingerprint = $1 and is_active = 1", [device]);
    banIds.push(...bans.map((b) => b.id));
    assert.equal(bans.length, 1, "hardware_ban did nothing");
  });

  test("an action without a target is booked as failure and leaves the anomaly open", { skip: needsDb }, async () => {
    const u = await makeUser("s46acct");
    const type = `e2e_noip_${RUN_ID}`;
    const ruleId = await addRule(type, "ip_ban");
    const anomalyId = await addAnomaly(u.id, type);
    await engine.evaluate({ id: anomalyId, userId: u.id, anomalyType: type, severity: "critical", evidence: {} });
    const [exec] = await q("select success, error_message from auto_punishment_executions where rule_id = $1", [ruleId]);
    assert.ok(exec, "no execution recorded");
    assert.equal(exec.success, 0, "ip_ban without an address booked as success");
    assert.match(exec.error_message ?? "", /^[A-Z_]+$/);
    const [anomaly] = await q("select status from anomaly_events where id = $1", [anomalyId]);
    assert.equal(anomaly.status, "open", "anomaly marked resolved although nothing happened");
  });

  test("severity thresholds low and medium are honoured", { skip: needsDb }, async () => {
    const u = await makeUser("s46sev");
    await q("update users set created_at = now() - interval '3 days' where id = $1", [u.id]);
    const lowType = `e2e_low_${RUN_ID}`;
    const lowRule = await addRule(lowType, "warn", "low");
    await engine.evaluate({ userId: u.id, anomalyType: lowType, severity: "info", evidence: {} });
    assert.equal((await q("select id from auto_punishment_executions where rule_id = $1", [lowRule])).length, 1, "low threshold ignored an info anomaly");

    const medType = `e2e_med_${RUN_ID}`;
    const medRule = await addRule(medType, "warn", "medium");
    await engine.evaluate({ userId: u.id, anomalyType: medType, severity: "info", evidence: {} });
    assert.equal((await q("select id from auto_punishment_executions where rule_id = $1", [medRule])).length, 0, "medium threshold fired for info");
  });
});
