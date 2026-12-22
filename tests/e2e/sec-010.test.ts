// SEC-010: notifications must not carry content of a private community to users who cannot see it
// (mentioned outsiders, kicked or banned authors) – neither through the REST list nor through the WebSocket.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, expectStatus, ADMIN_USER, ADMIN_PASSWORD, RUN_ID } from "./client";
import { socialUser, notificationsOf, giveKarma, createCommunity, openSocket, sleep, type TestUser, type Socket } from "./helpers/social";

const admin = new Client();
const sockets: Socket[] = [];

let owner: TestUser;
let author: TestUser;
let member: TestUser;
let outsider: TestUser;
let community: any;

async function join(user: TestUser) {
  assert.equal((await user.client.post(`/api/communities/${community.id}/join`)).status, 202);
  await expectStatus(await owner.client.post(`/api/communities/${community.id}/requests/${user.id}/approve`), 200);
}

async function postInCommunity(user: TestUser, content: string): Promise<number> {
  const res = await user.client.post("/api/posts", { content, category: "discussion", communityId: String(community.id) });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

before(async () => {
  assert.ok(ADMIN_USER && ADMIN_PASSWORD, "E2E_ADMIN_USER and E2E_ADMIN_PASSWORD must be set");
  assert.equal((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status, 200);
  owner = await socialUser("n0o");
  author = await socialUser("n0a");
  member = await socialUser("n0m");
  outsider = await socialUser("n0x");
  await giveKarma(admin, owner.id, 200);
  community = await createCommunity(owner.client, { name: `Sec010 ${RUN_ID}`, isPrivate: true });
  await join(author);
  await join(member);
});

after(async () => {
  for (const s of sockets) await s.close();
});

describe("SEC-010 notifications respect the visibility of private community content", () => {
  test("a mentioned outsider gets no notification (REST and WebSocket), a mentioned member does", async () => {
    const { socket } = await openSocket(outsider.client);
    assert.ok(socket);
    sockets.push(socket);
    await sleep(200);
    const secret = `SECRET-MENTION-${RUN_ID}`;
    const postId = await postInCommunity(owner, `@${outsider.username} @${member.username} ${secret}`);
    const commentRes = await owner.client.post("/api/comments", { content: `@${outsider.username} @${member.username} c-${secret}`, postId });
    await expectStatus(commentRes, 201);
    await sleep(500);

    const leaked = (await notificationsOf(outsider.client)).filter((n) => n.postId === postId);
    assert.deepEqual(leaked.map((n) => n.type), [], "outsider was notified about a private post");
    assert.ok(!JSON.stringify(socket.messages).includes(secret), "WebSocket frame with private content reached an outsider");

    const seen = (await notificationsOf(member.client)).filter((n) => n.postId === postId).map((n) => n.type).sort();
    assert.deepEqual(seen, ["mention_comment", "mention_post"], "a member must still be notified");
  });

  test("a kicked author is no longer notified about comments and likes on the old post", async () => {
    const postId = await postInCommunity(author, `author post ${RUN_ID}`);
    await expectStatus(await owner.client.delete(`/api/communities/${community.id}/members/${author.id}`), 200);
    assert.equal((await author.client.get(`/api/posts/${postId}`)).status, 404);

    const secret = `SECRET plan for the private group ${RUN_ID}`;
    await expectStatus(await owner.client.post("/api/comments", { content: secret, postId }), 201);
    await expectStatus(await owner.client.post(`/api/posts/${postId}/react`, { isLike: true }), 200);
    const list = (await notificationsOf(author.client)).filter((n) => n.postId === postId);
    assert.deepEqual(list.map((n) => n.type), [], "kicked author still receives notifications with private content");
  });

  test("a community-banned author is no longer notified either", async () => {
    const banned = await socialUser("n0b");
    await join(banned);
    const postId = await postInCommunity(banned, `banned author post ${RUN_ID}`);
    await expectStatus(await owner.client.post(`/api/communities/${community.id}/ban`, { userId: banned.id }), 200);
    await expectStatus(await owner.client.post("/api/comments", { content: `after ban ${RUN_ID}`, postId }), 201);
    const list = (await notificationsOf(banned.client)).filter((n) => n.postId === postId);
    assert.deepEqual(list.map((n) => n.type), []);
  });

  test("old notifications about content the recipient can no longer see carry no preview or title", async () => {
    const ex = await socialUser("n0e");
    await join(ex);
    const postId = await postInCommunity(ex, `ex member post ${RUN_ID}`);
    const secret = `OLD-SECRET-${RUN_ID}`;
    await expectStatus(await owner.client.post("/api/comments", { content: secret, postId }), 201);
    assert.ok((await notificationsOf(ex.client)).some((n) => n.postId === postId && n.preview?.includes(secret)), "precondition");
    await expectStatus(await owner.client.delete(`/api/communities/${community.id}/members/${ex.id}`), 200);
    const text = JSON.stringify(await notificationsOf(ex.client));
    assert.ok(!text.includes(secret), "an old notification still shows private content after the kick");
  });
});
