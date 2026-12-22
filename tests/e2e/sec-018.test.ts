// SEC-018: in SQLite mode (USE_SQLITE=true) the user rows must have the same shape as in PostgreSQL, otherwise
// isShadowBanned is never set and shadow bans have no effect. Runs the storage and visibility code directly on a
// fresh SQLite file (no server needed).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Request } from "express";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec018-"));
process.env.USE_SQLITE = "true";
process.env.SQLITE_PATH = path.join(dir, "test.db");
process.env.SESSION_SECRET ??= "sec-018-test-secret-0123456789abcdef";
process.env.DATA_RETENTION_DISABLED = "true";
// The SQLite session store starts a 15-minute clean-up interval that cannot be stopped; unref'd intervals let
// this test process end when the tests are done.
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = ((handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
  realSetInterval(handler, ms, ...args).unref()) as unknown as typeof setInterval;

type Mods = {
  storage: typeof import("../../server/storage/user-storage");
  db: typeof import("../../server/db");
  access: typeof import("../../server/utils/community-access");
};
let m: Mods;

before(async () => {
  m = {
    storage: await import("../../server/storage/user-storage"),
    db: await import("../../server/db"),
    access: await import("../../server/utils/community-access"),
  };
});

after(async () => {
  await m?.db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

const asViewer = (user: unknown) => ({ user, isAuthenticated: () => !!user }) as unknown as Request;

describe("SEC-018: SQLite user rows have the PostgreSQL shape", () => {
  test("a shadow ban is visible to the visibility checks and hides the author's posts", async () => {
    const users = new m.storage.UserStorage();
    const author = await users.createUser({ username: "s18author", email: "s18a@e2e.test", password: "x" });
    const reader = await users.createUser({ username: "s18reader", email: "s18r@e2e.test", password: "x" });
    m.db.getSqlite().prepare("UPDATE users SET is_shadow_banned = 1, display_name = 'Shown Name', avatar_url = '/uploads/a.png' WHERE id = ?").run(author.id);

    const loaded = await users.getUser(author.id);
    assert.equal(loaded?.isShadowBanned, 1);
    assert.equal(loaded?.displayName, "Shown Name");
    assert.equal(loaded?.avatarUrl, "/uploads/a.png");
    assert.equal((await users.getUserByUsername("s18author"))?.isShadowBanned, 1);
    assert.equal((await users.getUsersByIds([author.id]))[0]?.isShadowBanned, 1);
    assert.ok(loaded?.createdAt instanceof Date && !Number.isNaN(loaded.createdAt.getTime()));

    const post = { authorId: author.id, communityId: null };
    assert.equal(await m.access.canViewPost(asViewer(undefined), post), false, "anonymous visitor sees the shadow-banned post");
    assert.equal(await m.access.canViewPost(asViewer(await users.getUser(reader.id)), post), false, "other user sees the shadow-banned post");
    assert.equal(await m.access.canViewPost(asViewer(loaded), post), true, "the author no longer sees their own post");
  });

  test("follower lists carry the shadow flag too", async () => {
    const users = new m.storage.UserStorage();
    const a = await users.createUser({ username: "s18f1", email: "s18f1@e2e.test", password: "x" });
    const b = await users.createUser({ username: "s18f2", email: "s18f2@e2e.test", password: "x" });
    m.db.getSqlite().prepare("UPDATE users SET is_shadow_banned = 1 WHERE id = ?").run(a.id);
    await users.followUser(a.id, b.id);
    const followers = await users.getFollowers(b.id);
    assert.equal(followers[0]?.isShadowBanned, 1);
    assert.equal((await users.getFollowing(a.id))[0]?.username, "s18f2");
  });
});
