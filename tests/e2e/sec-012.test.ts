// SEC-012: the admin IP allowlist (security.admin_ip_allowlist) only covered /api/admin and let requests
// through when the setting could not be read. Staff authority outside /api/admin (stress tests, reports,
// tickets, deleting other users' content, staff WebSocket) stayed usable from any address.
// The allowlist is restored in `after` (it only ever contains the allowed owner session's address).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, expectStatus } from "./client";
import { Cleanup, ownerSession, makeAdmin, uniqueUser } from "./helpers/admin";
import { openSocket } from "./helpers/social";

const cleanup = new Cleanup();
let allowed: Client;
let allowlistId: number;

async function setAllowlist(value: string) {
  await expectStatus(await allowed.patch(`/api/admin/settings/${allowlistId}`, { value }), 200);
  await allowed.post("/api/admin/settings/clear-cache", {});
}

before(async () => {
  allowed = await ownerSession();
  const settings = (await (await allowed.get("/api/admin/settings")).json()) as Array<{ id: number; key: string }>;
  allowlistId = settings.find((s) => s.key === "admin_ip_allowlist")!.id;
});

after(async () => {
  await setAllowlist("");
  await cleanup.run(await ownerSession());
});

describe("SEC-012: admin IP allowlist covers every staff action", () => {
  test("staff outside the allowlist cannot use any staff power; inside it they can", async () => {
    const admin = await makeAdmin(allowed, cleanup, "s12adm", ["stress_test", "reports", "tickets", "users"]);
    const author = await uniqueUser("s12aut");
    cleanup.users.add(author.id);
    const post = await author.client.post("/api/posts", { title: "sec-012 post", content: "sec-012 content", category: "discussion" });
    await expectStatus(post, 201);
    const postId = (await post.json()).id as number;

    const ownerElsewhere = await ownerSession();
    await setAllowlist(allowed.ip);

    const staffRoutes = [
      "/api/admin/users",
      "/api/security/stress-test/available",
      "/api/reports",
      "/api/tickets",
      "/api/tickets/stats",
    ];
    for (const path of staffRoutes) {
      assert.equal((await admin.client.get(path)).status, 403, `admin from outside: ${path}`);
      assert.equal((await ownerElsewhere.get(path)).status, 403, `owner from outside: ${path}`);
      assert.notEqual((await allowed.get(path)).status, 403, `owner inside the allowlist: ${path}`);
    }

    // deleting someone else's post is staff power too
    const del = await admin.client.delete(`/api/posts/${postId}`);
    assert.equal(del.status, 403, "admin outside the allowlist deleted another user's post");
    assert.equal((await allowed.get(`/api/posts/${postId}`)).status, 200, "post still exists");

    // staff WebSocket (new reports, private communities) from outside
    const ws = await openSocket(ownerElsewhere);
    assert.equal(ws.socket, undefined, "staff WebSocket opened from outside the allowlist");
    assert.equal(ws.status, 403);
    const inside = await openSocket(allowed);
    assert.ok(inside.socket, "staff WebSocket inside the allowlist");
    await inside.socket!.close();

    // logging out and reading the own account keep working, so the client can sign out
    assert.equal((await ownerElsewhere.get("/api/user")).status, 200);

    // ordinary users are not affected by the staff allowlist
    assert.equal((await author.client.get(`/api/posts/${postId}`)).status, 200);
    const userWs = await openSocket(author.client);
    assert.ok(userWs.socket, "ordinary user WebSocket");
    await userWs.socket!.close();

    await setAllowlist("");
    assert.equal((await ownerElsewhere.get("/api/reports")).status, 200, "allowlist off again");
    await expectStatus(await admin.client.delete(`/api/posts/${postId}`), 200, 204);
    await expectStatus(await ownerElsewhere.post("/api/logout"), 200);
  });
});
