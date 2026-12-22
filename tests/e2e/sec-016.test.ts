// SEC-016: nobody becomes a member or moderator of a community without their consent. An invitation is only an
// offer the invited user accepts (join) or declines; only existing members can be made moderators.
import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import { Client, expectStatus, ADMIN_USER, ADMIN_PASSWORD, RUN_ID } from "./client";
import { socialUser, giveKarma, createCommunity, membersOf, notificationsOf, type TestUser } from "./helpers/social";

const admin = new Client();
let owner: TestUser;
let mod: TestUser;
let community: any;
let publicCommunity: any;

const isMember = async (communityId: number, userId: number) =>
  (await membersOf(owner.client, communityId)).some((m) => m.userId === userId);

before(async () => {
  assert.ok(ADMIN_USER && ADMIN_PASSWORD, "E2E_ADMIN_USER and E2E_ADMIN_PASSWORD must be set");
  assert.equal((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status, 200);
  owner = await socialUser("i6o");
  mod = await socialUser("i6m");
  await giveKarma(admin, owner.id, 200);
  community = await createCommunity(owner.client, { name: `Sec016 priv ${RUN_ID}`, isPrivate: true });
  publicCommunity = await createCommunity(owner.client, { name: `Sec016 pub ${RUN_ID}` });
  assert.equal((await mod.client.post(`/api/communities/${community.id}/join`)).status, 202);
  await expectStatus(await owner.client.post(`/api/communities/${community.id}/requests/${mod.id}/approve`), 200);
  await expectStatus(await owner.client.post(`/api/communities/${community.id}/moderators`, { userId: mod.id }), 200);
});

describe("SEC-016 invitations need the invited user's consent", () => {
  test("an invitation does not make the user a member; it shows as 'invited' and is announced once", async () => {
    const v = await socialUser("i6v");
    await expectStatus(await mod.client.post(`/api/communities/${community.id}/invite`, { userId: v.id }), 200);
    assert.equal(await isMember(community.id, v.id), false, "invited user became a member without consent");
    const view = await (await v.client.get(`/api/communities/${community.slug}`)).json();
    assert.equal(view.requestStatus, "invited");
    assert.equal(view.memberInfo, null);
    assert.ok(!(await (await v.client.get("/api/user/communities")).json()).some((c: any) => c.id === community.id));
    const n = (await notificationsOf(v.client)).filter((x) => x.communityId === community.id);
    assert.deepEqual(n.map((x) => x.type), ["community_invite"]);
    // A second invitation while one is open is refused (no notification spam)
    assert.equal((await owner.client.post(`/api/communities/${community.id}/invite`, { userId: v.id })).status, 409);
  });

  test("accepting (join) makes the invited user a member, also of a private community", async () => {
    const v = await socialUser("i6a");
    await expectStatus(await owner.client.post(`/api/communities/${community.id}/invite`, { userId: v.id }), 200);
    await expectStatus(await v.client.post(`/api/communities/${community.id}/join`), 200);
    assert.equal(await isMember(community.id, v.id), true);
  });

  test("declining removes the invitation; the user can not be re-invited right away", async () => {
    const v = await socialUser("i6d");
    await expectStatus(await owner.client.post(`/api/communities/${publicCommunity.id}/invite`, { userId: v.id }), 200);
    assert.equal(await isMember(publicCommunity.id, v.id), false);
    await expectStatus(await v.client.post(`/api/communities/${publicCommunity.id}/invite/decline`), 200);
    const view = await (await v.client.get(`/api/communities/${publicCommunity.slug}`)).json();
    assert.notEqual(view.requestStatus, "invited");
    assert.equal((await owner.client.post(`/api/communities/${publicCommunity.id}/invite`, { userId: v.id })).status, 409);
    assert.equal((await v.client.post(`/api/communities/${publicCommunity.id}/invite/decline`)).status, 404, "nothing left to decline");
  });

  test("leaving after accepting is final: a new invitation is again only an offer", async () => {
    const v = await socialUser("i6l");
    await expectStatus(await owner.client.post(`/api/communities/${publicCommunity.id}/invite`, { userId: v.id }), 200);
    await expectStatus(await v.client.post(`/api/communities/${publicCommunity.id}/join`), 200);
    await expectStatus(await v.client.post(`/api/communities/${publicCommunity.id}/leave`), 200);
    await expectStatus(await owner.client.post(`/api/communities/${publicCommunity.id}/invite`, { userId: v.id }), 200);
    assert.equal(await isMember(publicCommunity.id, v.id), false);
  });

  test("only existing members can be made moderators", async () => {
    const v = await socialUser("i6x");
    const res = await owner.client.post(`/api/communities/${community.id}/moderators`, { userId: v.id });
    assert.equal(res.status, 404);
    assert.equal(await isMember(community.id, v.id), false, "a non-member was added as moderator");
    assert.ok(!(await (await v.client.get("/api/user/moderated-communities")).json()).some((c: any) => c.id === community.id));
  });

  test("an invitation for a user who already asked to join approves that request", async () => {
    const v = await socialUser("i6r");
    assert.equal((await v.client.post(`/api/communities/${community.id}/join`)).status, 202);
    await expectStatus(await owner.client.post(`/api/communities/${community.id}/invite`, { userId: v.id }), 200);
    assert.equal(await isMember(community.id, v.id), true);
  });
});
