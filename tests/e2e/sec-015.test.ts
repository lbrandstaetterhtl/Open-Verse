// SEC-015: community moderators may record their own decision on reports about their community, but they must not
// close (or reopen) the platform report the staff works on, and not decide reports about their own content.
import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import { Client, expectStatus, ADMIN_USER, ADMIN_PASSWORD, RUN_ID } from "./client";
import { socialUser, giveKarma, createCommunity, type TestUser } from "./helpers/social";

const admin = new Client();
let owner: TestUser;
let mod: TestUser;
let reporter: TestUser;
let author: TestUser;
let community: any;

async function report(postId: number): Promise<number> {
  const res = await reporter.client.post("/api/reports", { postId, reason: `sec015 ${RUN_ID}` });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

async function staffStatus(reportId: number): Promise<string | undefined> {
  for (const status of ["pending", "resolved", "rejected"]) {
    const res = await admin.get(`/api/admin/reports?status=${status}&limit=200`);
    await expectStatus(res, 200);
    const body = await res.json();
    const list = Array.isArray(body) ? body : body.reports ?? body.items ?? [];
    if (list.some((r: any) => r.id === reportId)) return status;
  }
  return undefined;
}

async function postIn(user: TestUser): Promise<number> {
  const res = await user.client.post("/api/posts", { content: `sec015 post ${RUN_ID}`, category: "discussion", communityId: String(community.id) });
  await expectStatus(res, 201);
  return (await res.json()).id;
}

before(async () => {
  assert.ok(ADMIN_USER && ADMIN_PASSWORD, "E2E_ADMIN_USER and E2E_ADMIN_PASSWORD must be set");
  assert.equal((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status, 200);
  owner = await socialUser("r5o");
  mod = await socialUser("r5m");
  reporter = await socialUser("r5r");
  author = await socialUser("r5a");
  await giveKarma(admin, owner.id, 200);
  community = await createCommunity(owner.client, { name: `Sec015 ${RUN_ID}` });
  for (const u of [mod, author, reporter]) await expectStatus(await u.client.post(`/api/communities/${community.id}/join`), 200);
  await expectStatus(await owner.client.patch(`/api/communities/${community.id}/members/${mod.id}/role`, { role: "moderator" }), 200);
});

describe("SEC-015 community decisions on reports do not touch the platform report", () => {
  test("a community decision keeps the report pending for staff and shows up in the mod panel", async () => {
    const reportId = await report(await postIn(author));
    await expectStatus(await mod.client.patch(`/api/communities/${community.id}/reports/${reportId}`, { status: "rejected" }), 200);
    assert.equal(await staffStatus(reportId), "pending", "a community moderator closed the platform report");
    const view = await (await mod.client.get(`/api/communities/${community.id}/reports`)).json();
    assert.equal(view.find((r: any) => r.id === reportId)?.status, "rejected", "the mod panel shows the community decision");
  });

  test("a moderator cannot decide reports about their own content", async () => {
    const reportId = await report(await postIn(mod));
    const res = await mod.client.patch(`/api/communities/${community.id}/reports/${reportId}`, { status: "resolved" });
    assert.equal(res.status, 403);
    assert.equal(await staffStatus(reportId), "pending");
  });

  test("a report staff already rejected cannot be reopened by a community moderator", async () => {
    const author2 = await socialUser("r5b");
    await expectStatus(await author2.client.post(`/api/communities/${community.id}/join`), 200);
    const reportId = await report(await postIn(author2));
    await expectStatus(await admin.patch(`/api/reports/${reportId}`, { status: "rejected" }), 200);
    await mod.client.patch(`/api/communities/${community.id}/reports/${reportId}`, { status: "pending" });
    assert.equal(await staffStatus(reportId), "rejected", "a community moderator reopened a staff decision");
  });
});
