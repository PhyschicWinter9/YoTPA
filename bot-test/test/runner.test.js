// Offline checks for the bot-suite runner (no server, no mineflayer): node --test bot-test/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunner, exitCodeFor, summarize, SkipError, cooldownWaitSeconds, expiryWaitMs, createCooldownLedger, cooldownArgs, explicitNodeState, safePlaceCommand, placementProblem,
  detectPlatform, placementMethod, unsupportedCommands, HARNESS_COMMANDS, findStandY, probeColumns, tpCommand, placementOutcome,
  selectScenarios, confirmsFor, effectiveNodeValue, opFromSeedReply, backReplyVerdict, regionVerdict } from "../runner.js";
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
  const ok = { dimension: "the_nether", position: { x: 5, y: 70, z: -9 }, healthBefore: 20, health: 20, yLater: 70,
    below: { name: "netherrack", boundingBox: "block" } };
  assert.equal(placementProblem(target, ok), null);
  assert.match(placementProblem(target, { ...ok, dimension: "minecraft:overworld" }), /dimension/);
  assert.match(placementProblem(target, { ...ok, position: { x: 400, y: 70, z: 0 } }), /blocks from/);
  assert.match(placementProblem(target, { ...ok, health: 0 }), /dead|health/);
  assert.match(placementProblem(target, { ...ok, health: 12 }), /health/);  // took damage: lava, suffocation
  assert.equal(placementProblem(target, { ...ok, healthBefore: 15, health: 15 }), null); // already hurt, lost nothing
  assert.match(placementProblem(target, { ...ok, yLater: 61 }), /falling|moving/);
  assert.equal(placementProblem({ ...target, dim: "minecraft:overworld" }, { ...ok, dimension: "minecraft:overworld" }), null);
  // standing surface: must be a solid, non-hazard block under the feet
  assert.match(placementProblem(target, { ...ok, below: { name: "lava", boundingBox: "empty" } }), /surface/);
  assert.match(placementProblem(target, { ...ok, below: { name: "magma_block", boundingBox: "block" } }), /surface/);
  assert.match(placementProblem(target, { ...ok, below: undefined }), /surface/);
});

test("RUN-15 platform detection: brand decides, --platform overrides, unknown brand is an error", () => {
  assert.equal(detectPlatform("Paper", []), "paper");
  assert.equal(detectPlatform("Purpur", []), "paper");
  assert.equal(detectPlatform("Folia", []), "folia");
  assert.equal(detectPlatform("vanilla", ["--platform=folia"]), "folia");
  assert.throws(() => detectPlatform(undefined, []), /ENVIRONMENT: cannot tell/);
  assert.throws(() => detectPlatform("Mystery", []), /ENVIRONMENT: cannot tell/);
  assert.throws(() => detectPlatform("Paper", ["--platform=fabric"]), /ENVIRONMENT/);
});

test("RUN-16 placement strategy: Paper keeps spreadplayers, Folia uses verified /tp", () => {
  assert.equal(placementMethod("paper"), "spreadplayers");
  assert.equal(placementMethod("folia"), "probe-tp");
  // the harness command audit names exactly what Folia disables
  assert.deepEqual(unsupportedCommands("folia", HARNESS_COMMANDS), ["spreadplayers"]);
  assert.deepEqual(unsupportedCommands("paper", HARNESS_COMMANDS), []);
  assert.equal(tpCommand("TestBot_Alpha", "minecraft:the_nether", 3, 70, -4),
    "/execute in minecraft:the_nether run tp TestBot_Alpha 3.5 70 -3.5");
  // a success reply only confirms the command it names: a late reply for another player does not
  assert.equal(confirmsFor("Teleported TestBot_Alpha to 3.5, 70.0, -3.5", "TestBot_Alpha"), true);
  assert.equal(confirmsFor("Teleported TestBot_Beta to 3.5, 70.0, -3.5", "TestBot_Alpha"), false);
  assert.equal(confirmsFor("Set TestBot_Alpha's game mode to Survival Mode", "TestBot_Alpha"), true);
  assert.equal(confirmsFor("Spread 1 entity/entities around 0.5, 0.5 with an average distance of 0.00 block(s) apart", null), true);
  assert.equal(confirmsFor("TestBot_Alpha joined the game", "TestBot_Alpha"), false);
});

