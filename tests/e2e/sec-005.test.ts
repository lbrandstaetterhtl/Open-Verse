// SEC-005: admin settings are validated per setting, security settings (allowlist, retention, session timeout,
// maintenance mode, secrets) are owner-only, and an allowlist change never locks the acting owner out.
// Every changed setting is restored in `after` (an allowlist only ever contains the owner session's address).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, expectStatus } from "./client";
import { Cleanup, ownerSession, makeAdmin, makeOwner } from "./helpers/admin";

const cleanup = new Cleanup();
let owner: Client;
let settings: any[] = [];
const original = new Map<number, string>();

const byKey = (key: string) => {
  const s = settings.find((x) => x.key === key);
  assert.ok(s, `setting ${key} exists`);
  if (!original.has(s.id)) original.set(s.id, s.value);
  return s.id as number;
};

before(async () => {
  owner = await ownerSession();
  settings = await (await owner.get("/api/admin/settings")).json();
});

after(async () => {
  // allowlist first, so the rest of the restore cannot be locked out
  const allowlist = settings.find((x) => x.key === "admin_ip_allowlist");
  if (allowlist) await owner.patch(`/api/admin/settings/${allowlist.id}`, { value: "" });
  for (const [id, value] of original) await owner.patch(`/api/admin/settings/${id}`, { value });
  await owner.post("/api/admin/settings/clear-cache", {});
  await cleanup.run(await ownerSession());
});

describe("SEC-005 admin settings", () => {
  test("security settings and maintenance mode are owner-only", async () => {
    const admin = await makeAdmin(owner, cleanup, "s5set", ["settings"]);
    const allow = await admin.client.patch(`/api/admin/settings/${byKey("admin_ip_allowlist")}`, { value: `${admin.client.ip}, ${owner.ip}` });
    assert.equal(allow.status, 403);
    assert.equal((await allow.json()).code, "OWNER_ONLY_SETTING");
    assert.equal((await admin.client.patch(`/api/admin/settings/${byKey("data_retention_days")}`, { value: "1" })).status, 403);
    assert.equal((await admin.client.patch(`/api/admin/settings/${byKey("session_timeout_minutes")}`, { value: "5" })).status, 403);
    assert.equal((await admin.client.patch(`/api/admin/settings/${byKey("maintenance_mode")}`, { value: "true" })).status, 403);
    // ordinary settings stay with the settings permission
    await expectStatus(await admin.client.patch(`/api/admin/settings/${byKey("post_cooldown_seconds")}`, { value: "31" }), 200);
    const listed = await (await admin.client.get("/api/admin/settings")).json();
    assert.equal(listed.find((s: any) => s.key === "admin_ip_allowlist").ownerOnly, true);
    assert.equal(listed.find((s: any) => s.key === "post_cooldown_seconds").ownerOnly, false);
  });

  test("values are checked against the setting's type and range", async () => {
    const bad: Array<[string, unknown]> = [
      ["site_name", "x".repeat(900_000)],
      ["maintenance_mode", { evil: true }],
      ["post_cooldown_seconds", "-100"],
      ["session_timeout_minutes", "abc"],
      ["support_email", ["a", { b: 1 }]],
      ["max_upload_size_mb", 1e308],
      ["data_retention_days", "1"],
      ["registration_enabled", "yes"],
    ];
    for (const [key, value] of bad) {
      const res = await owner.patch(`/api/admin/settings/${byKey(key)}`, { value });
      assert.equal(res.status, 400, `${key} = ${JSON.stringify(value).slice(0, 40)} must be refused`);
    }
    await expectStatus(await owner.patch(`/api/admin/settings/${byKey("data_retention_days")}`, { value: "30" }), 200);
    await expectStatus(await owner.patch(`/api/admin/settings/${byKey("data_retention_days")}`, { value: "0" }), 200);
    await expectStatus(await owner.patch(`/api/admin/settings/${byKey("session_timeout_minutes")}`, { value: 0 }), 200);
    await expectStatus(await owner.patch(`/api/admin/settings/${byKey("registration_enabled")}`, { value: true }), 200);
    const after = await (await owner.get("/api/admin/settings")).json();
    assert.equal(after.find((s: any) => s.key === "registration_enabled").value, "true");
  });

  test("the IP allowlist takes IP addresses only and must contain the acting owner's address", async () => {
    const id = byKey("admin_ip_allowlist");
    // a second owner tries to set a list without their own address (the main owner's address is in it, so
    // nobody else is locked out if this is accepted)
    const ownerB = await makeOwner(owner, cleanup, "s5own");
    const lock = await ownerB.client.patch(`/api/admin/settings/${id}`, { value: owner.ip });
    assert.equal(lock.status, 400);
    assert.equal((await lock.json()).code, "ALLOWLIST_LOCKOUT");
    assert.equal((await owner.patch(`/api/admin/settings/${id}`, { value: `not-an-ip, ${owner.ip}` })).status, 400);

    await expectStatus(await owner.patch(`/api/admin/settings/${id}`, { value: `${owner.ip}, 2001:db8::1` }), 200);
    await expectStatus(await owner.get("/api/admin/users?limit=1"), 200);
    await expectStatus(await owner.patch(`/api/admin/settings/${id}`, { value: "" }), 200);
  });
});
