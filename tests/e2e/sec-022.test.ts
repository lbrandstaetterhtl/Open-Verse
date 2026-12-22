// SEC-022: an open WebSocket was only checked at the upgrade. After an account ban, an account deletion or the
// idle timeout the HTTP session ended but the socket stayed open and kept receiving notifications (with
// previews); IP and device bans were not checked at the upgrade at all.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, type TestUser } from "./helpers/admin";
import { openSocket, sleep, type Socket } from "./helpers/social";

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "";
const cleanup = new Cleanup();
let owner: Client;
const sockets: Socket[] = [];

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  for (const s of sockets) await s.close();
  await cleanup.run(await ownerSession());
});

async function user(prefix: string): Promise<TestUser> {
  const u = await uniqueUser(prefix);
  cleanup.users.add(u.id);
  return u;
}

async function socketOf(u: TestUser): Promise<Socket> {
  const r = await openSocket(u.client);
  assert.ok(r.socket, `socket refused: ${r.status}`);
  sockets.push(r.socket!);
  return r.socket!;
}

function closeCode(s: Socket, withinMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    if (s.ws.readyState === s.ws.CLOSED) return resolve(-1);
    const timer = setTimeout(() => resolve(null), withinMs);
    s.ws.once("close", (code: number) => { clearTimeout(timer); resolve(code); });
  });
}

async function ban(body: Record<string, unknown>) {
  const res = await owner.post("/api/admin/bans", { reason: "sec-022 test", ...body });
  await expectStatus(res, 200, 201);
  const created = await res.json();
  const id = created.id ?? created.ban?.id;
  if (id) cleanup.bans.add(id);
}

/** Someone follows `target`: a personal notification is pushed to target's sockets. */
async function notify(target: TestUser) {
  const f = await user("s22f");
  await expectStatus(await f.client.post(`/api/follow/${target.id}`), 200);
}

describe("SEC-022: sockets lose access together with the session", () => {
  test("account ban: the open socket gets no further notification and is closed", async () => {
    const victim = await user("s22ban");
    const s = await socketOf(victim);
    await notify(victim);
    await sleep(500);
    assert.ok(s.notifications().length >= 1, "control: notification before the ban arrived");
    const before = s.notifications().length;

    await ban({ ban_type: "account", user_id: victim.id });
    const closing = closeCode(s, 5000);
    await notify(victim);
    assert.equal(await closing, 4001, "socket of the banned account still open");
    assert.equal(s.notifications().length, before, "banned account received a notification");
    assert.equal((await openSocket(victim.client)).status, 401);
  });

  test("IP ban: refused at the upgrade, and an already open socket is closed", async () => {
    const victim = await user("s22ip");
    const s = await socketOf(victim);
    await ban({ ban_type: "ip", ip_address: victim.client.ip });
    assert.equal((await openSocket(victim.client)).status, 403, "upgrade from a banned IP accepted");
    const closing = closeCode(s, 5000);
    await notify(victim);
    assert.equal(await closing, 4001, "socket from a banned IP still open");
    assert.equal(s.notifications().length, 0, "notification reached a banned IP");
  });

  test("idle timeout: the socket of an expired session is closed", { skip: DATABASE_URL ? false : "E2E_DATABASE_URL not set" }, async () => {
    const settings = (await (await owner.get("/api/admin/settings")).json()) as Array<{ id: number; key: string; value: string }>;
    const timeout = settings.find((x) => x.key === "session_timeout_minutes")!;
    await expectStatus(await owner.patch(`/api/admin/settings/${timeout.id}`, { value: 5 }), 200);
    await owner.post("/api/admin/settings/clear-cache", {});
    const pg = (await import("pg")).default;
    const db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    try {
      const victim = await user("s22idle");
      const s = await socketOf(victim);
      const raw = decodeURIComponent(victim.client.cookies.get("connect.sid")!);
      const sid = raw.slice(2, raw.lastIndexOf("."));
      const moved = await db.query(
        `UPDATE session SET sess = jsonb_set(sess::jsonb, '{lastSeen}', to_jsonb($2::bigint))::json WHERE sid = $1`,
        [sid, Date.now() - 10 * 60_000],
      );
      assert.equal(moved.rowCount, 1);
      const closing = closeCode(s, 5000);
      await notify(victim);
      assert.equal(await closing, 4001, "socket of an idle-expired session still open");
      assert.equal(s.notifications().length, 0);
    } finally {
      await db.end();
      await expectStatus(await owner.patch(`/api/admin/settings/${timeout.id}`, { value: Number(timeout.value) || 0 }), 200);
      await owner.post("/api/admin/settings/clear-cache", {});
    }
  });

  test("deleted account: the socket is closed by the periodic re-validation", { timeout: 90_000 }, async () => {
    const victim = await uniqueUser("s22del");
    const s = await socketOf(victim);
    const closing = closeCode(s, 75_000);
    await expectStatus(await owner.delete(`/api/admin/users/${victim.id}`), 200, 204);
    assert.equal(await closing, 4001, "socket of a deleted account still open after 75 s");
  });
});
