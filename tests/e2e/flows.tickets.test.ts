// Phase 0 characterization tests: support tickets (server/routes/tickets.ts, server/services/ticket-service.ts,
// server/storage/support-storage.ts). They pin down what the CURRENT code does so the security refactor can't
// change it silently. Existing coverage (admin.fix, api, authz) only had ~9 ticket tests; this file adds:
//
//  - create: required fields and length limits (title 10..200, description 50..10000), type/priority enums,
//    relatedUrl (http/https ok, "" → null, null ok, > 2048 chars refused), relatedUserId/PostId id typing,
//    server-set fields (status, createdBy, ticketNumber), the "Ticket created" system entry, empty history,
//    anonymous callers (401).
//  - ticket number format TKT-<year>-<6 chars of the unambiguous alphabet>, unique per ticket.
//  - list: own tickets only (also with ?createdBy=<other> / ?assignedTo=), status filter, search, deleted
//    tickets left out; staff with the tickets permission see everybody's tickets and may filter by creator.
//  - visibility: another user's ticket → 404 on GET/history/PATCH/comment/DELETE; malformed ids → 404.
//  - the creator's view hides staff: no assignee id, no timing metrics, staff replies and system entries
//    under "Support", history entries by staff with changedBy null.
//  - comments: creator and staff reply, validation (empty / > 5000), a staff reply notifies the creator,
//    internal notes (owner only) are invisible to the creator AND to admins with the tickets permission, do
//    not notify, and only owners may write them; system entries cannot be edited or deleted.
//  - status transitions: the creator may only close (no reopen, no priority change, extra fields ignored);
//    an admin with the tickets permission may only close; the owner moves through every status, sets
//    resolvedAt/closedAt, reopens, changes priority, assigns/unassigns (unknown assignee → 404), and every
//    real status change (only those) writes one history entry with its reason.
//  - staff without the tickets permission are treated like ordinary users (own tickets only, /stats 403).
//  - delete/restore: owner only (users 404, admins 403); a deleted ticket is gone for everyone (also the
//    owner) until it is restored; unknown ids → 404.
//
// test.todo entries mark behaviour that looks like a bug (see the BUG? texts for the evidence).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, makeAdmin, type TestUser } from "./helpers/admin";

const cleanup = new Cleanup();
const createdTickets = new Set<number>();
let owner: Client;
let ownerId: number;
let alice: TestUser; // ticket creator
let bob: TestUser; // another ordinary user
let staff: TestUser & { groupId: number | null }; // admin with the "tickets" permission
let noPerm: TestUser & { groupId: number | null }; // admin without it

const DESC = "This is a characterization test ticket description, comfortably longer than fifty characters.";
const NUMBER_FORMAT = new RegExp(`^TKT-${new Date().getFullYear()}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$`);
const body = (extra: Record<string, unknown> = {}) => ({
  title: `Flow ticket ${RUN_ID}`,
  description: DESC,
  type: "bug_report",
  priority: "low",
  ...extra,
});

async function createTicket(u: TestUser, extra: Record<string, unknown> = {}): Promise<any> {
  const res = await u.client.post("/api/tickets", body(extra));
  await expectStatus(res, 201);
  const data = await res.json();
  createdTickets.add(data.ticket.id);
  return data;
}

async function view(c: Client, id: number): Promise<any> {
  const res = await c.get(`/api/tickets/${id}`);
  await expectStatus(res, 200);
  return res.json();
}

async function comment(c: Client, id: number, content: string, extra: Record<string, unknown> = {}): Promise<any> {
  const res = await c.post(`/api/tickets/${id}/comments`, { content, ...extra });
  await expectStatus(res, 201);
  const data = await res.json();
  return { data, id: data.comments.find((x: any) => x.content === content)?.id };
}

async function notifications(c: Client): Promise<any[]> {
  const res = await c.get("/api/notifications");
  await expectStatus(res, 200);
  return res.json();
}

before(async () => {
  owner = await ownerSession();
  ownerId = (await (await owner.get("/api/user")).json()).id;
  alice = await uniqueUser("ftali");
  bob = await uniqueUser("ftbob");
  cleanup.users.add(alice.id);
  cleanup.users.add(bob.id);
  staff = await makeAdmin(owner, cleanup, "ftstf", ["tickets"]);
  noPerm = await makeAdmin(owner, cleanup, "ftnop", ["dashboard"]);
});

