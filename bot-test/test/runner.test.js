// Offline checks for the bot-suite runner (no server, no mineflayer): node --test bot-test/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunner, exitCodeFor, summarize, SkipError, cooldownWaitSeconds, expiryWaitMs, createCooldownLedger, cooldownArgs, explicitNodeState, safePlaceCommand, placementProblem } from "../runner.js";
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

test("RUN-10 cooldown ledger: waits only after a real send or /back success, per bot and kind", () => {
  let t = 0;
  const ledger = createCooldownLedger({ request: 30, back: 10 }, () => t);
  assert.equal(ledger.waitMs("A", "request"), 0);
  ledger.observe("A", "[YoTPA] Teleport request sent to B");
  ledger.observe("A", "[YoTPA] You need to wait 29 seconds before sending another request."); // refusal starts nothing
  t = 1000;
  assert.equal(ledger.waitMs("A", "request"), 30000); // 30 s + 1 s margin - 1 s elapsed
  assert.equal(ledger.waitMs("A", "back"), 0);
  assert.equal(ledger.waitMs("B", "request"), 0);
  ledger.observe("A", "[YoTPA] Teleporting back to your previous location.");
  t = 12000;
  assert.equal(ledger.waitMs("A", "back"), 0);
  assert.equal(ledger.waitMs("A", "request"), 19000);
});

test("RUN-11 cooldown flags default to the fast test config; bad values ignored", () => {
  assert.deepEqual(cooldownArgs([]), { request: 5, back: 10 });
  assert.deepEqual(cooldownArgs(["--request-cooldown=30", "--back-cooldown=30"]), { request: 30, back: 30 });
  assert.deepEqual(cooldownArgs(["--request-cooldown=-1", "--back-cooldown=x"]), { request: 5, back: 10 });
  assert.deepEqual(cooldownArgs(["--back-cooldown=0"]), { request: 5, back: 0 });
});

test("RUN-12 permission precondition: unset is only safe when the node has no explicit assignment", () => {
  const none = "TestBot_Epsilon does not have any permissions set.";
  assert.equal(explicitNodeState([none], "yotpa.back"), "absent");
  assert.equal(explicitNodeState(["TestBot_Epsilon's Permissions:", "> yotpa.back (false)"], "yotpa.back"), "present");
  // a different node that merely starts with the same text is not this node
  assert.equal(explicitNodeState(["TestBot_Epsilon's Permissions:", "> yotpa.back-extra (true)"], "yotpa.back"), "absent");
  // a reply without the listing header or the "none set" line proves nothing (listing may still be on its way)
  assert.equal(explicitNodeState(["[LP] Loading TestBot_Epsilon..."], "yotpa.back"), "unknown");
  assert.equal(explicitNodeState(["> yotpa.bypass.back-cooldown (true)"], "yotpa.bypass.back-cooldown"), "present");
  // no reply at all: cannot confirm, so the scenario must not touch the node
  assert.equal(explicitNodeState([], "yotpa.back"), "unknown");
});

test("RUN-13 admin placement uses a safe surface spot near the configured x/z, below the Nether roof", () => {
  assert.equal(safePlaceCommand("TestBot_Alpha", { dim: "minecraft:overworld", x: 1000, y: 64, z: 1000 }),
    "/execute in minecraft:overworld run spreadplayers 1000 1000 0 16 false TestBot_Alpha");
  assert.equal(safePlaceCommand("TestBot_Alpha", { dim: "minecraft:the_nether", x: 0, y: 64, z: 0 }),
    "/execute in minecraft:the_nether run spreadplayers 0 0 0 16 under 110 false TestBot_Alpha");
});

test("RUN-14 placement check: right dimension, near the target, alive, standing still", () => {
  const target = { dim: "minecraft:the_nether", x: 0, y: 64, z: 0 };
  const ok = { dimension: "the_nether", position: { x: 5, y: 70, z: -9 }, healthBefore: 20, health: 20, yLater: 70 };
  assert.equal(placementProblem(target, ok), null);
  assert.match(placementProblem(target, { ...ok, dimension: "minecraft:overworld" }), /dimension/);
  assert.match(placementProblem(target, { ...ok, position: { x: 400, y: 70, z: 0 } }), /blocks from/);
  assert.match(placementProblem(target, { ...ok, health: 0 }), /dead|health/);
  assert.match(placementProblem(target, { ...ok, health: 12 }), /health/);  // took damage: lava, suffocation
  assert.equal(placementProblem(target, { ...ok, healthBefore: 15, health: 15 }), null); // already hurt, lost nothing
  assert.match(placementProblem(target, { ...ok, yLater: 61 }), /falling|moving/);
  assert.equal(placementProblem({ ...target, dim: "minecraft:overworld" }, { ...ok, dimension: "minecraft:overworld" }), null);
});
