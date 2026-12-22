// SEC-021: IP and device bans must not lock out owners, higher-ranked staff or the caller. Creation side
// (server/routes/admin.ts createBan): an address used by such staff in the last 30 days (activity log) or the
// caller's own address / device is refused.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, makeAdmin, testNetIp } from "./helpers/admin";

const ALL = ["dashboard", "users", "reports", "groups", "security", "auto_punishment", "logs", "analytics", "performance", "tickets", "stress_test", "settings"];
const cleanup = new Cleanup();
let owner: Client;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ban(c: Client, body: Record<string, unknown>): Promise<Response> {
  const res = await c.post("/api/admin/bans", { reason: `e2e ${RUN_ID}`, ...body });
  if (res.status === 200) cleanup.bans.add((await res.clone().json()).id);
  return res;
}

before(async () => {
  owner = await ownerSession();
  // an action the activity log records with the owner's address
  await expectStatus(await owner.patch("/api/admin/users/2147483000", { displayName: "x" }), 404);
  await owner.post("/api/admin/groups", { name: `s21_${RUN_ID}`, permissions: "[]" }).then(async (r) => {
    if (r.status === 201) cleanup.groups.add((await r.json()).id);
  });
});

after(async () => {
  await cleanup.run(await ownerSession());
});

describe("SEC-021 IP and device bans", () => {
  test("a security admin cannot IP-ban an owner's address, their own, or that of an admin with more permissions", async () => {
    const sec = await makeAdmin(owner, cleanup, "s21sec", ["security"]);
    const senior = await makeAdmin(owner, cleanup, "s21sen", ALL);
    // the senior admin does something that is logged with their address
    await senior.client.post("/api/admin/groups", { name: `s21b_${RUN_ID}`, permissions: "[]" }).then(async (r) => {
      if (r.status === 201) cleanup.groups.add((await r.json()).id);
    });
    // the activity log is written in batches (every 2 s)
    await sleep(3000);

    const ownerBan = await ban(sec.client, { ban_type: "ip", ip_address: owner.ip });
    assert.equal(ownerBan.status, 403);
    assert.equal((await ownerBan.json()).code, "STAFF_ADDRESS_PROTECTED");
    await expectStatus(await owner.get("/api/admin/bans?limit=1"), 200);

    const self = await ban(sec.client, { ban_type: "ip", ip_address: sec.client.ip });
    assert.equal(self.status, 403);
    assert.equal((await self.json()).code, "SELF_BAN");
    assert.equal((await ban(sec.client, { ban_type: "ip", ip_address: senior.client.ip })).status, 403);

    // an ordinary address can still be banned
    await expectStatus(await ban(sec.client, { ban_type: "ip", ip_address: testNetIp() }), 200);
  });

  test("nobody bans their own device", async () => {
    const sec = await makeAdmin(owner, cleanup, "s21dev", ["security"]);
    const device = sec.client.cookies.get("ov_device");
    assert.ok(device, "login issued a device id");
    const res = await ban(sec.client, { ban_type: "hardware", device_fingerprint: device });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "SELF_BAN");
  });
});
