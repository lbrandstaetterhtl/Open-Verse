// SEC-004: the per-account login limit must not be bypassable via credentials in the query string or Unicode
// variants of the account name (PostgreSQL lower() folds e.g. U+0130 "İ" to "i").
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { makeUser, freshClient, uniqueIp } from "./helpers/auth";
import { Client } from "./client";

describe("SEC-004 login input", () => {
  test("credentials in the query string are rejected (400), the session stays anonymous", async () => {
    const u = await makeUser("s4query");
    const c = freshClient();
    await c.refreshCsrf();
    const qs = new URLSearchParams({ username: u.username, password: u.password }).toString();
    const res = await c.post(`/api/login?${qs}`, {});
    assert.equal(res.status, 400, `query-string login answered ${res.status}`);
    assert.equal((await c.get("/api/user")).status, 401);

    // Also when the body carries other credentials: the query must never be used
    const both = await c.post(`/api/login?${qs}`, { username: u.username, password: "wrong-pass" });
    assert.equal(both.status, 400);
  });

  test("Unicode look-alikes of an account name do not reach the account", async () => {
    const u = await makeUser("s4uni"); // contains an "i"
    const variant = u.username.replace("i", "\u0130");
    assert.notEqual(variant, u.username);
    const c = freshClient();
    const res = await c.login(variant, u.password);
    assert.notEqual(res.status, 200, "login with a Unicode variant of the name succeeded");
    assert.equal((await c.get("/api/user")).status, 401);
  });

  test("Unicode variants and query strings get no fresh attempt budget", async () => {
    const u = await makeUser("s4budget");
    const ip = uniqueIp();
    const c = new Client(ip);
    await c.refreshCsrf();
    for (let i = 0; i < 20; i++) await c.post("/api/login", { username: u.username, password: `bad-${i}` });
    const statuses: number[] = [];
    for (const name of [u.username.toUpperCase(), u.username.replace("i", "\u0130")]) {
      statuses.push((await c.post("/api/login", { username: name, password: "bad-x" })).status);
    }
    const qs = new URLSearchParams({ username: u.username, password: "bad-y" }).toString();
    statuses.push((await c.post(`/api/login?${qs}`, {})).status);
    assert.ok(statuses.every((s) => s === 429 || s === 400), `fresh attempts after the limit: ${statuses.join(",")}`);
  });
});