test("RUN-17 surface probe: first solid non-hazard floor with two passable blocks above", () => {
  const col = (map) => (y) => map[y] ?? { name: "air", boundingBox: "empty" };
  const stone = { name: "stone", boundingBox: "block" };
  const water = { name: "water", boundingBox: "empty" };
  const lava = { name: "lava", boundingBox: "empty" };
  assert.deepEqual(findStandY(col({ 70: stone }), 100, 0), { y: 71 });
  // ocean: water over sand, nothing to stand on that is not submerged
  assert.deepEqual(findStandY(col({ 60: { name: "sand", boundingBox: "block" }, 61: water, 62: water }), 100, 0), { y: null });
  // lava pool: a lava surface is never a floor, and the scan never digs under a liquid (no cave placements)
  assert.deepEqual(findStandY(col({ 40: lava, 39: stone, 30: stone }), 119, 0), { y: null });
  // the highest floor wins: the top of a block with open sky above it
  assert.deepEqual(findStandY(col({ 110: stone, 50: stone }), 119, 0), { y: 111 });
  // Nether roof: scanning starts below it, so the roof top is never chosen
  assert.deepEqual(findStandY(col({ 127: { name: "bedrock", boundingBox: "block" }, 64: stone }), 120, 0), { y: 65 });
  // chunk not loaded yet: report it, never guess
  assert.deepEqual(findStandY(() => null, 100, 0), { unloaded: true });
  // portals are never standing room (empty bounding box, but they move the player)
  assert.deepEqual(findStandY(col({ 70: stone, 71: { name: "nether_portal", boundingBox: "empty" } }), 71, 60), { y: null });
  // probe order: the target column first, every candidate within 16 blocks
  const cols = probeColumns(1000, 1000);
  assert.deepEqual(cols[0], { x: 1000, z: 1000 });
  assert.ok(cols.length > 1 && cols.every((c) => Math.hypot(c.x - 1000, c.z - 1000) <= 16));
});

test("RUN-18 placement outcome: no confirmation is never success, even near the target", () => {
  assert.equal(placementOutcome({ already: true }).outcome, "already-positioned");
  // the old false positive: the command did nothing, the bot happened to be near the origin
  assert.equal(placementOutcome({ confirmed: false, problem: null }).outcome, "timeout");
  assert.equal(placementOutcome({ refusal: "Unknown or incomplete command, see below for error" }).outcome, "unsupported");
  assert.equal(placementOutcome({ refusal: "No entity was found" }).outcome, "failed");
  assert.equal(placementOutcome({ confirmed: true, problem: "in dimension overworld, expected the_nether" }).outcome, "unsafe");
  assert.equal(placementOutcome({ confirmed: true, problem: null }).outcome, "placed");
  for (const o of [{ confirmed: false }, { refusal: "x" }, { confirmed: true, problem: "p" }]) assert.equal(placementOutcome(o).ok, false);
  assert.equal(placementOutcome({ already: true }).ok, true);
});


test("RUN-19 scenario filter: --only picks by name, unknown ids fail, no flag keeps the full suite", () => {
  const all = [["TPA — deny", 1], ["BACK — no permission (LuckPerms)", 2], ["BACK — bypass.back-cooldown (LuckPerms)", 3]];
  assert.equal(selectScenarios(all, []), all);
  assert.deepEqual(selectScenarios(all, ["--only=no permission"]).map(([n]) => n), ["BACK — no permission (LuckPerms)"]);
  assert.deepEqual(selectScenarios(all, ["--only=No Permission,bypass"]).map(([, f]) => f), [2, 3]);
  assert.throws(() => selectScenarios(all, ["--only=no permission,typo"]), /unknown scenario "typo"/);
  assert.throws(() => selectScenarios(all, ["--only="]), /names no scenario/);
  // --stress skips every functional scenario, so --only with it would be a silent empty run
  assert.throws(() => selectScenarios(all, ["--stress", "--only=deny"]), /cannot be combined/);
});