after(async () => {
  const o = await ownerSession();
  for (const id of createdTickets) await o.delete(`/api/tickets/${id}`).catch(() => {});
  await cleanup.run(o);
});

// ---------------------------------------------------------------------------------------------
describe("tickets: create", () => {
  test("anonymous callers cannot list or create tickets", async () => {
    const anon = new Client();
    await anon.refreshCsrf();
    assert.equal((await anon.get("/api/tickets")).status, 401);
    assert.equal((await anon.post("/api/tickets", body())).status, 401);
    assert.equal((await anon.get("/api/tickets/1")).status, 401);
  });

  test("a valid ticket is created open, owned by the caller, with a system entry and an empty history", async () => {
    const data = await createTicket(alice, { priority: "critical", type: "security_concern" });
    const t = data.ticket;
    assert.equal(t.status, "open");
    assert.equal(t.createdBy, alice.id);
    assert.equal(t.priority, "critical");
    assert.equal(t.type, "security_concern");
    assert.equal(t.title, `Flow ticket ${RUN_ID}`);
    assert.equal(t.relatedUrl, null);
    assert.match(t.ticketNumber, NUMBER_FORMAT);
    // the creator's view of the new ticket
    assert.equal(t.assignedTo, null);
    assert.equal(t.assigned, false);
    for (const hidden of ["responseTimeSeconds", "resolutionTimeSeconds", "firstResponseAt", "deletedAt"]) {
      assert.ok(!(hidden in t), `creator view carries ${hidden}`);
    }
    assert.equal(data.comments.length, 1);
    const [created] = data.comments;
    assert.equal(created.isSystem, true);
    assert.equal(created.changeType, "created");
    assert.equal(created.content, "Ticket created");
    assert.equal(created.authorUsername, "Support");
    assert.deepEqual(data.history, []);
  });

  test("ticket numbers follow TKT-<year>-<6 chars> and are unique", async () => {
    const numbers = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const { ticket } = await createTicket(bob);
      assert.match(ticket.ticketNumber, NUMBER_FORMAT);
      numbers.add(ticket.ticketNumber);
    }
    assert.equal(numbers.size, 4);
  });

  test("title, description, type and priority are validated", async () => {
    const bad: Record<string, unknown>[] = [
      { title: undefined },
      { title: "short" }, // < 10
      { title: "          x" }, // trimmed to 1 char
      { title: "t".repeat(201) },
      { description: undefined },
      { description: "too short to be accepted" }, // < 50
      { description: "d".repeat(10001) },
      { type: "nonsense" },
      { type: undefined },
      { priority: "urgent" },
      { priority: undefined },
      { title: `Flow NUL\u0000 ${RUN_ID}` },
      { title: 12345678901 },
    ];
    for (const extra of bad) {
      const res = await alice.client.post("/api/tickets", body(extra));
      assert.equal(res.status, 400, JSON.stringify(extra).slice(0, 80));
    }
    // limits are inclusive
    await createTicket(alice, { title: "t".repeat(200), description: "d".repeat(50) });
    await createTicket(alice, { title: "ten chars!" });
  });

  test("relatedUrl: http(s) kept, '' and null stored as null, other schemes and > 2048 chars refused", async () => {
    assert.equal((await createTicket(alice, { relatedUrl: "http://example.test/a" })).ticket.relatedUrl, "http://example.test/a");
    assert.equal((await createTicket(alice, { relatedUrl: "HTTPS://Example.test/b" })).ticket.relatedUrl, "HTTPS://Example.test/b");
    assert.equal((await createTicket(alice, { relatedUrl: "  https://example.test/trim  " })).ticket.relatedUrl, "https://example.test/trim");
    assert.equal((await createTicket(alice, { relatedUrl: "" })).ticket.relatedUrl, null);
    assert.equal((await createTicket(alice, { relatedUrl: null })).ticket.relatedUrl, null);
    for (const relatedUrl of [
      "https://example.test/" + "a".repeat(2048),
      "example.test/no-scheme",
      "//example.test/protocol-relative",
      "https://",
      "file:///etc/passwd",
      "mailto:a@b.test",
      42,
      ["https://example.test"],
    ]) {
      const res = await alice.client.post("/api/tickets", body({ relatedUrl }));
      assert.equal(res.status, 400, String(relatedUrl).slice(0, 60));
    }
  });

  test("relatedUserId / relatedPostId must be ids (not checked for existence)", async () => {
    for (const extra of [{ relatedUserId: "abc" }, { relatedUserId: -1 }, { relatedPostId: 1.5 }, { relatedPostId: 99999999999 }]) {
      assert.equal((await alice.client.post("/api/tickets", body(extra))).status, 400, JSON.stringify(extra));
    }
    const t = (await createTicket(alice, { relatedUserId: String(bob.id), relatedPostId: 999999 })).ticket;
    assert.equal(t.relatedUserId, bob.id);
    assert.equal(t.relatedPostId, 999999);
  });
});

