// SEC-013: resolving a report deletes the reported content only when the caller may delete it directly
// (server/services/content-moderation.ts staffDeleteContent): owners' content only by owners, an admin's content only
// by staff holding every permission that admin holds. A refused deletion leaves the report open.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, makeAdmin, makeOwner } from "./helpers/admin";

const ALL = ["dashboard", "users", "reports", "groups", "security", "auto_punishment", "logs", "analytics", "performance", "tickets", "stress_test", "settings"];
const cleanup = new Cleanup();
let owner: Client;

async function postOf(c: Client): Promise<number> {
  const res = await c.post("/api/posts", { title: `SEC-013 ${RUN_ID}`, content: `sec013 content ${RUN_ID}`, category: "discussion" });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

async function report(c: Client, target: Record<string, number>): Promise<number> {
  const res = await c.post("/api/reports", { reason: "spam spam spam", ...target });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

async function reportStatus(id: number): Promise<string> {
  const list = await (await owner.get("/api/admin/reports?limit=500")).json();
  return list.find((r: any) => r.id === id)?.status;
}

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  await cleanup.run(await ownerSession());
});

describe("SEC-013 report resolution follows the deletion rules", () => {
  test("a reports admin cannot delete an owner's post by reporting and resolving it", async () => {
    const mod = await makeAdmin(owner, cleanup, "s13mod", ["reports"]);
    const ownerB = await makeOwner(owner, cleanup, "s13own");
    const postId = await postOf(ownerB.client);
    const reportId = await report(mod.client, { postId });

    const res = await mod.client.patch(`/api/reports/${reportId}`, { status: "resolved" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "CONTENT_PROTECTED");
    await expectStatus(await ownerB.client.get(`/api/posts/${postId}`), 200);
    assert.equal(await reportStatus(reportId), "pending");
    await expectStatus(await owner.delete(`/api/posts/${postId}`), 204);
  });

  test("nor the comment or post of an admin holding more permissions (also not in bulk)", async () => {
    const mod = await makeAdmin(owner, cleanup, "s13mod2", ["reports"]);
    const senior = await makeAdmin(owner, cleanup, "s13sen", ALL);
    const author = await uniqueUser("s13auth");
    cleanup.users.add(author.id);
    const userPost = await postOf(author.client);
    const seniorPost = await postOf(senior.client);
    const commentRes = await senior.client.post("/api/comments", { content: `sec013 senior ${RUN_ID}`, postId: userPost });
    await expectStatus(commentRes, 201);
    const commentId = (await commentRes.json()).id;

    const commentReport = await report(mod.client, { commentId });
    assert.equal((await mod.client.patch(`/api/reports/${commentReport}`, { status: "resolved" })).status, 403);
    const bulk = await (await mod.client.post("/api/admin/bulk/posts", { post_ids: [seniorPost], reason: "x" })).json();
    assert.equal(bulk.success, 0);
    assert.equal(bulk.failed, 1);
    await expectStatus(await senior.client.get(`/api/posts/${seniorPost}`), 200);

    // ordinary user content is still removed by resolving its report
    const userReport = await report(mod.client, { postId: userPost });
    await expectStatus(await mod.client.patch(`/api/reports/${userReport}`, { status: "resolved" }), 200);
    assert.equal((await author.client.get(`/api/posts/${userPost}`)).status, 404);
    assert.equal(await reportStatus(userReport), "resolved");
    await expectStatus(await owner.delete(`/api/posts/${seniorPost}`), 204);
  });
});
