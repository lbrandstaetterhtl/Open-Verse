// SEC-007: image processing must have a bounded cost. An animation above the pixel budget is rejected before it
// is decoded, a post upload is not processed while the author is still in the posting cooldown, and one account
// cannot keep the image workers busy with an endless stream of uploads.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { PNG_1X1, RUN_ID } from "./client";
import { freshUser, createPost, postForm } from "./helpers/content";
import type { Client } from "./client";

/** 100 different frames of 1200×1200 = 144 megapixels in total, but only ~200 KB on the wire. */
async function animationBomb(): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  const W = 1200;
  const N = 100;
  const raw = Buffer.alloc(W * W * N);
  for (let i = 0; i < N; i++) raw.fill((i * 37) & 255, i * W * W, (i + 1) * W * W);
  return sharp(raw, { raw: { width: W, height: W * N, channels: 1, pageHeight: W } }).gif({ effort: 1 }).toBuffer();
}

function uploadBackground(client: Client, data: Buffer, type: string, name: string): Promise<Response> {
  const form = new FormData();
  form.append("background", new Blob([data], { type }), name);
  return client.request("POST", "/api/user/themes/background", { form });
}

describe("SEC-007: bounded image work", () => {
  test("an animation above the pixel budget is rejected instead of being re-encoded", async () => {
    const u = await freshUser("s7bomb");
    const gif = await animationBomb();
    const started = Date.now();
    const res = await uploadBackground(u.client, gif, "image/gif", "bomb.gif");
    const ms = Date.now() - started;
    const body = await res.text();
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${body}`);
    assert.ok(ms < 5_000, `rejection took ${ms} ms`);
  });

  test("a post upload during the posting cooldown answers 429 before the file is processed", async () => {
    const u = await freshUser("s7cool");
    await createPost(u, { content: `first ${RUN_ID}` });
    // Valid PNG signature, broken image data: processing it would answer 400 INVALID_IMAGE.
    const broken = Buffer.concat([PNG_1X1.subarray(0, 33), Buffer.alloc(64, 0x41)]);
    const res = await postForm(u.client, { content: `second ${RUN_ID}`, category: "discussion" }, [
      { data: broken, type: "image/png", name: "broken.png" },
    ]);
    const body = await res.text();
    assert.equal(res.status, 429, `expected the cooldown first, got ${res.status}: ${body}`);
    assert.equal(JSON.parse(body).code, "POST_COOLDOWN");
  });

  test("one account cannot upload images without limit", async () => {
    const u = await freshUser("s7rate");
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await uploadBackground(u.client, PNG_1X1, "image/png", `bg${i}.png`);
      statuses.push(res.status);
      if (res.status === 429) {
        assert.equal((await res.json()).code, "UPLOAD_RATE_LIMITED");
        break;
      }
      await res.arrayBuffer();
    }
    assert.ok(statuses.includes(429), `no limit after ${statuses.length} uploads: ${statuses.join(",")}`);
    assert.equal(statuses[0], 200);
  });
});
