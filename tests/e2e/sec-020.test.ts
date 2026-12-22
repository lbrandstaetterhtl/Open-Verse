// SEC-020: stress tests run inside the production process, so they are off unless the server is started with
// ENABLE_STRESS_TESTS=true (the e2e server is not), and the memory test is bounded and stops on cancellation.
// The second part runs the memory test module in this test process (not against the server).
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client } from "./client";
import { Cleanup, ownerSession, makeAdmin } from "./helpers/admin";
import { MemoryLeakTest } from "../../server/services/stress-tests/memory-leak-test";
import { Logger } from "../../server/utils/logger";

const cleanup = new Cleanup();
let owner: Client;

before(async () => {
  owner = await ownerSession();
});

after(async () => {
  await cleanup.run(await ownerSession());
});

describe("SEC-020 stress tests", () => {
  test("disabled by default: no test can be started, the UI learns why", async () => {
    const admin = await makeAdmin(owner, cleanup, "s20st", ["stress_test"]);
    const available = await admin.client.get("/api/security/stress-test/available");
    assert.equal(available.status, 200);
    const body = await available.json();
    assert.equal(body.enabled, false);
    assert.deepEqual(body.tests, []);

    for (const name of ["memory-leak", "cpu-intensive", "all"]) {
      const res = await admin.client.post(`/api/security/stress-test/${name}`, { intensity: "low", duration: 1 });
      assert.equal(res.status, 403, `${name} must not start`);
      assert.equal((await res.json()).code, "STRESS_TESTS_DISABLED");
    }
  });

  test("the memory test is bounded and stops promptly when cancelled", async () => {
    const lines: string[] = [];
    const logger = new Logger((m) => lines.push(m));
    const rssBefore = process.memoryUsage().rss;
    const started = Date.now();
    setTimeout(() => { logger.isCancelled = true; }, 2500);
    const run = new MemoryLeakTest().run({ intensity: "extreme", duration: 60, config: {} }, logger);
    await assert.rejects(run, /STRESS_TEST_CANCELLED/);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 4000, `cancelled run took ${elapsed} ms`);
    const grownMb = (process.memoryUsage().rss - rssBefore) / 1024 / 1024;
    assert.ok(grownMb < 300, `held ${grownMb.toFixed(0)} MB`);
  });
});
