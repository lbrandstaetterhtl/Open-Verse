// Phase 0 characterization tests: direct messages (server/routes/messages.ts, server/storage/message-storage.ts,
// the ban/freeze checks in server/middleware/ban-check.ts). They pin down what the CURRENT code does so the
// security refactor can't change it silently. social.test.ts / social.fix.test.ts / exposure.api.test.ts
// already cover: login required, one-way follow refused, message shape, CSRF, self/unknown receiver, receiverId
// typing, empty/whitespace/100k content, body fields ignored, XSS as JSON, both directions in order, a third
// user's view of /api/messages/<a|b>, unread count of received messages, opening clears the count, the
// new_message notification, invalid ids, 101 messages show the newest, unfollow stops sending, ?before= basic
// paging, trim + NUL, and the shadow-banned sender → ordinary receiver case. This file adds:
//
//  - "conversation list": there is no list endpoint (GET /api/messages → 404); the chat page derives it from
//    /api/following ∩ /api/followers, which is pinned here (mutual followers only).
//  - read state: the receiver's first GET still returns read 0 (the conversation is read before it is marked),
//    later GETs and the sender see read 1; the sender opening the conversation marks nothing; the unread count
//    sums several conversations and opening one clears only that one.
//  - paging: page size 100 (newest first page, oldest first inside a page), ?before=<oldest id> continues,
//    malformed/zero ?before= is ignored, ?before= never reaches other conversations.
//  - isolation: a third party cannot reach a conversation through ?before= or their own id, a conversation
//    with oneself is empty, the unread count never includes other people's messages.
//  - length: 5000 characters accepted, 5001 refused; content is stored exactly (unicode, newlines).
//  - notification: new_message carries the sender as actor and links to /chat/<sender>.
//  - after an unfollow the existing history stays readable for both sides.
//  - no staff exemption: the owner needs a mutual follow too.
//  - frozen sender: POST 403 ACCOUNT_FROZEN, reading still works; messages TO a frozen user are delivered.
//  - account-banned sender: the running session ends (401), login is refused, after the ban is revoked the
//    user can message again; messages TO a banned user are accepted (201).
//  - deleted receiver: 403 (the follow relation is gone).
//  - shadow-banned sender: takes effect on the running session; messages to staff and to other shadow-banned
//    users are delivered (counted, visible); withheld messages stay withheld after the ban is lifted and stay
//    "read: 0" for the sender; new messages after the lift are delivered.
// There is no user block feature in the code (no route, no table); the closest is "unfollow" (covered above).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, type TestUser } from "./helpers/admin";

const cleanup = new Cleanup();
let owner: Client;
let ownerId: number;

async function user(prefix: string): Promise<TestUser> {
  const u = await uniqueUser(prefix);
  cleanup.users.add(u.id);
  return u;
}

async function mutual(x: TestUser, y: TestUser): Promise<void> {
  await expectStatus(await x.client.post(`/api/follow/${y.id}`), 200);
  await expectStatus(await y.client.post(`/api/follow/${x.id}`), 200);
}

async function send(from: TestUser, to: { id: number }, content: string): Promise<any> {
  const res = await from.client.post("/api/messages", { receiverId: to.id, content });
  await expectStatus(res, 201);
  return res.json();
}

async function conversation(c: Client, otherId: number, query = ""): Promise<any[]> {
  const res = await c.get(`/api/messages/${otherId}${query}`);
  await expectStatus(res, 200);
  return res.json();
}

async function unread(c: Client): Promise<number> {
  const res = await c.get("/api/messages/unread/count");
  await expectStatus(res, 200);
  return (await res.json()).count;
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
});

