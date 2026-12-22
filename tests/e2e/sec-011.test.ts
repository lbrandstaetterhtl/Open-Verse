// SEC-011: "private account" (only logged-in members see the content) must hold on every read path, not only on
// the profile sub-routes: feed, post detail, comment lists, other users' profile lists.
import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import { Client, expectStatus, RUN_ID } from "./client";
import { socialUser, type TestUser } from "./helpers/social";

let alice: TestUser;
let bob: TestUser;
let member: TestUser;
let alicePostId: number;
let bobPostId: number;
const aliceComment = `alice private comment ${RUN_ID}`;
const alicePostText = `alice private post ${RUN_ID}`;

before(async () => {
  alice = await socialUser("p1a");
  bob = await socialUser("p1b");
  member = await socialUser("p1m");
  const a = await alice.client.post("/api/posts", { title: `AP ${RUN_ID}`, content: alicePostText, category: "discussion" });
  await expectStatus(a, 201);
  alicePostId = (await a.json()).id;
  const b = await bob.client.post("/api/posts", { title: `BP ${RUN_ID}`, content: `bob public post ${RUN_ID}`, category: "discussion" });
  await expectStatus(b, 201);
  bobPostId = (await b.json()).id;
  await expectStatus(await alice.client.post("/api/comments", { content: aliceComment, postId: bobPostId }), 201);
  await expectStatus(await alice.client.post(`/api/posts/${bobPostId}/react`, { isLike: true }), 200);
  await expectStatus(await bob.client.post("/api/comments", { content: `bob on alice ${RUN_ID}`, postId: alicePostId }), 201);
  await expectStatus(await alice.client.patch("/api/profile", { isPrivate: true }), 200);
});

describe("SEC-011 a private account's content is hidden from anonymous visitors everywhere", () => {
  test("the anonymous feed does not list the post", async () => {
    const feed = await (await new Client().get("/api/posts?limit=100")).json();
    assert.ok(!feed.some((p: any) => p.id === alicePostId), "anonymous feed lists a private account's post");
  });

  test("the anonymous post detail answers 404, its comments too", async () => {
    assert.equal((await new Client().get(`/api/posts/${alicePostId}`)).status, 404);
    assert.equal((await new Client().get(`/api/posts/${alicePostId}/comments`)).status, 404);
  });

  test("comments of the private account are left out of other posts for anonymous visitors", async () => {
    const detail = await (await new Client().get(`/api/posts/${bobPostId}`)).text();
    assert.ok(!detail.includes(aliceComment), "post detail shows the private account's comment");
    const comments = await (await new Client().get(`/api/posts/${bobPostId}/comments`)).text();
    assert.ok(!comments.includes(aliceComment), "comment list shows the private account's comment");
  });

  test("other users' profile lists do not show the private account's posts to anonymous visitors", async () => {
    await expectStatus(await bob.client.post(`/api/posts/${alicePostId}/react`, { isLike: true }), 200);
    const liked = await (await new Client().get(`/api/users/${bob.username}/liked`)).json();
    assert.ok(!liked.some((p: any) => p.id === alicePostId), "bob's liked list shows the private account's post");
    const bobComments = await (await new Client().get(`/api/users/${bob.username}/comments`)).json();
    assert.ok(!bobComments.some((c: any) => c.post?.id === alicePostId), "bob's comment list names the private account's post");
  });

  test("logged-in members still see everything", async () => {
    await expectStatus(await member.client.get(`/api/posts/${alicePostId}`), 200);
    const feed = await (await member.client.get("/api/posts?limit=100")).json();
    assert.ok(feed.some((p: any) => p.id === alicePostId));
    assert.ok((await (await member.client.get(`/api/posts/${bobPostId}/comments`)).text()).includes(aliceComment));
    const own = await alice.client.get(`/api/users/${alice.username}/posts`);
    await expectStatus(own, 200);
    assert.ok((await own.json()).some((p: any) => p.id === alicePostId));
  });

  test("the profile sub-routes keep answering 403 PRIVATE_PROFILE to anonymous visitors", async () => {
    for (const tab of ["posts", "comments", "liked"]) {
      const res = await new Client().get(`/api/users/${alice.username}/${tab}`);
      assert.equal(res.status, 403, tab);
      assert.equal((await res.json()).code, "PRIVATE_PROFILE");
    }
  });
});
