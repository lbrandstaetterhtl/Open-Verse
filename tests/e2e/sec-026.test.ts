// SEC-026: email verification tokens must be redeemable (once, before expiry), and changing the email address
// must require the current password and reset the verified flag.
import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { makeUser, freshClient, uniqueName } from "./helpers/auth";

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "";
const needsDb = DATABASE_URL ? false : "E2E_DATABASE_URL not set";

let pgClient: any = null;
async function q(text: string, values: unknown[] = []): Promise<any[]> {
  if (!pgClient) {
    const pg = (await import("pg")).default;
    pgClient = new pg.Client({ connectionString: DATABASE_URL });
    await pgClient.connect();
  }
  return (await pgClient.query(text, values)).rows;
}
after(async () => {
  await pgClient?.end().catch(() => undefined);
});

const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

async function me(client: { get: (p: string) => Promise<Response> }) {
  const res = await client.get("/api/user");
  assert.equal(res.status, 200);
  return res.json();
}

describe("SEC-026 email change", () => {
  test("needs the current password", async () => {
    const u = await makeUser("s26pw");
    const newEmail = `${uniqueName("s26n")}@e2e.test`;
    const missing = await u.client.patch("/api/profile", { email: newEmail });
    assert.equal(missing.status, 400, `email change without password answered ${missing.status}`);
    const wrong = await u.client.patch("/api/profile", { email: newEmail, currentPassword: "Wrong-Passw0rd!" });
    assert.equal(wrong.status, 400);
    assert.equal((await me(u.client)).email, u.email, "email changed without the right password");
  });

  test("with the current password it works and resets the verified flag", { skip: needsDb }, async () => {
    const u = await makeUser("s26ok");
    await q("update users set email_verified = 1 where id = $1", [u.id]);
    const newEmail = `${uniqueName("s26m")}@e2e.test`;
    const res = await u.client.patch("/api/profile", { email: newEmail, currentPassword: u.password });
    assert.equal(res.status, 200, await res.text());
    const self = await me(u.client);
    assert.equal(self.email, newEmail);
    assert.ok(!self.emailVerified, "new address counts as verified");
  });

  test("other profile fields still save without a password; an unchanged email is no change", async () => {
    const u = await makeUser("s26bio");
    assert.equal((await u.client.patch("/api/profile", { bio: "hello" })).status, 200);
    assert.equal((await u.client.patch("/api/profile", { email: u.email, bio: "again" })).status, 200);
  });
});

describe("SEC-026 email verification link", () => {
  test("a valid token verifies the address once; reuse and expired tokens do nothing", { skip: needsDb }, async () => {
    const u = await makeUser("s26ver");
    await q("update users set email_verified = 0 where id = $1", [u.id]);
    const token = crypto.randomBytes(32).toString("hex");
    await q("insert into verification_tokens (token, user_id, expires_at) values ($1, $2, now() + interval '1 hour')", [sha256(token), u.id]);

    const anon = freshClient();
    const res = await anon.get(`/api/verify-email?token=${token}`);
    assert.equal(res.status, 302, `verification link answered ${res.status}`);
    assert.match(res.headers.get("location") ?? "", /email_verified=1/);
    assert.equal((await q("select email_verified from users where id = $1", [u.id]))[0].email_verified, 1);
    assert.equal((await q("select id from verification_tokens where token = $1", [sha256(token)])).length, 0, "token not consumed");

    const again = await anon.get(`/api/verify-email?token=${token}`);
    assert.equal(again.status, 302);
    assert.match(again.headers.get("location") ?? "", /email_verified=0/);

    const v = await makeUser("s26exp");
    await q("update users set email_verified = 0 where id = $1", [v.id]);
    const old = crypto.randomBytes(32).toString("hex");
    await q("insert into verification_tokens (token, user_id, expires_at) values ($1, $2, now() - interval '1 minute')", [sha256(old), v.id]);
    const expired = await anon.get(`/api/verify-email?token=${old}`);
    assert.match(expired.headers.get("location") ?? "", /email_verified=0/);
    assert.equal((await q("select email_verified from users where id = $1", [v.id]))[0].email_verified, 0);

    const junk = await anon.get(`/api/verify-email?token=${"x".repeat(5000)}`);
    assert.equal(junk.status, 302);
  });

  test("changing the email invalidates links sent to the old address", { skip: needsDb }, async () => {
    const u = await makeUser("s26old");
    const token = crypto.randomBytes(32).toString("hex");
    await q("insert into verification_tokens (token, user_id, expires_at) values ($1, $2, now() + interval '1 hour')", [sha256(token), u.id]);
    const newEmail = `${uniqueName("s26o")}@e2e.test`;
    assert.equal((await u.client.patch("/api/profile", { email: newEmail, currentPassword: u.password })).status, 200);
    assert.equal((await q("select id from verification_tokens where token = $1", [sha256(token)])).length, 0, "old link still valid");
  });
});
