// SEC-036: logging in to a banned account must not reveal whether the password was right, except to a browser
// that has signed in to that account before (the owner learns about the ban, a password guesser does not).
import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import { ADMIN_USER, ADMIN_PASSWORD, expectStatus } from "./client";
import { makeUser, freshClient } from "./helpers/auth";

const admin = freshClient();
before(async () => {
  assert.equal((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status, 200);
});

describe("SEC-036 banned account login", () => {
  test("right and wrong password give the same answer to an unknown browser", async () => {
    const u = await makeUser("s36ban");
    await expectStatus(await admin.post("/api/admin/bans", { ban_type: "account", user_id: u.id, reason: "e2e", duration_hours: 1 }), 200);

    const right = await freshClient().login(u.username, u.password);
    const rightText = await right.text();
    const wrong = await freshClient().login(u.username, "Wrong-Passw0rd!");
    const wrongText = await wrong.text();
    assert.equal(right.status, wrong.status);
    assert.equal(rightText, wrongText, `right password answered "${rightText}", wrong "${wrongText}"`);
  });

  test("the account's own browser is told about the ban", async () => {
    const u = await makeUser("s36own");
    await expectStatus(await admin.post("/api/admin/bans", { ban_type: "account", user_id: u.id, reason: "e2e", duration_hours: 1 }), 200);
    const res = await u.client.login(u.username, u.password);
    assert.equal(res.status, 401);
    assert.match(await res.text(), /banned/i);
  });
});