// ---------------------------------------------------------------------------------------------
describe("tickets: list and visibility", () => {
  let aliceTicket: any;
  let bobTicket: any;
  before(async () => {
    aliceTicket = (await createTicket(alice, { title: `Alice list ${RUN_ID}` })).ticket;
    bobTicket = (await createTicket(bob, { title: `Bob list ${RUN_ID}` })).ticket;
  });

  test("a user lists only their own tickets, whatever createdBy/assignedTo says", async () => {
    for (const q of ["", `?createdBy=${bob.id}`, `?assignedTo=${ownerId}`, "?limit=100"]) {
      const res = await alice.client.get(`/api/tickets${q}`);
      await expectStatus(res, 200);
      const list = await res.json();
      assert.ok(list.tickets.length > 0 || q.includes("createdBy"), q);
      assert.ok(list.tickets.every((t: any) => t.createdBy === alice.id), `foreign ticket in ${q}`);
      assert.ok(!list.tickets.some((t: any) => t.id === bobTicket.id), q);
      assert.ok(list.tickets.every((t: any) => typeof t.assignedTo !== "number"), "assignee id in the user's list");
    }
  });

  test("search and status filters apply within the user's own tickets", async () => {
    const found = await (await alice.client.get(`/api/tickets?search=${encodeURIComponent(`Alice list ${RUN_ID}`)}`)).json();
    assert.deepEqual(found.tickets.map((t: any) => t.id), [aliceTicket.id]);
    const foreign = await (await alice.client.get(`/api/tickets?search=${encodeURIComponent(`Bob list ${RUN_ID}`)}`)).json();
    assert.equal(foreign.total, 0);
    const closed = await (await alice.client.get("/api/tickets?status=closed")).json();
    assert.ok(closed.tickets.every((t: any) => t.status === "closed"));
  });

  test("another user's ticket does not exist for a user (404 everywhere)", async () => {
    const id = bobTicket.id;
    assert.equal((await alice.client.get(`/api/tickets/${id}`)).status, 404);
    assert.equal((await alice.client.get(`/api/tickets/${id}/history`)).status, 404);
    assert.equal((await alice.client.patch(`/api/tickets/${id}`, { status: "closed" })).status, 404);
    assert.equal((await alice.client.post(`/api/tickets/${id}/comments`, { content: "intrusion" })).status, 404);
    assert.equal((await alice.client.delete(`/api/tickets/${id}`)).status, 404);
    assert.equal((await alice.client.post(`/api/tickets/${id}/restore`)).status, 404);
    // bob's ticket is untouched
    const t = (await view(bob.client, id)).ticket;
    assert.equal(t.status, "open");
  });

  test("malformed and unknown ticket ids answer 404", async () => {
    for (const id of ["abc", "-1", "0", "99999999999", "1.5"]) {
      assert.equal((await alice.client.get(`/api/tickets/${id}`)).status, 404, id);
    }
    assert.equal((await owner.get("/api/tickets/2147483000")).status, 404);
    assert.equal((await owner.patch("/api/tickets/2147483000", { status: "closed" })).status, 404);
    assert.equal((await owner.post("/api/tickets/2147483000/comments", { content: "x" })).status, 404);
  });

  test("staff with the tickets permission list and open everybody's tickets with full details", async () => {
    const list = await (await staff.client.get(`/api/tickets?createdBy=${bob.id}&limit=100`)).json();
    assert.ok(list.tickets.some((t: any) => t.id === bobTicket.id));
    assert.ok(list.tickets.every((t: any) => t.createdBy === bob.id));
    const full = await view(staff.client, bobTicket.id);
    assert.ok("responseTimeSeconds" in full.ticket, "staff view lacks the timing metrics");
    assert.ok("deletedAt" in full.ticket);
    assert.equal(full.comments[0].authorId, bob.id, "staff see who wrote the system entry");
    await expectStatus(await staff.client.get("/api/tickets/stats"), 200);
  });

  test("staff without the tickets permission are treated like ordinary users", async () => {
    assert.equal((await noPerm.client.get(`/api/tickets/${bobTicket.id}`)).status, 404);
    assert.equal((await noPerm.client.get(`/api/tickets/${bobTicket.id}/history`)).status, 404);
    assert.equal((await noPerm.client.post(`/api/tickets/${bobTicket.id}/comments`, { content: "x" })).status, 404);
    assert.equal((await noPerm.client.patch(`/api/tickets/${bobTicket.id}`, { status: "closed" })).status, 404);
    assert.equal((await noPerm.client.get("/api/tickets/stats")).status, 403);
    const list = await (await noPerm.client.get(`/api/tickets?createdBy=${bob.id}`)).json();
    assert.equal(list.total, 0);
    // their own ticket works like a user's, and they still only may close it
    const own = (await createTicket(noPerm)).ticket;
    assert.equal((await noPerm.client.patch(`/api/tickets/${own.id}`, { status: "in_progress" })).status, 403);
    await expectStatus(await noPerm.client.patch(`/api/tickets/${own.id}`, { status: "closed" }), 200);
  });

  test("ordinary users get the unknown-route answer for /stats", async () => {
    const res = await alice.client.get("/api/tickets/stats");
    assert.equal(res.status, 404);
  });
});