test("RUN-20 LuckPerms effective value and OP probe: only an explicit answer counts", () => {
  const check = ["[LP] Permission check for yotpa.back:", "[LP]     Result: false", "[LP]     Processor: ..."];
  assert.equal(effectiveNodeValue(check), "false");
  assert.equal(effectiveNodeValue(["[LP]     Result: true"]), "true");
  assert.equal(effectiveNodeValue(["[LP]     Result: undefined"]), "undefined");
  assert.equal(effectiveNodeValue(["[LP] Loading user..."]), "unknown");
  assert.equal(effectiveNodeValue([]), "unknown");
  assert.equal(opFromSeedReply(["Seed: [-4172144997902289642]"]), true);
  assert.equal(opFromSeedReply(["Unknown or incomplete command, see below for error", "seed<--[HERE]"]), false);
  assert.equal(opFromSeedReply([]), "unknown");
});

test("RUN-21 unauthorized /back verdict: only a refusal counts; cooldown, no-location, success or silence fail", () => {
  assert.deepEqual(backReplyVerdict(["You don't have permission to use this command."]), { verdict: "denied", by: "plugin" });
  assert.deepEqual(backReplyVerdict(["Unknown or incomplete command, see below for error", "back<--[HERE]"]), { verdict: "denied", by: "server" });
  assert.equal(backReplyVerdict(["Teleporting back to your previous location..."]).verdict, "teleported");
  assert.equal(backReplyVerdict(["Please wait 12 seconds before using /back again."]).verdict, "cooldown");
  assert.equal(backReplyVerdict(["You don't have a previous location to return to."]).verdict, "no-location");
  assert.equal(backReplyVerdict([]).verdict, "none");
  assert.equal(backReplyVerdict(["something else"]).verdict, "other");
  // a stray line that merely mentions "permission" is not YoTPA's refusal
  assert.equal(backReplyVerdict(["[LP] Permission check for yotpa.back:"]).verdict, "other");
  // Bukkit's default refusal for a plugin.yml permission gate is the server denying it
  assert.deepEqual(backReplyVerdict(["I'm sorry, but you do not have permission to perform this command. Please contact the server administrators if you believe that this is a mistake."]), { verdict: "denied", by: "server" });
});

test("RUN-22 Folia region evidence: separate only when the server names a region near each bot", () => {
  const a = { x: 0, z: 0 }, b = { x: 1000, z: 1000 };
  const two = ["Server Health Report", "- Region around block (2, 70, -8): 20.0 TPS", "- Region around block (1004, 64, 996): 20.0 TPS"];
  assert.equal(regionVerdict(two, a, b), "separate");
  assert.equal(regionVerdict(["Total regions: 1"], a, b), "same");
  assert.equal(regionVerdict(["Region: 1.5 MSPT"], a, b), "inconclusive");
  // the same region printed twice is one region, not two
  assert.equal(regionVerdict(["- Region around block (500, 64, 500)", "- Region around block (500, 64, 500)"], { x: 400, z: 400 }, { x: 600, z: 600 }), "inconclusive");
  // one region reported near both bots is not separation
  assert.equal(regionVerdict(["- Region around block (2, 70, -8): 20.0 TPS"], a, b), "inconclusive");
  // distance alone, or an unparsed reply, is never evidence
  assert.equal(regionVerdict([], a, b), "inconclusive");
  assert.equal(regionVerdict(["TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0"], a, b), "inconclusive");
  // TPS figures in parentheses are not coordinates: one real region near b plus TPS numbers near a is not separation
  assert.equal(regionVerdict(["Region TPS (20.0, 19.9, 20.0)", "- Region around block (1004, 64, 996): 20.0 TPS"], a, b), "inconclusive");
});
