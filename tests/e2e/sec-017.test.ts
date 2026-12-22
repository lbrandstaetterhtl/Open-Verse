// SEC-017: uploaded videos are parsed as containers (not recognised by 4–8 bytes) and stored without location,
// device and time metadata.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID } from "./client";
import { freshUser, postForm } from "./helpers/content";
import { mp4, webm } from "./helpers/media";

async function postVideo(data: Buffer, type: string, name: string) {
  const u = await freshUser("s17");
  const res = await postForm(u.client, { content: `video ${RUN_ID}`, category: "discussion" }, [{ data, type, name }]);
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function stored(mediaUrl: string): Promise<Buffer> {
  const res = await new Client().get(`/uploads/${mediaUrl}`);
  assert.equal(res.status, 200);
  return Buffer.from(await res.arrayBuffer());
}

describe("SEC-017: video validation and metadata removal", () => {
  test("an MP4 signature followed by arbitrary bytes is rejected", async () => {
    const fake = Buffer.concat([Buffer.from("00000018667479706973736f6d", "hex"), Buffer.alloc(11), Buffer.from("<html><script>alert(1)</script></html>")]);
    const r = await postVideo(fake, "video/mp4", "evil.html");
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, "INVALID_VIDEO");
  });

  test("a WebM signature followed by text is rejected", async () => {
    const fake = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.from("just some text, not a video")]);
    const r = await postVideo(fake, "video/webm", "x.webm");
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, "INVALID_VIDEO");
  });

  test("GPS location and recording time are removed from an MP4", async () => {
    const gps = "+53.5511+009.9937/";
    const r = await postVideo(mp4({ gps }), "video/mp4", "IMG_0001.mp4");
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.mediaType, "video");
    const bytes = await stored(r.body.mediaUrl);
    assert.ok(!bytes.includes(Buffer.from(gps)), "GPS string still in the stored file");
    assert.ok(!bytes.includes(Buffer.from("deadbeef", "hex")), "recording time still in the stored file");
    assert.equal(bytes.length, mp4({ gps }).length, "boxes are neutralised in place, the size stays");
  });

  test("tags and title are removed from a WebM", async () => {
    const r = await postVideo(webm({ tag: "+53.5511+009.9937", title: "Holiday at home" }), "video/webm", "clip.webm");
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const bytes = await stored(r.body.mediaUrl);
    assert.ok(!bytes.includes(Buffer.from("+53.5511")), "tag still in the stored file");
    assert.ok(!bytes.includes(Buffer.from("Holiday at home")), "title still in the stored file");
  });

  test("a video with a timed metadata track (GPS telemetry) is rejected", async () => {
    const r = await postVideo(mp4({ handler: "meta" }), "video/mp4", "gopro.mp4");
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, "VIDEO_METADATA_TRACK");
  });

  test("plain MP4 and WebM videos are still accepted", async () => {
    assert.equal((await postVideo(mp4(), "video/mp4", "a.mp4")).status, 201);
    assert.equal((await postVideo(webm(), "video/webm", "a.webm")).status, 201);
  });
});
