// SEC-006: site-wide content and community moderation needs a group permission ("reports", see
// server/utils/permissions.ts canActAsCommunityStaff / mayDeleteContent), not just the admin role. An admin
// without that permission deletes nobody else's content, gets no staff powers in communities and does not read
// private communities.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, makeAdmin, type TestUser } from "./helpers/admin";

const ALL = ["dashboard", "users", "reports", "groups", "security", "auto_punishment", "logs", "analytics", "performance", "tickets", "stress_test", "settings"];
const cleanup = new Cleanup();
const communities: number[] = [];
let owner: Client;

async function postOf(c: Client, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await c.post("/api/posts", { title: `SEC-006 ${RUN_ID}`, content: `sec006 content ${RUN_ID}`, category: "discussion", ...extra });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

async function commentOf(c: Client, postId: number): Promise<number> {
  const res = await c.post("/api/comments", { content: `sec006 comment ${RUN_ID}`, postId });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

async function user(prefix: string): Promise<TestUser> {
  const u = await uniqueUser(prefix);
  cleanup.users.add(u.id);
  return u;
}

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  const o = await ownerSession();
  for (const id of communities) await o.delete(`/api/communities/${id}`).catch(() => {});
  await cleanup.run(o);
});

describe("SEC-006 content and community moderation needs a permission", () => {
  test("an admin without the reports permission cannot delete other people's posts or comments", async () => {
    const adminNone = await makeAdmin(owner, cleanup, "s6none");
    const adminAnalytics = await makeAdmin(owner, cleanup, "s6ana", ["analytics"]);
    const author = await user("s6auth");
    const postId = await postOf(author.client);
    const commentId = await commentOf(author.client, postId);

    for (const a of [adminNone, adminAnalytics]) {
      assert.equal((await a.client.delete(`/api/comments/${commentId}`)).status, 403);
      assert.equal((await a.client.delete(`/api/posts/${postId}`)).status, 403);
    }
    await expectStatus(await author.client.get(`/api/posts/${postId}`), 200);

    // their own content they still delete
    const ownPost = await postOf(adminNone.client);
    await expectStatus(await adminNone.client.delete(`/api/posts/${ownPost}`), 204);
  });

  test("a moderator (reports) deletes user content, but not content of an admin holding more permissions", async () => {
    const mod = await makeAdmin(owner, cleanup, "s6mod", ["reports"]);
    const senior = await makeAdmin(owner, cleanup, "s6sen", ALL);
    const author = await user("s6auth2");
    const userPost = await postOf(author.client);
    const seniorPost = await postOf(senior.client);
    const seniorComment = await commentOf(senior.client, userPost);

    assert.equal((await mod.client.delete(`/api/posts/${seniorPost}`)).status, 403);
    assert.equal((await mod.client.delete(`/api/comments/${seniorComment}`)).status, 403);
    await expectStatus(await mod.client.delete(`/api/posts/${userPost}`), 204);
    await expectStatus(await owner.delete(`/api/posts/${seniorPost}`), 204);
  });

  test("an admin without the permission cannot take over or read a private community", async () => {
    const adminNone = await makeAdmin(owner, cleanup, "s6com");
    const created = await owner.post("/api/communities", { name: `SEC006 private ${RUN_ID}`, description: "e2e", isPrivate: true });
    await expectStatus(created, 201);
    const community = await created.json();
    communities.push(community.id);
    await postOf(owner, { title: `SEC-006 secret ${RUN_ID}`, communityId: String(community.id) });

    assert.equal((await adminNone.client.post(`/api/communities/${community.id}/moderators`, { userId: adminNone.id })).status, 403);
    assert.equal((await adminNone.client.patch(`/api/communities/${community.id}/members/${adminNone.id}/role`, { role: "owner" })).status, 403);
    assert.equal((await adminNone.client.get(`/api/communities/${community.id}/members`)).status, 403);
    const feed = await adminNone.client.get(`/api/posts?communityId=${community.id}`);
    const text = await feed.text();
    assert.ok(!text.includes(`SEC-006 secret ${RUN_ID}`), "private community posts are not shown");
  });
});
