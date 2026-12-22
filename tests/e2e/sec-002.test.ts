// SEC-002: staff actions on accounts follow one hierarchy rule (server/utils/permissions.ts accountActionDenial):
// nobody acts on an owner except owners, an admin acts on another admin only when holding every permission the
// target holds, nobody lifts sanctions on themselves, and bans placed by an owner are lifted by owners only.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, makeAdmin, getUserRow } from "./helpers/admin";

const ALL = ["dashboard", "users", "reports", "groups", "security", "auto_punishment", "logs", "analytics", "performance", "tickets", "stress_test", "settings"];
const cleanup = new Cleanup();
let owner: Client;

async function activeBansOf(userId: number): Promise<any[]> {
  const list = await (await owner.get("/api/admin/bans")).json();
  return list.filter((b: any) => b.userId === userId && b.isActive);
}

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  const o = await ownerSession();
  for (const id of cleanup.users) for (const b of await activeBansOf(id).catch(() => [])) cleanup.bans.add(b.id);
  await cleanup.run(o);
});

describe("SEC-002 account hierarchy", () => {
  test("a users-only admin cannot freeze, edit, ban, bulk-ban or delete an admin holding more permissions", async () => {
    const attacker = await makeAdmin(owner, cleanup, "s2att", ["users"]);
    const victim = await makeAdmin(owner, cleanup, "s2vic", ALL);

    const freeze = await attacker.client.patch(`/api/admin/users/${victim.id}`, { isFrozen: 1 });
    assert.equal(freeze.status, 403);
    assert.equal((await freeze.json()).code, "RANK_PROTECTED");
    assert.equal((await attacker.client.patch(`/api/admin/users/${victim.id}`, { email: `evil_${RUN_ID}@e2e.test`, karma: -1000 })).status, 403);
    assert.equal((await attacker.client.post(`/api/admin/users/${victim.id}/ban`, { reason: "x" })).status, 403);
    const bulk = await (await attacker.client.post("/api/admin/bulk/users", { user_ids: [victim.id], action: "ban", reason: "x" })).json();
    assert.equal(bulk.success, 0);
    assert.equal(bulk.failed, 1);
    assert.equal((await attacker.client.delete(`/api/admin/users/${victim.id}`)).status, 403);

    const row = await getUserRow(owner, victim.id);
    assert.equal(row.isFrozen, 0);
    assert.equal(row.isBanned, false);
    assert.notEqual(row.email, `evil_${RUN_ID}@e2e.test`);
    assert.equal((await victim.client.get("/api/user")).status, 200);
  });

  test("a security-only admin cannot account-ban an admin holding more permissions", async () => {
    const attacker = await makeAdmin(owner, cleanup, "s2sec", ["security"]);
    const victim = await makeAdmin(owner, cleanup, "s2secv", ["security", "users"]);
    const res = await attacker.client.post("/api/admin/bans", { ban_type: "account", user_id: victim.id, reason: "x" });
    if (res.status === 200) cleanup.bans.add((await res.json()).id);
    assert.equal(res.status, 403);
    assert.equal((await victim.client.get("/api/user")).status, 200);
  });

  test("bans placed by an owner are lifted by owners only", async () => {
    const usersAdmin = await makeAdmin(owner, cleanup, "s2unb", ["users"]);
    const secAdmin = await makeAdmin(owner, cleanup, "s2unbs", ["security"]);
    const rogue = await uniqueUser("s2rogue");
    cleanup.users.add(rogue.id);
    const ban = await owner.post(`/api/admin/users/${rogue.id}/ban`, { reason: `e2e ${RUN_ID}` });
    await expectStatus(ban, 200);
    const banId = (await ban.json()).id;
    cleanup.bans.add(banId);

    const unban = await usersAdmin.client.post(`/api/admin/users/${rogue.id}/unban`, {});
    assert.equal(unban.status, 403);
    assert.equal((await unban.json()).code, "OWNER_BAN");
    assert.equal((await secAdmin.client.patch(`/api/admin/bans/${banId}/revoke`, { reason: "x" })).status, 403);
    const bulk = await (await usersAdmin.client.post("/api/admin/bulk/users", { user_ids: [rogue.id], action: "unban", reason: "x" })).json();
    assert.equal(bulk.success, 0);
    assert.equal((await activeBansOf(rogue.id)).length, 1);
    assert.ok([401, 403].includes((await new Client().login(rogue.username, rogue.password)).status));
  });

  test("nobody lifts sanctions on themselves", async () => {
    const admin = await makeAdmin(owner, cleanup, "s2self", ["users"]);
    await expectStatus(await owner.post("/api/admin/bulk/users", { user_ids: [admin.id], action: "shadow", reason: `e2e ${RUN_ID}`, duration_hours: 1 }), 200);

    const bulk = await (await admin.client.post("/api/admin/bulk/users", { user_ids: [admin.id], action: "unban", reason: "x" })).json();
    assert.equal(bulk.success, 0);
    const patch = await admin.client.patch(`/api/admin/users/${admin.id}`, { isShadowBanned: 0 });
    assert.equal(patch.status, 403);
    assert.equal((await patch.json()).code, "SELF_SANCTION");
    assert.equal((await getUserRow(owner, admin.id)).isShadowBanned, 1);
    assert.equal((await activeBansOf(admin.id)).length, 1);
  });

  test("allowed actions still work: admins act on users and on admins with fewer permissions, owners on admins", async () => {
    const usersAdmin = await makeAdmin(owner, cleanup, "s2ok", ["users", "dashboard"]);
    const lesser = await makeAdmin(owner, cleanup, "s2less", ["users"]);
    const user = await uniqueUser("s2user");
    cleanup.users.add(user.id);

    await expectStatus(await usersAdmin.client.patch(`/api/admin/users/${user.id}`, { isFrozen: 1 }), 200);
    await expectStatus(await usersAdmin.client.patch(`/api/admin/users/${user.id}`, { isFrozen: 0 }), 200);
    await expectStatus(await usersAdmin.client.patch(`/api/admin/users/${lesser.id}`, { verified: 1 }), 200);
    const ban = await usersAdmin.client.post(`/api/admin/users/${lesser.id}/ban`, { reason: `e2e ${RUN_ID}` });
    await expectStatus(ban, 200);
    cleanup.bans.add((await ban.json()).id);
    await expectStatus(await usersAdmin.client.post(`/api/admin/users/${lesser.id}/unban`, {}), 200);
    assert.equal((await activeBansOf(lesser.id)).length, 0);

    const full = await makeAdmin(owner, cleanup, "s2full", ALL);
    await expectStatus(await owner.patch(`/api/admin/users/${full.id}`, { isFrozen: 1 }), 200);
    await expectStatus(await owner.patch(`/api/admin/users/${full.id}`, { isFrozen: 0 }), 200);
  });
});