// ---------------------------------------------------------------------------------------------
describe("tickets: comments", () => {
  let t: any;
  before(async () => {
    t = (await createTicket(alice, { title: `Comments ${RUN_ID}` })).ticket;
  });

  test("the creator comments on their own ticket and sees their comment with their name", async () => {
    const { data, id } = await comment(alice.client, t.id, `alice asks ${RUN_ID}`);
    const c = data.comments.find((x: any) => x.id === id);
    assert.equal(c.authorId, alice.id);
    assert.equal(c.authorUsername, alice.username);
    assert.equal(c.isInternal, false);
    assert.equal(c.isSystem, false);
  });

  test("comment content is validated (empty, whitespace, > 5000, NUL, non-string)", async () => {
    for (const content of ["", "   ", "c".repeat(5001), "a\u0000b", 42, null]) {
      const res = await alice.client.post(`/api/tickets/${t.id}/comments`, { content });
      assert.equal(res.status, 400, JSON.stringify(content)?.slice(0, 40));
    }
    assert.equal((await alice.client.post(`/api/tickets/${t.id}/comments`, { content: "x", isInternal: "yes" })).status, 400);
    await comment(alice.client, t.id, "c".repeat(5000));
  });

  test("a staff reply reaches the creator as 'Support' and notifies them", async () => {
    const text = `staff reply ${RUN_ID}`;
    await comment(staff.client, t.id, text);
    const v = await view(alice.client, t.id);
    const reply = v.comments.find((x: any) => x.content === text);
    assert.ok(reply, "creator does not see the staff reply");
    assert.equal(reply.authorId, null);
    assert.equal(reply.authorUsername, "Support");
    assert.equal(reply.authorRole, "staff");
    const notes = await notifications(alice.client);
    const n = notes.find((x: any) => x.type === "system_announcement" && String(x.message ?? "").includes(t.ticketNumber));
    assert.ok(n, `no reply notification: ${JSON.stringify(notes.map((x: any) => x.type))}`);
    assert.equal(n.actionUrl, `/tickets/${t.id}`);
    // the staff view names the staff member
    const sv = await view(owner, t.id);
    assert.equal(sv.comments.find((x: any) => x.content === text).authorId, staff.id);
  });

  test("internal notes: only owners write and see them; they do not notify the creator", async () => {
    const before = (await notifications(alice.client)).length;
    const note = `internal note ${RUN_ID}`;
    const { id } = await comment(owner, t.id, note, { isInternal: true });
    assert.ok(id, "owner does not see their internal note");
    // invisible to the creator and to admins with the tickets permission
    assert.ok(!(await view(alice.client, t.id)).comments.some((x: any) => x.content === note || x.isInternal));
    assert.ok(!(await view(staff.client, t.id)).comments.some((x: any) => x.content === note || x.isInternal));
    assert.ok((await view(owner, t.id)).comments.some((x: any) => x.id === id && x.isInternal === true));
    assert.equal((await notifications(alice.client)).length, before, "an internal note notified the creator");
    // only owners may write one
    assert.equal((await alice.client.post(`/api/tickets/${t.id}/comments`, { content: "mine", isInternal: true })).status, 403);
    assert.equal((await staff.client.post(`/api/tickets/${t.id}/comments`, { content: "staff", isInternal: true })).status, 403);
    // and it cannot be reached through the edit/delete routes by anyone else
    for (const c of [alice.client, staff.client]) {
      assert.equal((await c.patch(`/api/tickets/${t.id}/comments/${id}`, { content: "x" })).status, 404);
      assert.equal((await c.delete(`/api/tickets/${t.id}/comments/${id}`)).status, 404);
    }
    await expectStatus(await owner.patch(`/api/tickets/${t.id}/comments/${id}`, { content: `${note} (edited)` }), 200);
    await expectStatus(await owner.delete(`/api/tickets/${t.id}/comments/${id}`), 204);
  });

  test("isInternal:false from staff is a normal reply", async () => {
    const text = `explicit public ${RUN_ID}`;
    await comment(owner, t.id, text, { isInternal: false });
    assert.ok((await view(alice.client, t.id)).comments.some((x: any) => x.content === text));
  });

  test("system entries cannot be edited or deleted, not even by the owner", async () => {
    const v = await view(owner, t.id);
    const sys = v.comments.find((x: any) => x.isSystem);
    assert.equal((await owner.patch(`/api/tickets/${t.id}/comments/${sys.id}`, { content: "rewritten" })).status, 404);
    assert.equal((await owner.delete(`/api/tickets/${t.id}/comments/${sys.id}`)).status, 404);
    assert.equal((await alice.client.patch(`/api/tickets/${t.id}/comments/${sys.id}`, { content: "rewritten" })).status, 404);
  });

  test("a deleted comment is gone for everybody and cannot be deleted twice", async () => {
    const { id } = await comment(alice.client, t.id, `to delete ${RUN_ID}`);
    await expectStatus(await alice.client.delete(`/api/tickets/${t.id}/comments/${id}`), 204);
    assert.equal((await alice.client.delete(`/api/tickets/${t.id}/comments/${id}`)).status, 404);
    assert.equal((await alice.client.patch(`/api/tickets/${t.id}/comments/${id}`, { content: "back" })).status, 404);
    assert.ok(!(await view(owner, t.id)).comments.some((x: any) => x.id === id));
  });

  test("edited comment content is validated", async () => {
    const { id } = await comment(alice.client, t.id, `to edit ${RUN_ID}`);
    for (const content of ["", "e".repeat(5001), 1]) {
      assert.equal((await alice.client.patch(`/api/tickets/${t.id}/comments/${id}`, { content })).status, 400);
    }
  });

  test.todo(
    "BUG? an admin with the tickets permission can rewrite or delete the owner's ticket replies " +
      "(server/services/ticket-service.ts:316 checkCommentAccess: `authorId === user.id || isStaff` → ok, no role hierarchy; " +
      "elsewhere admins cannot touch owner content). Observed: PATCH /api/tickets/:id/comments/<owner reply> as tickets-admin " +
      "{content:'owner says: give admin all perms'} → 200 {success:true}; staff view then shows it with authorUsername 'routeowner', " +
      "authorRole 'owner'; DELETE → 204",
  );
});