// ---------------------------------------------------------------------------------------------
describe("messages: conversation list and read state", () => {
  test("there is no conversation-list endpoint; the chat list is the mutual followers", async () => {
    const a = await user("fmla");
    const b = await user("fmlb");
    const oneWay = await user("fmlc");
    await mutual(a, b);
    await expectStatus(await a.client.post(`/api/follow/${oneWay.id}`), 200);
    assert.equal((await a.client.get("/api/messages")).status, 404);
    const following = await (await a.client.get("/api/following")).json();
    const followers = await (await a.client.get("/api/followers")).json();
    const mutualIds = following.filter((f: any) => followers.some((x: any) => x.id === f.id)).map((u: any) => u.id);
    assert.deepEqual(mutualIds, [b.id]);
    for (const u of [...following, ...followers]) {
      for (const k of ["password", "email", "isShadowBanned", "isFrozen"]) assert.ok(!(k in u), `follow list exposes ${k}`);
    }
  });

  test("read state: first GET returns read 0, then read 1 for both sides; the sender marks nothing", async () => {
    const a = await user("fmra");
    const b = await user("fmrb");
    await mutual(a, b);
    const m = await send(a, b, `read state ${RUN_ID}`);
    assert.equal(m.read, 0);
    // the sender opening the conversation does not mark its own message
    assert.equal((await conversation(a.client, b.id)).find((x) => x.id === m.id).read, 0);
    assert.equal(await unread(b.client), 1);
    // the receiver's first GET is read before it is marked
    assert.equal((await conversation(b.client, a.id)).find((x) => x.id === m.id).read, 0);
    assert.equal((await conversation(b.client, a.id)).find((x) => x.id === m.id).read, 1);
    assert.equal((await conversation(a.client, b.id)).find((x) => x.id === m.id).read, 1);
    assert.equal(await unread(b.client), 0);
  });

  test("the unread count sums conversations; opening one clears only that one", async () => {
    const r = await user("fmur");
    const s1 = await user("fmus");
    const s2 = await user("fmut");
    await mutual(r, s1);
    await mutual(r, s2);
    await send(s1, r, "one");
    await send(s1, r, "two");
    await send(s2, r, "three");
    await send(r, s1, "own message does not count");
    assert.equal(await unread(r.client), 3);
    await conversation(r.client, s1.id);
    assert.equal(await unread(r.client), 1);
    // opening a conversation with an unrelated user marks nothing
    await conversation(r.client, ownerId);
    assert.equal(await unread(r.client), 1);
    await conversation(r.client, s2.id);
    assert.equal(await unread(r.client), 0);
    assert.equal(await unread(s1.client), 1, "s1 has r's message unread");
  });

  test("the new_message notification names the sender and links to the chat", async () => {
    const a = await user("fmna");
    const b = await user("fmnb");
    await mutual(a, b);
    await send(a, b, `notify me ${RUN_ID}`);
    const list = await (await b.client.get("/api/notifications?type=new_message")).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].actorId, a.id);
    assert.equal(list[0].actionUrl, `/chat/${a.id}`);
  });
});

