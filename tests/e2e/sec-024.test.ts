// SEC-024: the CSV log export is redacted like the JSON one, and the activity log keeps no post/comment text.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, makeAdmin } from "./helpers/admin";

const cleanup = new Cleanup();
let owner: Client;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  await cleanup.run(await ownerSession());
});

describe("SEC-024 admin logs", () => {
  test("the CSV export does not show e-mail addresses from report reasons", async () => {
    const logsAdmin = await makeAdmin(owner, cleanup, "s24log", ["logs"]);
    const author = await uniqueUser("s24auth");
    const reporter = await uniqueUser("s24rep");
    cleanup.users.add(author.id);
    cleanup.users.add(reporter.id);
    const post = await author.client.post("/api/posts", { title: `SEC-024 ${RUN_ID}`, content: "reported", category: "discussion" });
    await expectStatus(post, 201);
    const email = `r.${RUN_ID}@ex.org`; // short: the log keeps the first 50 characters of the reason
    await expectStatus(await reporter.client.post("/api/reports", { postId: (await post.json()).id, reason: `contact me at ${email} f` }), 201);
    await sleep(3000); // the activity log is written in batches

    const json = await (await logsAdmin.client.get("/api/admin/logs/export?limit=200")).text();
    assert.ok(!json.includes(email), "JSON export is redacted");
    const csv = await logsAdmin.client.get("/api/admin/logs/export?limit=200&format=csv");
    await expectStatus(csv, 200);
    const text = await csv.text();
    assert.ok(text.includes("report.submit"), "the report entry is in the export");
    assert.ok(!text.includes(email), "CSV export leaks the e-mail address");
  });

  test("post and comment texts are not kept in the activity log", async () => {
    const author = await uniqueUser("s24txt");
    cleanup.users.add(author.id);
    const secretPost = `secret post body ${RUN_ID}`;
    const secretComment = `secret comment body ${RUN_ID}`;
    const post = await author.client.post("/api/posts", { title: `SEC-024 text ${RUN_ID}`, content: secretPost, category: "discussion" });
    await expectStatus(post, 201);
    const postId = (await post.json()).id;
    await expectStatus(await author.client.post("/api/comments", { content: secretComment, postId }), 201);
    await expectStatus(await author.client.delete(`/api/posts/${postId}`), 204);
    await sleep(3000);

    const logs = await (await owner.get(`/api/admin/logs?adminId=${author.id}`)).json();
    const actions = logs.map((l: any) => l.action);
    assert.ok(actions.includes("post.delete") && actions.includes("comment.create"), `entries found: ${actions.join(",")}`);
    const all = JSON.stringify(logs);
    assert.ok(!all.includes(secretPost), "deleted post text is in the log");
    assert.ok(!all.includes(secretComment), "comment text is in the log");
  });
});