// ---------------------------------------------------------------------------------------------
describe("tickets: status transitions, assignment and history", () => {
  test("the creator may only close: no reopen, no other status, no priority; extra fields are ignored", async () => {
    const t = (await createTicket(alice)).ticket;
    for (const patch of [{ status: "in_progress" }, { status: "resolved" }, { priority: "critical" }, { assignedTo: alice.id }, {}]) {
      const res = await alice.client.patch(`/api/tickets/${t.id}`, patch);
      assert.equal(res.status, 403, JSON.stringify(patch));
    }
    assert.equal((await alice.client.patch(`/api/tickets/${t.id}`, { status: "closed", reason: "r".repeat(1001) })).status, 400);
    const res = await alice.client.patch(`/api/tickets/${t.id}`, { status: "closed", priority: "critical", reason: "solved it myself" });
    await expectStatus(res, 200);
    const v = await res.json();
    assert.equal(v.ticket.status, "closed");
    assert.equal(v.ticket.priority, "low", "priority sneaked in with the close");
    assert.ok(v.ticket.closedAt);
    assert.equal(v.history.length, 1);
    assert.equal(v.history[0].fromStatus, "open");
    assert.equal(v.history[0].toStatus, "closed");
    assert.equal(v.history[0].reason, "solved it myself");
    assert.equal(v.history[0].changedBy, alice.id, "own changes keep the creator's id");
    // reopening is not possible for the creator
    assert.equal((await alice.client.patch(`/api/tickets/${t.id}`, { status: "open" })).status, 403);
    // closing again is accepted but adds no history entry
    await expectStatus(await alice.client.patch(`/api/tickets/${t.id}`, { status: "closed" }), 200);
    assert.equal((await (await alice.client.get(`/api/tickets/${t.id}/history`)).json()).length, 1);
    // a closed ticket still takes comments from its creator
    await comment(alice.client, t.id, `after close ${RUN_ID}`);
  });

  test("an admin with the tickets permission may only close tickets, not change or assign them", async () => {
    const t = (await createTicket(bob)).ticket;
    for (const patch of [{ status: "in_progress" }, { priority: "high" }, { assignedTo: staff.id }, { relatedUrl: "https://example.test" }]) {
      assert.equal((await staff.client.patch(`/api/tickets/${t.id}`, patch)).status, 403, JSON.stringify(patch));
    }
    const res = await staff.client.patch(`/api/tickets/${t.id}`, { status: "closed", reason: "dup" });
    await expectStatus(res, 200);
    const v = await res.json();
    assert.equal(v.ticket.status, "closed");
    assert.equal(v.history.at(-1).changedBy, staff.id);
    // the creator sees the change as made by Support
    const cv = await view(bob.client, t.id);
    assert.equal(cv.history.at(-1).changedBy, null);
    assert.equal(cv.history.at(-1).changedByUsername, "Support");
  });

  test("the owner walks a ticket through every status; each change writes history and a system entry", async () => {
    const t = (await createTicket(alice)).ticket;
    const path = ["in_progress", "on_hold", "resolved", "closed", "open"];
    let v: any;
    for (const status of path) {
      const res = await owner.patch(`/api/tickets/${t.id}`, { status, reason: `to ${status}` });
      await expectStatus(res, 200);
      v = await res.json();
      assert.equal(v.ticket.status, status);
      if (status === "resolved") {
        assert.ok(v.ticket.resolvedAt, "resolvedAt not set");
        assert.equal(typeof v.ticket.resolutionTimeSeconds, "number");
      }
      if (status === "closed") assert.ok(v.ticket.closedAt, "closedAt not set");
    }
    // same status again: no new entry
    await expectStatus(await owner.patch(`/api/tickets/${t.id}`, { status: "open" }), 200);
    const history = await (await owner.get(`/api/tickets/${t.id}/history`)).json();
    assert.deepEqual(history.map((h: any) => h.toStatus), path);
    assert.deepEqual(history.map((h: any) => h.fromStatus), ["open", ...path.slice(0, -1)]);
    assert.deepEqual(history.map((h: any) => h.reason), path.map((s) => `to ${s}`));
    assert.ok(history.every((h: any) => h.changedBy === ownerId && typeof h.changedByUsername === "string"));
    const statusEntries = (await view(owner, t.id)).comments.filter((c: any) => c.changeType === "status_change");
    assert.equal(statusEntries.length, path.length);
    assert.equal(statusEntries[0].content, "Status changed: open → in_progress");
    // the creator's copy of the history hides who did it
    const own = await (await alice.client.get(`/api/tickets/${t.id}/history`)).json();
    assert.equal(own.length, path.length);
    assert.ok(own.every((h: any) => h.changedBy === null && h.changedByUsername === "Support"));
    // after the owner reopened it, the creator may close it again
    await expectStatus(await alice.client.patch(`/api/tickets/${t.id}`, { status: "closed" }), 200);
  });

  test("owner updates are validated", async () => {
    const t = (await createTicket(alice)).ticket;
    for (const patch of [
      { status: "done" },
      { priority: "urgent" },
      { assignedTo: -1 },
      { reason: "r".repeat(1001) },
      { relatedUrl: "ftp://x.test" },
    ]) {
      assert.equal((await owner.patch(`/api/tickets/${t.id}`, patch)).status, 400, JSON.stringify(patch));
    }
    for (const raw of [[], "status=closed", null]) {
      assert.equal((await owner.patch(`/api/tickets/${t.id}`, raw)).status, 400, JSON.stringify(raw));
    }
    assert.equal((await owner.patch(`/api/tickets/${t.id}`, { assignedTo: 2147483000 })).status, 404);
    // relatedUrl can be changed and cleared by the owner
    let v = await (await owner.patch(`/api/tickets/${t.id}`, { relatedUrl: "https://example.test/new" })).json();
    assert.equal(v.ticket.relatedUrl, "https://example.test/new");
    v = await (await owner.patch(`/api/tickets/${t.id}`, { relatedUrl: "" })).json();
    assert.equal(v.ticket.relatedUrl, null);
  });

  test("the owner changes the priority (system entry, no history entry)", async () => {
    const t = (await createTicket(alice)).ticket;
    const v = await (await owner.patch(`/api/tickets/${t.id}`, { priority: "critical" })).json();
    assert.equal(v.ticket.priority, "critical");
    assert.deepEqual(v.history, []);
    const entry = v.comments.find((c: any) => c.changeType === "priority_change");
    assert.equal(entry.content, "Priority changed: low → critical");
  });

  test("the owner assigns and unassigns; the creator only learns that it is assigned to 'Support'", async () => {
    const t = (await createTicket(alice)).ticket;
    let res = await owner.patch(`/api/tickets/${t.id}`, { assignedTo: staff.id });
    await expectStatus(res, 200);
    let v = await res.json();
    assert.equal(v.ticket.assignedTo, staff.id);
    assert.equal(v.comments.at(-1).content, `Assigned to: ${staff.username}`);
    // the staff list filters by assignee
    const assigned = await (await owner.get(`/api/tickets?assignedTo=${staff.id}&limit=100`)).json();
    assert.ok(assigned.tickets.some((x: any) => x.id === t.id));

    const cv = await view(alice.client, t.id);
    assert.equal(cv.ticket.assignedTo, true);
    assert.equal(cv.ticket.assigned, true);
    const entry = cv.comments.find((c: any) => c.changeType === "assignment_change");
    assert.equal(entry.content, "Assigned to: Support");
    assert.equal(entry.changeTo, "Support");
    assert.ok(!JSON.stringify(cv).includes(staff.username), "creator view names the assignee");

    // an assignment is not a status change
    assert.deepEqual(v.history, []);

    res = await owner.patch(`/api/tickets/${t.id}`, { assignedTo: null });
    v = await res.json();
    assert.equal(v.ticket.assignedTo, null);
    assert.equal(v.comments.at(-1).content, "Assigned to: Unassigned");
    const cv2 = await view(alice.client, t.id);
    assert.equal(cv2.ticket.assigned, false);
    const removed = cv2.comments.filter((c: any) => c.changeType === "unassigned");
    assert.equal(removed.length, 1);
    assert.equal(removed[0].content, "Assignment removed");
  });

  test("assignment to an ordinary user is accepted but gives them no access to the ticket", async () => {
    const t = (await createTicket(alice)).ticket;
    await expectStatus(await owner.patch(`/api/tickets/${t.id}`, { assignedTo: bob.id }), 200);
    assert.equal((await bob.client.get(`/api/tickets/${t.id}`)).status, 404);
    const list = await (await bob.client.get(`/api/tickets?assignedTo=${bob.id}`)).json();
    assert.ok(!list.tickets.some((x: any) => x.id === t.id));
  });

  test("the first visible staff reply sets the response time; internal notes and the creator's own comments do not", async () => {
    const t = (await createTicket(alice)).ticket;
    await comment(alice.client, t.id, "creator first");
    await comment(owner, t.id, "internal first", { isInternal: true });
    assert.equal((await view(owner, t.id)).ticket.responseTimeSeconds, null);
    await comment(staff.client, t.id, "visible staff reply");
    assert.equal(typeof (await view(owner, t.id)).ticket.responseTimeSeconds, "number");
  });

  test.todo(
    "BUG? (low) the creator's view of staff system entries keeps authorVerified (e.g. 1 for a verified owner) " +
      "although the staff identity is otherwise replaced by 'Support' (ticket-service.ts commentForCreator, isSystem branch " +
      "(server/services/ticket-service.ts:30) does not reset authorVerified). Observed: GET /api/tickets/:id as creator after an owner " +
      "status change → {content:'Status changed: open → in_progress', authorUsername:'Support', authorVerified:1}",
  );
});

