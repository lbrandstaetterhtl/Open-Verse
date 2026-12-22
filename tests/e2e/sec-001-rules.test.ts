// SEC-001 (defence in depth, admin side): auto-punishment rules whose action sanctions (freeze, bans) can only be
// created or changed by staff who also hold the "users" and "security" permissions. All rules created here are
// inactive and watch an anomaly type that never occurs; `after` deletes them.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, makeAdmin } from "./helpers/admin";

const cleanup = new Cleanup();
let owner: Client;
const rule = (action: string) => ({ name: `s1r ${action} ${RUN_ID}`, anomalyType: `never_${RUN_ID}`, action, actionReason: "e2e", isActive: 0 });

async function created(res: Response): Promise<number> {
  const body = await res.json();
  if (body?.id) cleanup.rules.add(body.id);
  return body?.id;
}

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  await cleanup.run(await ownerSession());
});

describe("SEC-001 sanction rules", () => {
  test("an auto_punishment-only admin cannot create or edit sanction rules, but may manage warn rules", async () => {
    const ap = await makeAdmin(owner, cleanup, "s1rap", ["auto_punishment"]);
    for (const action of ["freeze", "temp_ban", "permanent_ban", "shadow_ban", "ip_ban", "hardware_ban"]) {
      const res = await ap.client.post("/api/admin/auto-punishments/rules", rule(action));
      if (res.status === 200) await created(res);
      assert.equal(res.status, 403, `${action} rule must be refused`);
    }
    const warn = await ap.client.post("/api/admin/auto-punishments/rules", rule("warn"));
    await expectStatus(warn, 200);
    const warnId = await created(warn);
    const escalate = await ap.client.patch(`/api/admin/auto-punishments/rules/${warnId}`, { action: "permanent_ban" });
    assert.equal(escalate.status, 403);
    assert.equal((await escalate.json()).code, "SANCTION_RULE_FORBIDDEN");
    await expectStatus(await ap.client.patch(`/api/admin/auto-punishments/rules/${warnId}`, { cooldownHours: 7 }), 200);

    // a sanction rule set up by the owner cannot be edited or re-activated by the auto_punishment-only admin
    const ownerRule = await owner.post("/api/admin/auto-punishments/rules", rule("freeze"));
    await expectStatus(ownerRule, 200);
    const ownerRuleId = await created(ownerRule);
    assert.equal((await ap.client.patch(`/api/admin/auto-punishments/rules/${ownerRuleId}`, { isActive: true })).status, 403);
    assert.equal((await ap.client.patch("/api/admin/auto-punishments/rules/999999999", { isActive: true })).status, 404);
  });

  test("staff holding users and security may create sanction rules", async () => {
    const full = await makeAdmin(owner, cleanup, "s1rfull", ["auto_punishment", "users", "security"]);
    const res = await full.client.post("/api/admin/auto-punishments/rules", rule("temp_ban"));
    await expectStatus(res, 200);
    const id = await created(res);
    await expectStatus(await full.client.patch(`/api/admin/auto-punishments/rules/${id}`, { action: "freeze" }), 200);
  });
});
