// SEC-037: registration tells whether an email address has an account. Registration logs the new account in
// at once, so the answer for a taken address cannot look like a success without an email-confirmation flow;
// the "taken" answer is therefore capped: after 2 per address and hour that address cannot register at all
// (also with a free email, so the block itself reveals nothing).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "./client";
import { makeUser, uniqueIp, uniqueName } from "./helpers/auth";

describe("SEC-037 email enumeration via registration", () => {
  test("an address that probed taken emails is blocked from registering", async () => {
    const a = await makeUser("s37a");
    const b = await makeUser("s37b");
    const c = new Client(uniqueIp());
    await c.refreshCsrf();
    const statuses: number[] = [];
    for (const email of [a.email, b.email]) {
      statuses.push((await c.post("/api/register", { username: uniqueName("s37p"), email, password: "E2e-Passw0rd!" })).status);
    }
    assert.deepEqual(statuses, [400, 400]);
    const name = uniqueName("s37f");
    const free = await c.post("/api/register", { username: name, email: `${name}@e2e.test`, password: "E2e-Passw0rd!" });
    assert.equal(free.status, 429, `third registration from the probing address answered ${free.status}`);
  });
});
