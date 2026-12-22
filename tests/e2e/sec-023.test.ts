// SEC-023: sessions had only a sliding 24 h cookie: a stolen session used once a day never ended, and there was
// no absolute lifetime (the setting text even promised one). Sessions now end SESSION_MAX_AGE_DAYS (default 30)
// after their start, on HTTP and on the WebSocket.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { Client, newUser } from "./client";
import { openSocket } from "./helpers/social";

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "";
let db: pg.Client;

before(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
});

after(async () => {
  await db.end();
});

function sidOf(c: Client): string {
  const raw = decodeURIComponent(c.cookies.get("connect.sid")!);
  return raw.slice(2, raw.lastIndexOf("."));
}

async function sessionRow(c: Client): Promise<Record<string, unknown>> {
  const r = await db.query("SELECT sess FROM session WHERE sid = $1", [sidOf(c)]);
  const sess = r.rows[0]?.sess;
  return typeof sess === "string" ? JSON.parse(sess) : sess;
}

/**
 * Moves the session's start back by `days`. lastSeen moves to two minutes ago: no idle timeout, but the next
 * request refreshes it, so the session (and its cookie) is written again.
 */
async function ageSession(c: Client, days: number) {
  const r = await db.query(
    `UPDATE session SET sess = jsonb_set(jsonb_set(sess::jsonb, '{createdAt}', to_jsonb($2::bigint)), '{lastSeen}', to_jsonb($3::bigint))::json WHERE sid = $1`,
    [sidOf(c), Date.now() - days * 24 * 3600 * 1000, Date.now() - 120_000],
  );
  assert.equal(r.rowCount, 1);
}

describe("SEC-023: absolute session lifetime", { skip: DATABASE_URL ? false : "E2E_DATABASE_URL not set" }, () => {
  test("a logged-in session records its start time", async () => {
    const u = await newUser("s23start");
    assert.equal((await u.client.get("/api/user")).status, 200);
    const sess = await sessionRow(u.client);
    assert.equal(typeof sess.createdAt, "number", "session has no start time");
    assert.ok(Math.abs(Date.now() - Number(sess.createdAt)) < 60_000);
  });

  test("an active session ends 30 days after its start, however often it is used", async () => {
    const u = await newUser("s23old");
    assert.equal((await u.client.get("/api/user")).status, 200);
    await ageSession(u.client, 29);
    assert.equal((await u.client.get("/api/user")).status, 200, "29-day-old session must still work");
    await ageSession(u.client, 31);
    assert.equal((await u.client.get("/api/user")).status, 401, "31-day-old session still logged in");
    assert.equal((await u.client.get("/api/user")).status, 401);
    // the user can log in again and gets a fresh session
    assert.equal((await u.client.login(u.username, u.password)).status, 200);
    assert.equal((await u.client.get("/api/user")).status, 200);
  });

  test("the cookie of a session near its end expires with the session, not 24 h later", async () => {
    const u = await newUser("s23cook");
    await u.client.get("/api/user");
    await ageSession(u.client, 30 - 1 / 24); // one hour left
    const res = await u.client.get("/api/user");
    assert.equal(res.status, 200);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("connect.sid="));
    assert.ok(cookie, "no session cookie sent");
    const expires = Date.parse(/Expires=([^;]+)/i.exec(cookie!)![1]);
    assert.ok(expires - Date.now() < 2 * 3600 * 1000, `cookie outlives the session: ${new Date(expires).toISOString()}`);
  });

  test("the WebSocket of an expired session is refused and an open one is closed", async () => {
    const u = await newUser("s23ws");
    await u.client.get("/api/user");
    const r = await openSocket(u.client);
    assert.ok(r.socket);
    await ageSession(u.client, 31);
    const closed = new Promise<number>((resolve) => r.socket!.ws.once("close", (code: number) => resolve(code)));
    const f = await newUser("s23f");
    await f.client.post(`/api/follow/${u.id}`);
    assert.equal(await Promise.race([closed, new Promise<number>((res) => setTimeout(() => res(-1), 5000))]), 4001);
    assert.equal(r.socket!.notifications().length, 0);
    assert.equal((await openSocket(u.client)).status, 401);
  });
});

describe("SEC-023: a stolen session cannot block the owner's password change", () => {
  test("wrong current passwords from another session do not lock this session's password change", async () => {
    const victim = await newUser("s23pw");
    const thief = new Client();
    for (const [k, v] of victim.client.cookies) thief.cookies.set(k, v);
    // the thief's copy of the cookie is the same session; the owner logs in again on their own device
    const owner = new Client();
    assert.equal((await owner.login(victim.username, victim.password)).status, 200);
    await thief.refreshCsrf();
    for (let i = 0; i < 6; i++) {
      const r = await thief.patch("/api/profile/password", { currentPassword: `wrong-${i}-Passw0rd!`, newPassword: "Thief-Passw0rd-2026!" });
      assert.ok(r.status === 400 || r.status === 429, `thief attempt ${i}: ${r.status}`);
    }
    const res = await owner.patch("/api/profile/password", { currentPassword: victim.password, newPassword: "Owner-Passw0rd-2026!" });
    assert.equal(res.status, 200, "owner's password change was locked by the thief's failures");
    // the password change ends the stolen session
    assert.equal((await thief.get("/api/user")).status, 401);
  });
});
