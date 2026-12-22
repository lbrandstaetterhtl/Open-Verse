// SEC-019: ws 8.22.0 buffers the automatic pongs of a client that sends pings but never reads
// (GHSA-37g9-w4hg-h9qr, fixed in 8.22.3); the server had no per-user connection limit and no heartbeat, so one
// account could open any number of sockets and dead or non-reading sockets stayed forever.
import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { newUser } from "./client";
import { openSocket, WS_URL, type Socket } from "./helpers/social";

const ROOT = path.resolve(import.meta.dirname, "../..");
const opened: Socket[] = [];

after(async () => {
  for (const s of opened) await s.close();
});

function atLeast(version: string, min: [number, number, number]) {
  const [a, b, c] = version.split(".").map((n) => parseInt(n, 10));
  return a !== min[0] ? a > min[0] : b !== min[1] ? b > min[1] : c >= min[2];
}

describe("SEC-019: WebSocket server resources", () => {
  test("ws is at a version with the pong fix (>= 8.22.3) in node_modules and package-lock.json", () => {
    const installed = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/ws/package.json"), "utf-8")).version as string;
    assert.ok(atLeast(installed, [8, 22, 3]), `installed ws ${installed}`);
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf-8"));
    const locked = lock.packages["node_modules/ws"].version as string;
    assert.ok(atLeast(locked, [8, 22, 3]), `locked ws ${locked}`);
  });

  test("one account cannot open more than 10 sockets at a time", async () => {
    const u = await newUser("s19lim");
    for (let i = 0; i < 10; i++) {
      const r = await openSocket(u.client);
      assert.ok(r.socket, `socket ${i + 1} refused (${r.status})`);
      opened.push(r.socket!);
    }
    const extra = await openSocket(u.client);
    if (extra.socket) opened.push(extra.socket);
    assert.equal(extra.status, 429, "11th socket of the same account was accepted");

    // closing one frees a slot
    await opened.pop()!.close();
    await new Promise((r) => setTimeout(r, 200));
    const again = await openSocket(u.client);
    assert.ok(again.socket, `socket after closing one refused (${again.status})`);
    opened.push(again.socket!);
  });

  test("a socket that never answers pings is terminated by the heartbeat", { timeout: 120_000 }, async () => {
    const u = await newUser("s19hb");
    const cookie = [...u.client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    // autoPong: false — the client keeps the connection but never answers the server's pings
    const ws = new WebSocket(WS_URL, { headers: { cookie, "x-forwarded-for": u.client.ip }, autoPong: false });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    let pinged = false;
    ws.on("ping", () => { pinged = true; });
    try {
      const closed = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 80_000);
        ws.once("close", () => { clearTimeout(timer); resolve(true); });
      });
      assert.ok(pinged, "server never pinged");
      assert.ok(closed, "unresponsive socket still open after 80 s");
    } finally {
      ws.terminate();
    }
  });
});
