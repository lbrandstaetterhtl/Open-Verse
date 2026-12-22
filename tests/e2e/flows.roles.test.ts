// Phase 0 characterization tests: roles, admin user actions, bans/freezes and post moderation — only the
// behaviours the existing suites (api, auth-account, authz, admin.fix, core.fix, content, attacks/*) do not
// already pin down. Login/session, CSRF, ban enforcement, ban registry permissions, owner protection against
// admins, group permission rules and post/comment basics were already well covered; added here:
//
//  1. Role changes apply to a RUNNING session in both directions (user → admin → admin+group → owner → admin →
//     user): /api/user role, staff routes (404 for users, 403 without the permission, 200 with it) and an
//     owner-only route (DELETE /api/tickets/:id) — existing tests only covered group changes, not role changes.
//  2. isAdmin and role are kept in sync by PATCH /api/admin/users/:id (isAdmin 1 → admin, 0 → user).
//  3. An owner can demote another owner, whose running session loses owner-only routes at once.
//  4. The last owner cannot be demoted (api.test.ts names this in a test title but never checks it). Needs
//     E2E_DATABASE_URL to make sure there is exactly one owner and to restore the role if the guard fails.
//  5. Self-protection: nobody deletes an owner through the dashboard (also not an owner), admins cannot delete
//     themselves (SELF_DELETE), an owner cannot ban themselves (SELF_BAN, checked before OWNER_PROTECTED).
//  6. Freezes with an end date: a future frozenUntil blocks writes, a past one is lifted on the next request
//     (isFrozen/frozenUntil/freezeReason cleared).
//  7. Post/comment moderation is role based: an admin WITHOUT any group permission deletes an ordinary user's
//     and another admin's posts and comments (canDeleteContent); a user cannot delete an admin's post.
//
// test.todo entries mark behaviour that looks like a bug (see the BUG? text for the evidence).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, ADMIN_USER, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, makeAdmin, makeOwner, createGroup, getUserRow, type TestUser } from "./helpers/admin";

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "";
const cleanup = new Cleanup();
let owner: Client;
let ownerId: number;

let pg: any;
async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  if (!pg) {
    const { default: P } = await import("pg");
    pg = new P.Client({ connectionString: DATABASE_URL });
    await pg.connect();
  }
  return (await pg.query(text, params)).rows;
}

async function user(prefix: string): Promise<TestUser> {
  const u = await uniqueUser(prefix);
  cleanup.users.add(u.id);
  return u;
}