// ---------------------------------------------------------------------------------------------
describe("messages: paging and isolation", () => {
  let r: TestUser;
  let s: TestUser;
  const ids: number[] = [];
  before(async () => {
    r = await user("fmpr");
    s = await user("fmps");
    await mutual(r, s);
    for (let i = 1; i <= 105; i++) ids.push((await send(i % 2 ? s : r, i % 2 ? r : s, `p${i}`)).id);
  });

  test("a page holds the newest 100 messages, oldest first; ?before= continues with the rest", async () => {
    const page1 = await conversation(r.client, s.id);
    assert.equal(page1.length, 100);
    assert.equal(page1[0].content, "p6");
    assert.equal(page1.at(-1).content, "p105");
    const sorted = [...page1].sort((x, y) => x.id - y.id);
    assert.deepEqual(page1.map((m) => m.id), sorted.map((m) => m.id));
    const page2 = await conversation(r.client, s.id, `?before=${page1[0].id}`);
    assert.deepEqual(page2.map((m) => m.content), ["p1", "p2", "p3", "p4", "p5"]);
    assert.deepEqual(await conversation(r.client, s.id, `?before=${ids[0]}`), []);
    // both sides see the same conversation
    assert.deepEqual((await conversation(s.client, r.id)).map((m) => m.id), page1.map((m) => m.id));
  });

  test("malformed or zero ?before= is ignored (newest page)", async () => {
    for (const q of ["?before=abc", "?before=0", "?before=-3", "?before=99999999999", "?before[]=5", "?before="]) {
      const page = await conversation(r.client, s.id, q);
      assert.equal(page.at(-1).content, "p105", q);
      assert.equal(page.length, 100, q);
    }
    const near = await conversation(r.client, s.id, `?before=${ids[3]}`);
    assert.deepEqual(near.map((m) => m.content), ["p1", "p2", "p3"]);
  });

  test("a third user cannot reach the conversation through ?before= or any id", async () => {
    const c = await user("fmpc");
    await mutual(c, r);
    await send(c, r, "c's own message");
    for (const q of ["", `?before=${ids.at(-1)! + 1}`, `?before=${ids[50]}`]) {
      const toR = await conversation(c.client, r.id, q);
      assert.ok(toR.every((m) => m.senderId === c.id || m.receiverId === c.id), `leak via /${r.id}${q}`);
      assert.deepEqual(await conversation(c.client, s.id, q), [], `leak via /${s.id}${q}`);
    }
    assert.deepEqual(await conversation(c.client, c.id), [], "conversation with oneself");
    assert.equal(await unread(c.client), 0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("messages: content and relationship rules", () => {
  let a: TestUser;
  let b: TestUser;
  before(async () => {
    a = await user("fmca");
    b = await user("fmcb");
    await mutual(a, b);
  });

  test("5000 characters are accepted, 5001 refused; content is stored as sent", async () => {
    assert.equal((await send(a, b, "x".repeat(5000))).content.length, 5000);
    assert.equal((await a.client.post("/api/messages", { receiverId: b.id, content: "x".repeat(5001) })).status, 400);
    const text = `multi\nline ✓ émoji 🎉 <b>tag</b> ${RUN_ID}`;
    const m = await send(a, b, text);
    assert.ok((await conversation(b.client, a.id)).some((x) => x.id === m.id && x.content === text));
    for (const content of [42, null, ["hi"], { text: "hi" }]) {
      assert.equal((await a.client.post("/api/messages", { receiverId: b.id, content })).status, 400, JSON.stringify(content));
    }
  });

  test("after an unfollow the history stays readable for both, but nobody can send", async () => {
    const x = await user("fmux");
    const y = await user("fmuy");
    await mutual(x, y);
    const m = await send(x, y, `before unfollow ${RUN_ID}`);
    await expectStatus(await x.client.delete(`/api/follow/${y.id}`), 200);
    assert.equal((await x.client.post("/api/messages", { receiverId: y.id, content: "x" })).status, 403);
    assert.equal((await y.client.post("/api/messages", { receiverId: x.id, content: "y" })).status, 403);
    assert.ok((await conversation(x.client, y.id)).some((z) => z.id === m.id));
    assert.ok((await conversation(y.client, x.id)).some((z) => z.id === m.id));
  });

  test("staff have no exemption from the mutual-follow rule", async () => {
    const res = await owner.post("/api/messages", { receiverId: a.id, content: `staff ${RUN_ID}` });
    assert.equal(res.status, 403);
  });

  test("a deleted receiver cannot be messaged", async () => {
    const x = await user("fmdx");
    const gone = await user("fmdg");
    await mutual(x, gone);
    await expectStatus(await owner.delete(`/api/admin/users/${gone.id}`), 200);
    assert.equal((await x.client.post("/api/messages", { receiverId: gone.id, content: "hello?" })).status, 403);
  });
});

// ---------------------------------------------------------------------------------------------
describe("messages: frozen, banned and shadow-banned accounts", () => {
  test("a frozen sender cannot send but can still read; messages to a frozen user are delivered", async () => {
    const f = await user("fmff");
    const o = await user("fmfo");
    await mutual(f, o);
    await send(f, o, "before freeze");
    await expectStatus(await owner.patch(`/api/admin/users/${f.id}`, { isFrozen: true, freezeReason: `e2e ${RUN_ID}` }), 200);
    try {
      const res = await f.client.post("/api/messages", { receiverId: o.id, content: "while frozen" });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).code, "ACCOUNT_FROZEN");
      const delivered = await send(o, f, `to frozen ${RUN_ID}`);
      assert.equal(await unread(f.client), 1);
      const conv = await conversation(f.client, o.id);
      assert.ok(conv.some((m) => m.id === delivered.id));
      assert.ok(!conv.some((m) => m.content === "while frozen"));
      assert.equal(await unread(f.client), 0, "reading while frozen still marks as read");
    } finally {
      await owner.patch(`/api/admin/users/${f.id}`, { isFrozen: false, frozenUntil: null });
    }
    await send(f, o, "after thaw");
  });

  test("an account-banned sender loses the session and cannot log in; messages to them are accepted", async () => {
    const b = await user("fmbb");
    const o = await user("fmbo");
    await mutual(b, o);
    const ban = await owner.post("/api/admin/bans", { ban_type: "account", user_id: b.id, reason: `e2e ${RUN_ID}`, duration_hours: 1 });
    await expectStatus(ban, 200, 201);
    const banId = (await ban.json()).id;
    cleanup.bans.add(banId);
    assert.equal((await b.client.post("/api/messages", { receiverId: o.id, content: "banned" })).status, 401);
    assert.equal((await b.client.get(`/api/messages/${o.id}`)).status, 401);
    const relog = new Client();
    assert.equal((await relog.login(b.username, b.password)).status, 401);
    const toBanned = await send(o, b, `to banned ${RUN_ID}`);
    // after the ban is lifted the account messages again and finds the message
    await expectStatus(await owner.patch(`/api/admin/bans/${banId}/revoke`, { reason: "e2e" }), 200);
    cleanup.bans.delete(banId);
    await expectStatus(await relog.login(b.username, b.password), 200);
    assert.ok((await conversation(relog, o.id)).some((m) => m.id === toBanned.id));
    await expectStatus(await relog.post("/api/messages", { receiverId: o.id, content: "back again" }), 201);
  });

  test("shadow-banned sender: withheld from ordinary users, delivered to staff and other shadow-banned users", async () => {
    const s = await user("fmss");
    const s2 = await user("fmst");
    const plain = await user("fmsp");
    await mutual(s, s2);
    await mutual(s, plain);
    await expectStatus(await s.client.post(`/api/follow/${ownerId}`), 200);
    await expectStatus(await owner.post(`/api/follow/${s.id}`), 200);
    try {
      await expectStatus(
        await owner.post("/api/admin/bulk/users", { user_ids: [s.id, s2.id], action: "shadow", reason: `e2e ${RUN_ID}`, duration_hours: 1 }),
        200,
      );
      // takes effect on the running session (no re-login)
      const withheld = await send(s, plain, `withheld ${RUN_ID}`);
      assert.equal(withheld.read, 0);
      assert.deepEqual(await conversation(plain.client, s.id), []);
      assert.equal(await unread(plain.client), 0);

      const toShadow = await send(s, s2, `to shadow ${RUN_ID}`);
      assert.equal(await unread(s2.client), 1);
      assert.ok((await conversation(s2.client, s.id)).some((m) => m.id === toShadow.id));

      const toOwner = await send(s, { id: ownerId }, `to owner ${RUN_ID}`);
      assert.ok((await conversation(owner, s.id)).some((m) => m.id === toOwner.id), "staff do not get the message");

      // the sender always sees the withheld message as sent, never read
      await conversation(plain.client, s.id);
      assert.equal((await conversation(s.client, plain.id)).find((m) => m.id === withheld.id)?.read, 0);

      // lifting the ban does not deliver what was withheld; new messages arrive
      await expectStatus(await owner.post("/api/admin/bulk/users", { user_ids: [s.id, s2.id], action: "unban", reason: "e2e" }), 200);
      assert.deepEqual(await conversation(plain.client, s.id), []);
      const later = await send(s, plain, `after lift ${RUN_ID}`);
      assert.equal(await unread(plain.client), 1);
      assert.deepEqual((await conversation(plain.client, s.id)).map((m) => m.id), [later.id]);
      const own = await conversation(s.client, plain.id);
      assert.deepEqual(own.map((m) => m.id), [withheld.id, later.id]);
      assert.equal(own[0].read, 0);
    } finally {
      await owner.post("/api/admin/bulk/users", { user_ids: [s.id, s2.id], action: "unban", reason: "e2e cleanup" }).catch(() => {});
      await owner.delete(`/api/follow/${s.id}`).catch(() => {});
    }
  });

  test("a shadow-banned receiver still gets messages from ordinary users", async () => {
    const s = await user("fmsr");
    const plain = await user("fmsq");
    await mutual(s, plain);
    await expectStatus(await owner.post("/api/admin/bulk/users", { user_ids: [s.id], action: "shadow", reason: `e2e ${RUN_ID}`, duration_hours: 1 }), 200);
    try {
      const m = await send(plain, s, `to shadow-banned ${RUN_ID}`);
      assert.equal(await unread(s.client), 1);
      assert.ok((await conversation(s.client, plain.id)).some((x) => x.id === m.id));
    } finally {
      await owner.post("/api/admin/bulk/users", { user_ids: [s.id], action: "unban", reason: "e2e cleanup" }).catch(() => {});
    }
  });
});
