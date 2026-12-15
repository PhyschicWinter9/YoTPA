// Offline checks for the bot-suite runner (no server, no mineflayer): node --test bot-test/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunner, exitCodeFor, summarize, SkipError } from "../runner.js";
import { buildVersion } from "../version-check.js";

const quiet = { log() {}, error() {} };

test("RUN-01 all passing scenarios exit 0", async () => {
  const r = createRunner({ log: quiet });
  await r.run("a", async () => {});
  assert.equal(exitCodeFor(r.results), 0);
});

test("RUN-02 a failed scenario exits nonzero (negative control)", async () => {
  const r = createRunner({ log: quiet });
  await r.run("ok", async () => {});
  await r.run("bad", async () => { throw new Error("boom"); });
  assert.deepEqual(summarize(r.results), { total: 2, passed: 1, failed: 1, skipped: 0 });
  assert.equal(exitCodeFor(r.results), 1);
});

test("RUN-03 non-Error throws still count as failures", async () => {
  const r = createRunner({ log: quiet });
  await r.run("weird", async () => { throw "string failure"; });
  assert.equal(r.results[0].status, "fail");
  assert.equal(exitCodeFor(r.results), 1);
});

test("RUN-04 skips are reported separately and do not fail or pass", async () => {
  const r = createRunner({ log: quiet });
  await r.run("needs LP", async () => { throw new SkipError("LuckPerms not installed"); });
  assert.deepEqual(summarize(r.results), { total: 1, passed: 0, failed: 0, skipped: 1 });
  assert.equal(exitCodeFor(r.results), 0);
});

test("RUN-05 stress correctness failure exits nonzero; latency-only results do not", () => {
  assert.equal(exitCodeFor([], [{ ok: true }, { ok: undefined }]), 0);
  assert.equal(exitCodeFor([], [{ ok: true }, { ok: false }]), 1);
});

test("RUN-06 crash exits nonzero even with no recorded failures", () => {
  assert.equal(exitCodeFor([], [], true), 1);
});

test("RUN-07 installed version is read from build.gradle.kts", () => {
  assert.match(buildVersion(), /^\d+\.\d+\.\d+$/);
});
