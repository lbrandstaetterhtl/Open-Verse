// SEC-014: ticket comments are edited by their author only; ticket staff remove other people's comments only under
// the account hierarchy (owners' comments only by owners, an admin's only by staff holding all of that admin's
// permissions), and such removals are logged.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client, RUN_ID, expectStatus } from "./client";
import { Cleanup, ownerSession, uniqueUser, makeAdmin } from "./helpers/admin";

const cleanup = new Cleanup();
let owner: Client;
const DESC = "This is an end-to-end ticket description that is comfortably longer than fifty characters.";

async function addComment(c: Client, ticketId: number, content: string): Promise<number> {
  const res = await c.post(`/api/tickets/${ticketId}/comments`, { content });
  await expectStatus(res, 201);
  return (await res.json()).comments.find((x: any) => x.content === content).id;
}

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  await cleanup.run(await ownerSession());
});

describe("SEC-014 ticket comments", () => {
  test("ticket staff cannot rewrite others' replies, nor remove the owner's", async () => {
    const alice = await uniqueUser("s14al");
    cleanup.users.add(alice.id);
    const staff = await makeAdmin(owner, cleanup, "s14st", ["tickets"]);
    const created = await alice.client.post("/api/tickets", { title: `SEC-014 ${RUN_ID}`, description: DESC, type: "bug_report", priority: "low" });
    await expectStatus(created, 201);
    const ticketId = (await created.json()).ticket.id;

    const ownerReply = await addComment(owner, ticketId, `Owner says: refund approved ${RUN_ID}`);
    const aliceReply = await addComment(alice.client, ticketId, `Alice: thanks ${RUN_ID}`);

    const forgeOwner = await staff.client.patch(`/api/tickets/${ticketId}/comments/${ownerReply}`, { content: "Owner says: refund DENIED" });
    assert.equal(forgeOwner.status, 403);
    assert.equal((await staff.client.patch(`/api/tickets/${ticketId}/comments/${aliceReply}`, { content: "Alice: I withdraw my complaint" })).status, 403);
    const removeOwner = await staff.client.delete(`/api/tickets/${ticketId}/comments/${ownerReply}`);
    assert.equal(removeOwner.status, 403);
    assert.equal((await removeOwner.json()).code, "COMMENT_PROTECTED");

    const view = await (await alice.client.get(`/api/tickets/${ticketId}`)).json();
    assert.equal(view.comments.find((c: any) => c.id === ownerReply)?.content, `Owner says: refund approved ${RUN_ID}`);
    assert.equal(view.comments.find((c: any) => c.id === aliceReply)?.content, `Alice: thanks ${RUN_ID}`);

    // moderation of a user's comment stays possible, and it is on record
    await expectStatus(await staff.client.delete(`/api/tickets/${ticketId}/comments/${aliceReply}`), 204);
    let logged = false;
    for (let i = 0; i < 20 && !logged; i++) {
      const logs = await (await owner.get(`/api/admin/logs?category=support&search=${encodeURIComponent(`Ticket ${ticketId} durch Staff`)}`)).json();
      logged = logs.some((l: any) => l.action === "ticket.comment_remove");
      if (!logged) await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(logged, "staff removal is logged");
    // the owner still edits their own reply
    await expectStatus(await owner.patch(`/api/tickets/${ticketId}/comments/${ownerReply}`, { content: `Owner: edited ${RUN_ID}` }), 200);
  });
});
