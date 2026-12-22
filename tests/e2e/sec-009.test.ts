// SEC-009: uploaded files follow the access rules of the content they belong to. Media of private communities only
// for members (never cached publicly), files of deleted posts, replaced profile images and deleted accounts are
// gone, nothing is cacheable for a year, and file names cannot be predicted.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client, ADMIN_USER, ADMIN_PASSWORD, RUN_ID, expectStatus, makeImage, uploadProfileImage } from "./client";
import { freshUser, postForm, createCommunity, invite } from "./helpers/content";
import type { TestUser } from "./helpers/content";

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "";
// The clean-up test imports server modules; they read DATABASE_URL when they are first imported.
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.USE_SQLITE = "false";
  process.env.SESSION_SECRET ??= "sec-009-test-secret-0123456789abcdef";
  process.env.DATA_RETENTION_DISABLED = "true";
}

after(async () => {
  if (DATABASE_URL) {
    const { closeDb } = await import("../../server/db");
    await closeDb();
  }
});

const admin = new Client();
let png: Buffer;

before(async () => {
  assert.ok(ADMIN_USER && ADMIN_PASSWORD, "E2E_ADMIN_USER and E2E_ADMIN_PASSWORD must be set");
  assert.equal((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status, 200, "admin login failed");
  png = await makeImage("png", 40, 40);
});

async function imagePost(user: TestUser, fields: Record<string, string> = {}): Promise<any> {
  const res = await postForm(user.client, { content: `media ${RUN_ID}`, category: "discussion", ...fields }, [
    { data: png, type: "image/png", name: "photo.png" },
  ]);
  await expectStatus(res, 201);
  return res.json();
}

async function fetchUpload(client: Client, name: string): Promise<Response> {
  const res = await client.get(`/uploads/${name}`);
  await res.arrayBuffer();
  return res;
}

const cacheControl = (res: Response) => res.headers.get("cache-control") ?? "";

describe("SEC-009: access control for uploaded files", () => {
  test("media of a private community: members only, never publicly cacheable", async () => {
    const priv = await createCommunity(admin, `S9 Priv ${RUN_ID}`, { isPrivate: true });
    const member = await freshUser("s9mem");
    const outsider = await freshUser("s9out");
    await invite(admin, priv.id, member.id);
    const post = await imagePost(member, { communityId: String(priv.id) });

    const anon = await fetchUpload(new Client(), post.mediaUrl);
    assert.equal(anon.status, 404, "anonymous visitor got the private community image");
    const other = await fetchUpload(outsider.client, post.mediaUrl);
    assert.equal(other.status, 404, "non-member got the private community image");

    const own = await fetchUpload(member.client, post.mediaUrl);
    assert.equal(own.status, 200);
    assert.match(cacheControl(own), /private/);
    assert.match(cacheControl(own), /no-store/);
    assert.equal(own.headers.get("content-type"), "image/png");
  });

  test("public post media: served to everyone, cacheable for a limited time only", async () => {
    const author = await freshUser("s9pub");
    const post = await imagePost(author);
    const res = await fetchUpload(new Client(), post.mediaUrl);
    assert.equal(res.status, 200);
    assert.doesNotMatch(cacheControl(res), /immutable/);
    const maxAge = Number(/max-age=(\d+)/.exec(cacheControl(res))?.[1] ?? "0");
    assert.ok(maxAge > 0 && maxAge <= 86_400, `max-age ${maxAge}`);
  });

  test("the media of a deleted post is no longer served", async () => {
    const author = await freshUser("s9del");
    const post = await imagePost(author);
    assert.equal((await fetchUpload(new Client(), post.mediaUrl)).status, 200);
    await expectStatus(await author.client.delete(`/api/posts/${post.id}`), 200, 204);
    assert.equal((await fetchUpload(new Client(), post.mediaUrl)).status, 404);
  });

  test("a replaced avatar is no longer served; an unsaved upload only to its owner", async () => {
    const u = await freshUser("s9ava");
    const first = (await (await uploadProfileImage(u.client, "avatar", png, "image/png", "a.png")).json()).url as string;
    // Not saved yet: the edit dialog shows it as a preview to its owner only
    assert.equal((await fetchUpload(u.client, first.slice("/uploads/".length))).status, 200);
    assert.equal((await fetchUpload(new Client(), first.slice("/uploads/".length))).status, 404);

    await expectStatus(await u.client.patch("/api/profile", { avatarUrl: first }), 200);
    assert.equal((await fetchUpload(new Client(), first.slice("/uploads/".length))).status, 200);

    const second = (await (await uploadProfileImage(u.client, "avatar", png, "image/png", "b.png")).json()).url as string;
    await expectStatus(await u.client.patch("/api/profile", { avatarUrl: second }), 200);
    assert.equal((await fetchUpload(new Client(), second.slice("/uploads/".length))).status, 200);
    assert.equal((await fetchUpload(new Client(), first.slice("/uploads/".length))).status, 404, "old avatar still served");
  });

  test("the avatar of a deleted account is no longer served", async () => {
    const u = await freshUser("s9gone");
    const url = (await (await uploadProfileImage(u.client, "avatar", png, "image/png", "a.png")).json()).url as string;
    await expectStatus(await u.client.patch("/api/profile", { avatarUrl: url }), 200);
    assert.equal((await fetchUpload(new Client(), url.slice("/uploads/".length))).status, 200);
    await expectStatus(await admin.delete(`/api/admin/users/${u.id}`), 200);
    assert.equal((await fetchUpload(new Client(), url.slice("/uploads/".length))).status, 404);
  });

  test("theme backgrounds are only served to their owner", async () => {
    const u = await freshUser("s9bg");
    const form = new FormData();
    form.append("background", new Blob([png], { type: "image/png" }), "bg.png");
    const up = await u.client.request("POST", "/api/user/themes/background", { form });
    await expectStatus(up, 200);
    const { fileRef } = await up.json();
    const own = await fetchUpload(u.client, fileRef);
    assert.equal(own.status, 200);
    assert.match(cacheControl(own), /private/);
    assert.equal((await fetchUpload(new Client(), fileRef)).status, 404);
  });

  test("file names come from a CSPRNG, not from the clock and Math.random()", async () => {
    const author = await freshUser("s9name");
    const post = await imagePost(author);
    assert.match(post.mediaUrl, /^[0-9a-f]{32}\.png$/);
    const url = (await (await uploadProfileImage(author.client, "avatar", png, "image/png", "a.png")).json()).url as string;
    assert.match(url, new RegExp(`^/uploads/profile-u${author.id}-[0-9a-f]{32}\\.webp$`));
  });

  test("names outside the upload format and unknown files answer 404", async () => {
    for (const name of ["does-not-exist.png", ".gitkeep", "x.html", "%2e%2e%2fpackage.json"]) {
      const res = await fetchUpload(new Client(), name);
      assert.equal(res.status, 404, `${name} → ${res.status}`);
    }
  });
});

describe("SEC-009: clean-up of files nothing refers to", { skip: DATABASE_URL ? false : "E2E_DATABASE_URL not set" }, () => {
  test("orphaned files go to quarantine after a day and are deleted 30 days later; referenced files stay", async () => {
    const author = await freshUser("s9sweep");
    const post = await imagePost(author);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec009-"));
    try {
      const now = new Date();
      const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
      const write = (name: string, when: Date) => {
        fs.writeFileSync(path.join(dir, name), "x");
        fs.utimesSync(path.join(dir, name), when, when);
      };
      write(post.mediaUrl, twoDaysAgo); // still used by a post
      write("0123456789abcdef0123456789abcdef.png", twoDaysAgo); // nothing refers to it (deleted post)
      write("fedcba9876543210fedcba9876543210.png", now); // too new: may be an upload that is not saved yet
      fs.mkdirSync(path.join(dir, ".quarantine"));
      const longAgo = new Date(now.getTime() - 40 * 86_400_000);
      fs.writeFileSync(path.join(dir, ".quarantine", "old.png"), "x");
      fs.utimesSync(path.join(dir, ".quarantine", "old.png"), longAgo, longAgo);

      const { sweepOrphanUploads } = await import("../../server/db-maintenance/upload-files");
      const summary = await sweepOrphanUploads(now, dir);
      assert.deepEqual(summary, { quarantined: 1, deleted: 1 });
      assert.ok(fs.existsSync(path.join(dir, post.mediaUrl)), "a referenced file was moved");
      assert.ok(fs.existsSync(path.join(dir, "fedcba9876543210fedcba9876543210.png")), "a fresh file was moved");
      assert.ok(fs.existsSync(path.join(dir, ".quarantine", "0123456789abcdef0123456789abcdef.png")), "orphan not in quarantine");
      assert.ok(!fs.existsSync(path.join(dir, "0123456789abcdef0123456789abcdef.png")));
      assert.ok(!fs.existsSync(path.join(dir, ".quarantine", "old.png")), "quarantine older than 30 days kept");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