/** A short post by a fresh client session of `u` (the post cooldown is per user, so each user posts once). */
async function postBy(u: TestUser): Promise<number> {
  const res = await u.client.post("/api/posts", { title: `Roles ${RUN_ID}`, content: `post of ${u.username}`, category: "discussion" });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

async function commentBy(u: TestUser, postId: number): Promise<number> {
  const res = await u.client.post("/api/comments", { postId, content: `comment of ${u.username}` });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

before(async () => {
  owner = await ownerSession();
  ownerId = (await (await owner.get("/api/user")).json()).id;
});

after(async () => {
  const o = await ownerSession();
  const bans = await (await o.get("/api/admin/bans")).json().catch(() => []);
  for (const b of Array.isArray(bans) ? bans : []) if (cleanup.users.has(b.userId) && b.isActive) cleanup.bans.add(b.id);
  await cleanup.run(o);
  await pg?.end();
});

// ---------------------------------------------------------------------------------------------
describe("roles: changes apply to the running session", () => {
  test("user → admin → admin with group → owner → admin → user, without logging in again", async () => {
    const u = await user("frlc");
    const groupId = await createGroup(owner, cleanup, "frlc_dash", ["dashboard"]);
    const role = async () => (await (await u.client.get("/api/user")).json()).role;
    const stats = async () => (await u.client.get("/api/admin/stats")).status;
    const usersList = async () => (await u.client.get("/api/admin/users")).status;
    // owner-only route; the id does not exist, so an owner gets 404 from the handler
    const ownerOnly = async () => (await u.client.delete("/api/tickets/2147483000")).status;

    assert.equal(await role(), "user");
    assert.deepEqual([await stats(), await usersList(), await ownerOnly()], [404, 404, 404]);

    await expectStatus(await owner.patch(`/api/admin/users/${u.id}`, { role: "admin" }), 200);
    assert.equal(await role(), "admin");
    assert.deepEqual([await stats(), await usersList(), await ownerOnly()], [403, 403, 403], "admin without a group");

    await expectStatus(await owner.patch(`/api/admin/users/${u.id}`, { adminGroupId: groupId }), 200);
    assert.deepEqual([await stats(), await usersList(), await ownerOnly()], [200, 403, 403], "admin with the dashboard group");

    await expectStatus(await owner.patch(`/api/admin/users/${u.id}`, { role: "owner" }), 200);
    assert.equal(await role(), "owner");
    assert.deepEqual([await stats(), await usersList(), await ownerOnly()], [200, 200, 404], "owner");

    await expectStatus(await owner.patch(`/api/admin/users/${u.id}`, { role: "admin" }), 200);
    assert.deepEqual([await stats(), await usersList(), await ownerOnly()], [200, 403, 403], "back to admin (group kept)");

    await expectStatus(await owner.patch(`/api/admin/users/${u.id}`, { role: "user" }), 200);
    assert.equal(await role(), "user");
    assert.deepEqual([await stats(), await usersList(), await ownerOnly()], [404, 404, 404], "demoted to user");
    assert.equal((await getUserRow(owner, u.id)).isAdmin, 0);
  });

  test("isAdmin and role stay in sync", async () => {
    const u = await user("frsy");
    let res = await owner.patch(`/api/admin/users/${u.id}`, { isAdmin: 1 });
    await expectStatus(res, 200);
    let row = await res.json();
    assert.equal(row.role, "admin");
    assert.equal(row.isAdmin, 1);
    assert.equal((await u.client.get("/api/admin/stats")).status, 403, "isAdmin made the account staff");
    res = await owner.patch(`/api/admin/users/${u.id}`, { isAdmin: 0 });
    row = await res.json();
    assert.equal(row.role, "user");
    assert.equal(row.isAdmin, 0);
    // isAdmin true on an owner keeps the owner role
    const o2 = await makeOwner(owner, cleanup, "frsyo");
    row = await (await owner.patch(`/api/admin/users/${o2.id}`, { isAdmin: 1 })).json();
    assert.equal(row.role, "owner");
  });

  test("an owner demotes another owner, whose session loses owner rights immediately", async () => {
    const o2 = await makeOwner(owner, cleanup, "frdm");
    assert.equal((await o2.client.delete("/api/tickets/2147483000")).status, 404);
    await expectStatus(await owner.patch(`/api/admin/users/${o2.id}`, { role: "admin" }), 200);
    assert.equal((await o2.client.delete("/api/tickets/2147483000")).status, 403);
    // as an admin without permissions they cannot undo it
    assert.equal((await o2.client.patch(`/api/admin/users/${o2.id}`, { role: "owner" })).status, 403);
    assert.equal((await getUserRow(owner, o2.id)).role, "admin");
  });

  test(
    "the last owner cannot be demoted (role or isAdmin)",
    { skip: DATABASE_URL ? false : "E2E_DATABASE_URL not set (needs to count owners and restore the role)" },
    async (t) => {
      // the owners this file made in earlier tests step down first
      for (const id of cleanup.owners) await expectStatus(await owner.patch(`/api/admin/users/${id}`, { role: "user" }), 200);
      const owners =await sql<{ id: number }>("select id from users where role = 'owner'");
      if (owners.length !== 1 || owners[0].id !== ownerId) {
        t.skip(`needs exactly one owner (${ADMIN_USER}); found ${owners.length}`);
        return;
      }
      try {
        for (const patch of [{ role: "admin" }, { role: "user" }, { isAdmin: 0 }]) {
          const res = await owner.patch(`/api/admin/users/${ownerId}`, patch);
          assert.equal(res.status, 400, JSON.stringify(patch));
          assert.match((await res.json()).error, /at least one owner/);
        }
        // other fields of the last owner can still be changed
        await expectStatus(await owner.patch(`/api/admin/users/${ownerId}`, { isAdmin: 1 }), 200);
      } finally {
        await sql("update users set role = 'owner', is_admin = 1 where id = $1", [ownerId]);
      }
      assert.equal((await (await owner.get("/api/user")).json()).role, "owner");
    },
  );
});

// ---------------------------------------------------------------------------------------------
describe("admin actions: self-protection", () => {
  test("nobody deletes an owner through the dashboard, admins cannot delete themselves", async () => {
    const o2 = await makeOwner(owner, cleanup, "frsp");
    assert.equal((await owner.delete(`/api/admin/users/${o2.id}`)).status, 403);
    assert.equal((await owner.delete(`/api/admin/users/${ownerId}`)).status, 403);
    assert.equal((await getUserRow(owner, o2.id)).role, "owner");
    const a = await makeAdmin(owner, cleanup, "frspa", ["users"]);
    const res = await a.client.delete(`/api/admin/users/${a.id}`);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "SELF_DELETE");
    assert.equal((await a.client.get("/api/user")).status, 200);
    assert.equal((await owner.delete("/api/admin/users/2147483000")).status, 404);
  });

  test("an owner cannot ban themselves; bans of unknown users answer 404", async () => {
    const res = await owner.post("/api/admin/bans", { ban_type: "account", user_id: ownerId, reason: "self" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "SELF_BAN");
    assert.equal((await owner.post("/api/admin/bans", { ban_type: "account", user_id: 2147483000, reason: "ghost" })).status, 404);
    assert.equal((await owner.get("/api/user")).status, 200);
  });

  test.todo(
    "BUG? an admin with only the 'users' permission can freeze, ban, edit (email, karma) and delete another admin " +
      "who holds MORE permissions (users+security+groups+settings): only owner targets are protected " +
      "(server/routes/admin.ts:223 PATCH /users/:id, :312 DELETE /users/:id, :694 createBan; no rule like the " +
      "group 'never more than you hold'). Observed as users-admin → other admin: PATCH {isFrozen:true} → 200 (victim " +
      "PATCH /api/profile → 403), POST /api/admin/users/:id/ban → 200 (victim session → 401), PATCH {karma:-5,email} → 200, " +
      "DELETE /api/admin/users/:id → 200",
  );
});

// ---------------------------------------------------------------------------------------------
describe("freezes with an end date", () => {
  test("a future frozenUntil blocks writes; a past one is lifted on the next request", async () => {
    const u = await user("frfz");
    await expectStatus(
      await owner.patch(`/api/admin/users/${u.id}`, { isFrozen: true, frozenUntil: new Date(Date.now() + 3600_000).toISOString(), freezeReason: "e2e" }),
      200,
    );
    const blocked = await u.client.patch("/api/profile", { bio: "frozen" });
    assert.equal(blocked.status, 403);
    const err = await blocked.json();
    assert.equal(err.code, "ACCOUNT_FROZEN");
    assert.ok(err.frozenUntil, "the answer tells when the freeze ends");

    await expectStatus(
      await owner.patch(`/api/admin/users/${u.id}`, { isFrozen: true, frozenUntil: new Date(Date.now() - 60_000).toISOString(), freezeReason: "e2e" }),
      200,
    );
    await expectStatus(await u.client.patch("/api/profile", { bio: "thawed" }), 200);
    const row = await getUserRow(owner, u.id);
    assert.equal(row.isFrozen, 0);
    assert.equal(row.frozenUntil, null);
    assert.equal(row.freezeReason, null);
  });
});

// ---------------------------------------------------------------------------------------------
describe("post moderation needs the reports permission (SEC-006)", () => {
  test("an admin without any group permission deletes nobody else's posts and comments; with \"reports\" they may", async () => {
    const noPerm = await makeAdmin(owner, cleanup, "frpn"); // no group at all
    const mod = await makeAdmin(owner, cleanup, "frpm", ["reports"]);
    const otherAdmin = await makeAdmin(owner, cleanup, "frpa");
    const author = await user("frpu");
    const p1 = await postBy(author);
    const c1 = await commentBy(author, p1);
    assert.equal((await noPerm.client.delete(`/api/comments/${c1}`)).status, 403);
    assert.equal((await noPerm.client.delete(`/api/posts/${p1}`)).status, 403);
    assert.equal((await mod.client.delete(`/api/comments/${c1}`)).status, 204);
    assert.equal((await mod.client.delete(`/api/posts/${p1}`)).status, 204);
    assert.equal((await new Client().get(`/api/posts/${p1}`)).status, 404);

    const p2 = await postBy(otherAdmin);
    assert.equal((await author.client.delete(`/api/posts/${p2}`)).status, 403, "a user deleted an admin's post");
    assert.equal((await noPerm.client.delete(`/api/posts/${p2}`)).status, 403);
    assert.equal((await mod.client.delete(`/api/posts/${p2}`)).status, 204);
  });
});