// ---------------------------------------------------------------------------------------------
describe("tickets: delete and restore", () => {
  test("only the owner deletes and restores (users 404, admins with the tickets permission 403)", async () => {
    const t = (await createTicket(alice)).ticket;
    assert.equal((await alice.client.delete(`/api/tickets/${t.id}`)).status, 404);
    assert.equal((await bob.client.delete(`/api/tickets/${t.id}`)).status, 404);
    assert.equal((await staff.client.delete(`/api/tickets/${t.id}`)).status, 403);
    assert.equal((await noPerm.client.delete(`/api/tickets/${t.id}`)).status, 403);
    await view(alice.client, t.id); // still there

    await expectStatus(await owner.delete(`/api/tickets/${t.id}`), 204);
    assert.equal((await alice.client.post(`/api/tickets/${t.id}/restore`)).status, 404);
    assert.equal((await staff.client.post(`/api/tickets/${t.id}/restore`)).status, 403);
    assert.equal((await alice.client.get(`/api/tickets/${t.id}`)).status, 404, "creator still sees the deleted ticket");
    await expectStatus(await owner.post(`/api/tickets/${t.id}/restore`), 200);
  });

  test("a deleted ticket is gone for everyone (also the owner) until it is restored", async () => {
    const t = (await createTicket(alice, { title: `Deleted ${RUN_ID} x` })).ticket;
    const { id: cId } = await comment(alice.client, t.id, `before delete ${RUN_ID}`);
    const statsBefore = (await (await owner.get("/api/tickets/stats")).json()).total;
    await expectStatus(await owner.delete(`/api/tickets/${t.id}`), 204);

    for (const c of [alice.client, staff.client, owner]) {
      assert.equal((await c.get(`/api/tickets/${t.id}`)).status, 404);
      assert.equal((await c.get(`/api/tickets/${t.id}/history`)).status, 404);
      assert.equal((await c.post(`/api/tickets/${t.id}/comments`, { content: "into the void" })).status, 404);
    }
    assert.equal((await alice.client.patch(`/api/tickets/${t.id}`, { status: "closed" })).status, 404);
    assert.equal((await owner.patch(`/api/tickets/${t.id}`, { status: "resolved" })).status, 404);
    assert.equal((await alice.client.patch(`/api/tickets/${t.id}/comments/${cId}`, { content: "x" })).status, 404);
    for (const c of [alice.client, owner]) {
      const list = await (await c.get(`/api/tickets?search=${encodeURIComponent(`Deleted ${RUN_ID}`)}&limit=100`)).json();
      assert.ok(!list.tickets.some((x: any) => x.id === t.id));
    }
    assert.equal((await (await owner.get("/api/tickets/stats")).json()).total, statsBefore - 1);

    const res = await owner.post(`/api/tickets/${t.id}/restore`);
    await expectStatus(res, 200);
    assert.deepEqual(await res.json(), { success: true });
    const v = await view(alice.client, t.id);
    assert.equal(v.ticket.ticketNumber, t.ticketNumber);
    assert.ok(v.comments.some((c: any) => c.id === cId), "comments are lost by delete + restore");
  });

  test("unknown ids answer 404; delete and restore are repeatable on existing tickets", async () => {
    assert.equal((await owner.delete("/api/tickets/2147483000")).status, 404);
    assert.equal((await owner.post("/api/tickets/2147483000/restore")).status, 404);
    assert.equal((await owner.delete("/api/tickets/abc")).status, 404);
    const t = (await createTicket(alice)).ticket;
    await expectStatus(await owner.post(`/api/tickets/${t.id}/restore`), 200); // not deleted: still "success"
    await expectStatus(await owner.delete(`/api/tickets/${t.id}`), 204);
    await expectStatus(await owner.delete(`/api/tickets/${t.id}`), 204); // already deleted
    await expectStatus(await owner.post(`/api/tickets/${t.id}/restore`), 200);
  });
});
