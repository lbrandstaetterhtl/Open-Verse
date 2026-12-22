// SEC-008: every multipart route has limits for text fields, not only for the file. Without them multer reads any
// number of ~1 MB fields into memory before the route answers.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { PNG_1X1 } from "./client";
import { freshUser } from "./helpers/content";

async function answer(res: Response): Promise<{ status: number; code?: string; text: string }> {
  const text = await res.text();
  let code: string | undefined;
  try {
    code = JSON.parse(text).code;
  } catch {
    code = undefined;
  }
  return { status: res.status, code, text };
}

describe("SEC-008: field limits on every upload route", () => {
  test("profile upload: more text fields than the form has are rejected", async () => {
    const u = await freshUser("s8prof");
    const form = new FormData();
    form.append("type", "avatar");
    for (let i = 0; i < 40; i++) form.append(`junk${i}`, "x".repeat(1024));
    form.append("image", new Blob([PNG_1X1], { type: "image/png" }), "a.png");
    const r = await answer(await u.client.request("POST", "/api/profile-upload", { form }));
    assert.equal(r.status, 400, `expected 400, got ${r.status}: ${r.text}`);
    assert.equal(r.code, "LIMIT_FIELD_COUNT");
  });

  test("theme background: an oversized text field is rejected with 400, not read into memory", async () => {
    const u = await freshUser("s8bg");
    const form = new FormData();
    form.append("junk", "x".repeat(512 * 1024));
    form.append("background", new Blob([PNG_1X1], { type: "image/png" }), "bg.png");
    const r = await answer(await u.client.request("POST", "/api/user/themes/background", { form }));
    assert.equal(r.status, 400, `expected 400, got ${r.status}: ${r.text}`);
    assert.equal(r.code, "LIMIT_FIELD_VALUE");
  });

  test("theme background: many text fields are rejected with 400", async () => {
    const u = await freshUser("s8bgn");
    const form = new FormData();
    for (let i = 0; i < 40; i++) form.append(`junk${i}`, "x");
    form.append("background", new Blob([PNG_1X1], { type: "image/png" }), "bg.png");
    const r = await answer(await u.client.request("POST", "/api/user/themes/background", { form }));
    assert.equal(r.status, 400, `expected 400, got ${r.status}: ${r.text}`);
    assert.equal(r.code, "LIMIT_FIELD_COUNT");
  });

  test("a body announced larger than the route's limit is refused before it is read", async () => {
    const u = await freshUser("s8len");
    const form = new FormData();
    form.append("type", "avatar");
    form.append("image", new Blob([Buffer.alloc(12 * 1024 * 1024, 1)], { type: "image/png" }), "big.png");
    const r = await answer(await u.client.request("POST", "/api/profile-upload", { form }));
    assert.equal(r.status, 413, `expected 413, got ${r.status}: ${r.text}`);
  });
});
