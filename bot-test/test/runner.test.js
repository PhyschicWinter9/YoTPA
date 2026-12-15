// Offline checks for the bot-suite runner (no server, no mineflayer): node --test bot-test/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunner, exitCodeFor, summarize, SkipError, cooldownWaitSeconds, expiryWaitMs } from "../runner.js";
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

test("RUN-08 cooldown refusals are recognised and their wait parsed; other messages are not", () => {
  const msg = "[YoTPA] You need to wait 27 seconds before sending another request.";
  assert.equal(cooldownWaitSeconds(msg), 27);
  assert.equal(cooldownWaitSeconds("[YoTPA] You need to wait 1 second before sending another request."), 1);
  // "[YoTPA]" contains "tpa" — must never count as a sent request or a cooldown
  assert.equal(cooldownWaitSeconds("[YoTPA] Teleport request sent to TestBot_Beta"), null);
  assert.equal(cooldownWaitSeconds("[YoTPA] You must wait 5 more seconds before using /back again."), null);
});

test("RUN-09 --request-timeout sets the expiry wait (timeout + 2 s), default 20 s, bad values ignored", () => {
  assert.equal(expiryWaitMs([]), 20000);
  assert.equal(expiryWaitMs(["--stress", "--request-timeout=60"]), 62000);
  assert.equal(expiryWaitMs(["--request-timeout=abc"]), 20000);
  assert.equal(expiryWaitMs(["--request-timeout=0"]), 20000);
});
