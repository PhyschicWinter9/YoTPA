/**
 * YoTPA — Full Plugin Test Suite (live server, mineflayer)
 *
 * Covers:
 *   1. Version check (this build vs GitHub latest release — informational)
 *   2. All command scenarios (/tpa, /tpahere, /tpaccept, /tpadeny,
 *      /tpastats, /tpainfo, /tpareload, /back)
 *   3. Edge cases (self, invalid player, no pending, movement cancel)
 *   4. Admin-controlled: large distance + cross-world
 *   5. Regression scenarios (destination offline mid-countdown, requester quit
 *      cleanup, accept-while-moving race, /tpainfo heap sanity, installed version)
 *   6. Stress & performance (latency is reported; only correctness gates can fail)
 *   7. Summary report — exits nonzero on any failure (see runner.js)
 *
 * Every scenario hard-asserts on the plugin's default chat messages and, where it
 * applies, on resulting state (position / dimension). A customised messages.yml on
 * the test server will cause false failures. Teleport scenarios separate the bots
 * first so a "pass" can never come from bots that were already co-located.
 *
 * Usage:
 *   bun run index.js            → full suite
 *   bun run index.js --stress   → stress tests only
 *   add --request-timeout=<s>  → server's request-timeout, sets the expiry-flood wait (default 20 s)
 *   add --request-cooldown=<s> --back-cooldown=<s> → server values; bots wait them out (default 5 / 10)
 *   add --platform=paper|folia  → only if the server brand does not say (Folia has no /spreadplayers)
 *   bun run index.js --quick    → functional tests only (skip stress)
 *   bun run index.js --only="no permission"  → only scenarios whose name contains it (comma-separate several; no stress)
 *
 * Preconditions: admin bot is OP; recommended test config in config.js;
 * LuckPerms for the two permission scenarios (they SKIP without it).
 */

import { BOT_NAMES, ADMIN, DELAY } from "./config.js";
import { createBot, createBots, sleep } from "./bot-factory.js";
import { setBotResolver, harnessPlatform } from "./admin.js";
import {
  tpToSpawn, tpFarAway, tpToNether, tpToEnd,
  tpToPlayer, resetAllToSpawn, announce,
} from "./admin.js";
import { checkPluginVersion, buildVersion } from "./version-check.js";
import { createRunner, exitCodeFor, printSummary, SkipError, expiryWaitMs, createCooldownLedger, cooldownArgs, explicitNodeState,
  selectScenarios, effectiveNodeValue, opFromSeedReply, backReplyVerdict, regionVerdict } from "./runner.js";
import {
  stressRapidTpa,
  stressConcurrentRequests,
  stressCooldownEnforcement,
  stressExpiryFlood,
  stressThroughput,
  printStressSummary,
} from "./stress.js";

// ── CLI flags ────────────────────────────────────────────────────
const ARGS = new Set(process.argv.slice(2));
const STRESS_ONLY = ARGS.has("--stress");
const ONLY        = process.argv.some((a) => a.startsWith("--only="));
const QUICK       = ARGS.has("--quick") || ONLY;  // skip stress (always with --only)
// --request-cooldown=<s> / --back-cooldown=<s>: the server's values (default: fast test config 5 / 10)
// --only=<name part>,…: just those scenarios; an unknown name fails the run (exit 1) before any scenario starts
const SELECTED = (list) => selectScenarios(list, process.argv.slice(2));
const ledger = createCooldownLedger(cooldownArgs(process.argv.slice(2)));

const liveBots = new Map();
setBotResolver((name) => liveBots.get(name));

/** Record this bot's plugin cooldowns from its replies; register it for placement checks; log deaths. */
function track(bot) {
  liveBots.set(bot.username, bot);
  bot.on("message", (msg) => ledger.observe(bot.username, msg.toString()));
  // intentional in B8/B9/B10 (/kill, PvP); anywhere else a death points at the environment
  bot.on("death", () => console.log(`  ☠  ${bot.username} died`));
  return bot;
}

/** Wait out the bot's running request or /back cooldown before a step that needs a fresh allowance. */
async function pace(bot, kind) {
  const ms = ledger.waitMs(bot.username, kind);
  if (ms > 0) {
    console.log(`    (${bot.username} ${kind} cooldown — waiting ${Math.ceil(ms / 1000)}s)`);
    await sleep(ms);
  }
}

const { results, run } = createRunner({ pause: () => sleep(2000) });

// ── Helpers ──────────────────────────────────────────────────────

/** Resolve with the first line containing substr (case-insensitive); reject on timeout. */
function waitForMessage(bot, substr, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const seen = []; // what the bot did get, so a timeout says why
    const timer = setTimeout(() => {
      bot.removeListener("message", handler);
      const got = seen.length ? `; got: ${seen.slice(-3).map((t) => JSON.stringify(t)).join(" | ")}` : "; got nothing";
      reject(new Error(`Timeout waiting for "${substr}" on ${bot.username}${got}`));
    }, timeoutMs);
    function handler(msg) {
      seen.push(msg.toString());
      if (msg.toString().toLowerCase().includes(substr.toLowerCase())) {
        clearTimeout(timer);
        bot.removeListener("message", handler);
        resolve(msg.toString());
      }
    }
    bot.on("message", handler);
  });
}

/** Listen first, then trigger — no window where the reply can arrive unobserved. */
async function expectMessage(bot, substr, trigger, timeoutMs = 6000) {
  const p = waitForMessage(bot, substr, timeoutMs);
  trigger();
  return p;
}

const pos  = (bot) => ({ ...bot.entity.position });
const dist = (a, b) => Math.sqrt((a.x-b.x)**2 + (a.y-b.y)**2 + (a.z-b.z)**2);
const dim  = (bot) => bot.game?.dimension ?? "unknown";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** Collect every chat line a bot receives while fn() runs (plus settleMs after). */
async function collectMessages(bot, fn, settleMs = 2500) {
  const lines = [];
  const handler = (msg) => lines.push(msg.toString());
  bot.on("message", handler);
  try {
    await fn();
    await sleep(settleMs);
  } finally {
    bot.removeListener("message", handler);
  }
  return lines;
}

/** Put `mover` 1000 blocks from `anchor` and prove they are apart before a teleport test. */
async function separate(admin, mover, anchor) {
  await tpToSpawn(admin, anchor.username);
  await tpFarAway(admin, mover.username);
  await sleep(1500);
  const d = dist(pos(mover), pos(anchor));
  assert(d > 50, `precondition: bots should be apart before teleport, only ${d.toFixed(1)} blocks`);
  // Folia: distance is not region ownership. Record the server's own region report; never assert on distance alone.
  if (harnessPlatform(admin) === "folia") {
    const lines = await collectMessages(admin, async () => admin.chat("/tps"), 2500);
    console.log(`    REGION EVIDENCE (${mover.username} vs ${anchor.username}, ${d.toFixed(0)} blocks apart), /tps:`);
    for (const l of lines.length ? lines : ["(no reply)"]) console.log(`      ${l}`);
    console.log(`    REGION VERDICT: ${regionVerdict(lines, pos(mover), pos(anchor))} (separate = the server named a different region near each bot)`);
  }
}

/** Full accept flow; asserts the success message and that the teleporter landed next to the destination. */
async function acceptAndVerify(requester, target, teleporter, destination, here = false) {
  await pace(requester, "request");
  await expectMessage(target, here ? "requested you to teleport" : "requested to teleport",
    () => requester.chat(`/${here ? "tpahere" : "tpa"} ${target.username}`));
  const success = waitForMessage(teleporter, "teleported to", 15000);
  target.chat("/tpaccept");
  await success;
  await sleep(1500);
  const d = dist(pos(teleporter), pos(destination));
  assert(dim(teleporter) === dim(destination),
    `teleporter in ${dim(teleporter)} but destination in ${dim(destination)}`);
  assert(d < 5, `success message received but teleporter is ${d.toFixed(2)} blocks from destination`);
}

/** Skip permission scenarios when LuckPerms is not installed on the test server. */
async function requireLuckPerms(admin) {
  const lines = await collectMessages(admin, async () => admin.chat("/lp info"), 2000);
  const text = lines.join(" ").toLowerCase();
  if (!text || text.includes("unknown or incomplete command") || text.includes("unknown command")) {
    throw new SkipError("LuckPerms (/lp) not available on the test server");
  }
}

/** Read whether `name` has an explicit assignment of `node` ("present" / "absent" / "unknown"). */
async function nodeState(admin, name, node) {
  const lines = await collectMessages(admin, async () => admin.chat(`/lp user ${name} permission info`), 2000);
  // a reply about this user must have arrived, or "absent" would be a guess
  return lines.some((l) => l.toLowerCase().includes(name.toLowerCase())) ? explicitNodeState(lines, node) : "unknown";
}

/** Remove the temporary node and prove it is gone (the account is back to its original state). */
async function restoreNode(admin, name, node) {
  admin.chat(`/lp user ${name} permission unset ${node}`);
  await sleep(1000);
  const state = await nodeState(admin, name, node);
  if (state !== "absent") throw new Error(`cleanup: ${node} on ${name} is "${state}" after unset — restore it by hand`);
}

/** Refuse to touch a node the account already has explicitly: the cleanup `unset` would destroy it. */
async function requireNoExplicitNode(admin, name, node) {
  const state = await nodeState(admin, name, node);
  if (state !== "absent") {
    throw new SkipError(`${name}: ${state === "present" ? "already has an explicit" : "could not confirm no"} ${node} assignment — not overwriting it`);
  }
}

/** Reconnect a bot: YoTPA clears /back history and pending requests on quit. */
async function reconnect(bots, i) {
  bots[i].quit();
  await sleep(5000); // Paper connection throttle
  bots[i] = track(await createBot(BOT_NAMES[i]));
  await sleep(DELAY.afterSpawn);
}

// ── Functional scenarios ─────────────────────────────────────────

// 1. /tpa → accept → sender lands at target
async function scenarioTpaAccept(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  await separate(admin, sender, target);
  await acceptAndVerify(sender, target, sender, target);
  await resetAllToSpawn(admin, [sender, target]);
}

// 2. /tpa → deny → both told, nobody moves
async function scenarioTpaDeny(bots) {
  const [sender, target] = [bots[0], bots[2]];
  const before = pos(sender);
  await pace(sender, "request");
  await expectMessage(target, "requested to teleport", () => sender.chat(`/tpa ${target.username}`));
  const told = waitForMessage(sender, "denied your teleport request");
  await expectMessage(target, "you denied", () => target.chat("/tpadeny"));
  await told;
  await sleep(DELAY.requestWait);
  assert(dist(before, pos(sender)) < 1, "sender moved after a denied request");
}

// 3. /tpa → timeout (request-timeout: 15 recommended); afterwards accept finds nothing
async function scenarioTpaTimeout(bots) {
  const [sender, target] = [bots[0], bots[3]];
  await pace(sender, "request");
  const receiverExpired = waitForMessage(target, "has expired", 70000);
  await expectMessage(sender, "has expired", () => sender.chat(`/tpa ${target.username}`), 70000);
  await receiverExpired;
  await expectMessage(target, "no pending", () => target.chat("/tpaccept"));
}

// 4. /tpa to yourself
async function scenarioTpaSelf(bots) {
  await expectMessage(bots[0], "cannot teleport to yourself", () => bots[0].chat(`/tpa ${bots[0].username}`));
}

// 5. /tpa to non-existent player
async function scenarioTpaInvalidPlayer(bots) {
  await expectMessage(bots[0], "not found", () => bots[0].chat("/tpa NonExistentPlayer_XYZ"));
}

// 6. Cooldown — second request inside request-cooldown is rejected with a nonzero wait
async function scenarioCooldown(bots) {
  const [sender, target] = [bots[0], bots[1]];
  await pace(sender, "request");
  await expectMessage(target, "requested to teleport", () => sender.chat(`/tpa ${target.username}`));
  await expectMessage(target, "you denied", () => target.chat("/tpadeny"));
  const line = await expectMessage(sender, "before sending another request", () => sender.chat(`/tpa ${target.username}`));
  const secs = parseInt(line.match(/wait\s+(\d+)/i)?.[1] ?? "0", 10);
  assert(secs >= 1, `cooldown message should show at least 1 second, got "${line}"`);
}

// 7. /tpahere → accept → guest lands at host
async function scenarioTpahereAccept(bots, admin) {
  const [host, guest] = [bots[2], bots[3]];
  await separate(admin, guest, host);
  await acceptAndVerify(host, guest, guest, host, true);
  await resetAllToSpawn(admin, [host, guest]);
}

// 8. /tpahere → deny
async function scenarioTpahereDeny(bots) {
  const [host, guest] = [bots[2], bots[4]];
  const before = pos(guest);
  await pace(host, "request");
  await expectMessage(guest, "requested you to teleport", () => host.chat(`/tpahere ${guest.username}`));
  const told = waitForMessage(host, "denied your teleport request");
  guest.chat("/tpadeny");
  await told;
  await sleep(DELAY.requestWait);
  assert(dist(before, pos(guest)) < 1, "guest moved after a denied /tpahere");
}

// 9. /tpahere → timeout
async function scenarioTpahereTimeout(bots) {
  const [host, guest] = [bots[3], bots[4]];
  await pace(host, "request");
  const receiverExpired = waitForMessage(guest, "has expired", 70000);
  await expectMessage(host, "has expired", () => host.chat(`/tpahere ${guest.username}`), 70000);
  await receiverExpired;
}

// 10. /tpahere to yourself
async function scenarioTpahereSelf(bots) {
  await expectMessage(bots[0], "cannot teleport to yourself", () => bots[0].chat(`/tpahere ${bots[0].username}`));
}

// 11. /tpahere to non-existent player
async function scenarioTpahereInvalidPlayer(bots) {
  await expectMessage(bots[0], "not found", () => bots[0].chat("/tpahere NonExistentPlayer_XYZ"));
}

// 12. Movement cancels countdown — and no teleport happens afterwards
async function scenarioMovementCancel(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  await separate(admin, sender, target);
  await pace(sender, "request");
  await expectMessage(target, "requested to teleport", () => sender.chat(`/tpa ${target.username}`));
  const cancelled = waitForMessage(sender, "cancelled due to movement", 12000);
  target.chat("/tpaccept");
  await sleep(1000); // let countdown start
  sender.setControlState("forward", true);
  await sleep(800);
  sender.setControlState("forward", false);
  await cancelled;
  await sleep(6000); // would-be teleport window
  const d = dist(pos(sender), pos(target));
  assert(d > 50, `countdown was cancelled but sender still ended ${d.toFixed(2)} blocks from target`);
  await resetAllToSpawn(admin, [sender, target]);
}

// 13. /tpaccept with no pending request
async function scenarioAcceptNoPending(bots) {
  await expectMessage(bots[4], "no pending", () => bots[4].chat("/tpaccept"));
}

// 14. /tpadeny with no pending request
async function scenarioDenyNoPending(bots) {
  await expectMessage(bots[4], "no pending", () => bots[4].chat("/tpadeny"));
}

// 15. /tpastats (admin = OP)
async function scenarioStats(bots, admin) {
  const lines = await collectMessages(admin, async () => admin.chat("/tpastats"), 2500);
  const text = lines.join("\n").toLowerCase();
  assert(text.includes("yotpa statistics"), "no statistics header in /tpastats output");
  assert(/sent:\s*\d+/.test(text), "no 'Sent: <n>' line in /tpastats output");
}

// 16. /tpainfo reports this build's version (installed == built)
async function scenarioInfo(bots, admin) {
  const lines = await collectMessages(admin, async () => admin.chat("/tpainfo"), 2500);
  const text = lines.join("\n");
  assert(/yotpa system info/i.test(text), "no system-info header in /tpainfo output");
  const installed = text.match(/version:\s*([\w.\-+]+)/i)?.[1];
  assert(installed === buildVersion(), `server runs YoTPA ${installed}, this checkout builds ${buildVersion()}`);
}

// 17. /tpareload  (admin = OP)
async function scenarioReload(bots, admin) {
  await expectMessage(admin, "reloaded successfully", () => admin.chat("/tpareload"));
}

// ── Admin-controlled scenarios ────────────────────────────────

// 19. Large distance TPA — sender is 1000 blocks away from target
async function scenarioLargeDistance(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  announce(admin, "Large distance TPA");
  await separate(admin, sender, target);
  await acceptAndVerify(sender, target, sender, target);
  await resetAllToSpawn(admin, [sender, target]);
}

async function crossWorld(admin, label, requester, target, teleporter, destination, placeTeleporter, placeDestination, here = false) {
  announce(admin, label);
  await placeDestination(admin, destination.username);
  await placeTeleporter(admin, teleporter.username);
  await sleep(2000);
  assert(dim(teleporter) !== dim(destination),
    `precondition: expected different dimensions, both in ${dim(teleporter)}`);
  await acceptAndVerify(requester, target, teleporter, destination, here);
  await resetAllToSpawn(admin, [requester, target]);
}

// 20–23. Cross-world TPA / TPAHERE
const scenarioCrossWorldNetherToOverworld = (bots, admin) =>
  crossWorld(admin, "Cross-world TPA: Nether → Overworld", bots[0], bots[1], bots[0], bots[1], tpToNether, tpToSpawn);
const scenarioCrossWorldOverworldToNether = (bots, admin) =>
  crossWorld(admin, "Cross-world TPA: Overworld → Nether", bots[2], bots[3], bots[2], bots[3], tpToSpawn, tpToNether);
const scenarioCrossWorldToEnd = (bots, admin) =>
  crossWorld(admin, "Cross-world TPA: Overworld → End", bots[2], bots[4], bots[2], bots[4], tpToSpawn, tpToEnd);
const scenarioCrossWorldTpahereFromNether = (bots, admin) =>
  crossWorld(admin, "Cross-world TPAHERE: host in Nether", bots[0], bots[1], bots[1], bots[0], tpToSpawn, tpToNether, true);

// 24. Large distance + movement cancel — sender far away moves during countdown
async function scenarioLargeDistanceMovementCancel(bots, admin) {
  announce(admin, "Large distance + movement cancel");
  await scenarioMovementCancel([bots[3], bots[4]], admin);
}

// 25. Admin /tpareload, then re-test TPA to verify reload didn't break anything
async function scenarioReloadThenTpa(bots, admin) {
  announce(admin, "/tpareload then TPA verify");
  await expectMessage(admin, "reloaded successfully", () => admin.chat("/tpareload"));
  const [sender, target] = [bots[0], bots[1]];
  await separate(admin, sender, target);
  await acceptAndVerify(sender, target, sender, target);
  await resetAllToSpawn(admin, [sender, target]);
}

// ── /back scenarios ──────────────────────────────────────────────

/** TPA then /back; asserts the return to origin (position and dimension). */
async function tpaThenBack(admin, requester, target, teleporter, destination, here = false) {
  const origin = pos(teleporter);
  const originDim = dim(teleporter);
  await acceptAndVerify(requester, target, teleporter, destination, here);
  await pace(teleporter, "back");
  await expectMessage(teleporter, "teleporting back", () => teleporter.chat("/back"), 8000);
  await sleep(2000);
  assert(dim(teleporter) === originDim, `/back left player in ${dim(teleporter)}, expected ${originDim}`);
  const off = dist(pos(teleporter), origin);
  assert(off < 3, `/back did not return to origin (off by ${off.toFixed(2)} blocks)`);
}

// B1. /back after TPA accept
async function scenarioBackAfterTpa(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  await separate(admin, sender, target);
  await tpaThenBack(admin, sender, target, sender, target);
  await resetAllToSpawn(admin, [sender, target]);
}

// B2. /back after TPAHERE accept — the guest returns
async function scenarioBackAfterTpahere(bots, admin) {
  const [host, guest] = [bots[2], bots[3]];
  await separate(admin, guest, host);
  await tpaThenBack(admin, host, guest, guest, host, true);
  await resetAllToSpawn(admin, [host, guest]);
}

// B3. /back is single-use — second /back must not teleport
async function scenarioBackSingleUse(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  await separate(admin, sender, target);
  await tpaThenBack(admin, sender, target, sender, target);
  // Wait out the back cooldown first: /back checks the cooldown before the saved location, so a
  // "wait" reply would pass even if the location had never been consumed
  await pace(sender, "back");
  const before = pos(sender);
  const lines = await collectMessages(sender, async () => sender.chat("/back"), 3000);
  const text = lines.join(" ").toLowerCase();
  assert(text.includes("previous location"), `second /back should find no location, got "${text}"`);
  assert(dist(before, pos(sender)) < 1, "second /back teleported the player — location was NOT consumed");
  await resetAllToSpawn(admin, [sender, target]);
}

// B4. /back with no prior location — reconnect first: history is session-local
async function scenarioBackNoLocation(bots) {
  await reconnect(bots, 4);
  await expectMessage(bots[4], "previous location", () => bots[4].chat("/back"));
}

// B5. /back without yotpa.back is refused by authorization alone and costs nothing (LuckPerms).
// Proof is behavioural: not OP, a real destination, no cooldown, effective node false; the refused /back
// neither moves the player nor consumes the destination, which still works once the node is restored.
async function scenarioBackNoPermission(bots, admin) {
  await requireLuckPerms(admin);
  const bot = bots[4];
  await requireNoExplicitNode(admin, bot.username, "yotpa.back");
  const seed = await collectMessages(bot, async () => bot.chat("/seed"), 2000);
  assert(opFromSeedReply(seed) === false, `precondition: ${bot.username} must be a non-OP (its /seed reply: ${JSON.stringify(seed)})`);
  announce(admin, "/back without permission");
  await tpFarAway(admin, bot.username);
  await sleep(2000);
  const deathSpot = pos(bot), deathDim = dim(bot);
  const died = waitForDeath(bot);
  admin.chat(`/kill ${bot.username}`);
  await died;
  await sleep(3000); // respawn + death-saved notice
  await pace(bot, "back"); // no running /back cooldown can be the reason for a refusal
  const before = pos(bot), beforeDim = dim(bot);
  assert(beforeDim !== deathDim || dist(before, deathSpot) > 100, "precondition: respawn point must be away from the saved /back destination");
  admin.chat(`/lp user ${bot.username} permission set yotpa.back false`);
  try {
    await sleep(1000);
    const check = await collectMessages(admin, async () => admin.chat(`/lp user ${bot.username} permission check yotpa.back`), 2000);
    const effective = effectiveNodeValue(check);
    assert(effective === "false", `precondition: effective yotpa.back is "${effective}", expected false (LuckPerms said: ${JSON.stringify(check.slice(-4))})`);
    const reply = await collectMessages(bot, async () => bot.chat("/back"), 3000);
    const v = backReplyVerdict(reply);
    console.log(`    unauthorized /back → ${v.verdict}${v.by ? ` by ${v.by}` : ""}: ${JSON.stringify(reply)}`);
    assert(v.verdict === "denied", `unauthorized /back was not refused (${v.verdict}): ${JSON.stringify(reply)}`);
    assert(dim(bot) === beforeDim && dist(pos(bot), before) < 1, "unauthorized /back moved the player");
  } finally {
    await restoreNode(admin, bot.username, "yotpa.back");
  }
  // the refused attempt consumed nothing: with the node restored, the same destination still works
  await backToDeathSpot(bot, deathSpot, deathDim);
  await tpToSpawn(admin, bot.username);
}

// B6. /back after cross-world TPA — returns to the original world
async function scenarioBackCrossWorld(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  announce(admin, "/back cross-world test");
  await tpToSpawn(admin, sender.username);
  await tpToNether(admin, target.username);
  await sleep(2000);
  assert(dim(sender) !== dim(target), "precondition: sender and target should be in different worlds");
  await tpaThenBack(admin, sender, target, sender, target);
  await resetAllToSpawn(admin, [sender, target]);
}

/** Wait for a bot's death event (mineflayer auto-respawns). */
function waitForDeath(bot, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { bot.removeListener("death", on); reject(new Error(`precondition: ${bot.username} did not die`)); }, timeoutMs);
    function on() { clearTimeout(t); resolve(); }
    bot.once("death", on);
  });
}

async function backToDeathSpot(bot, deathSpot, deathDim) {
  await sleep(3000); // respawn + death-saved notice
  await pace(bot, "back");
  await expectMessage(bot, "teleporting back", () => bot.chat("/back"), 8000);
  await sleep(2000);
  assert(dim(bot) === deathDim, `/back after death went to ${dim(bot)}, expected ${deathDim}`);
  const off = dist(pos(bot), deathSpot);
  assert(off < 5, `/back did not return to death spot (off by ${off.toFixed(2)} blocks)`);
}

// B8. /back after death (admin /kill)
async function scenarioBackAfterDeath(bots, admin) {
  const bot = bots[0];
  announce(admin, "/back after death test");
  await tpFarAway(admin, bot.username);
  await sleep(2000);
  const deathSpot = pos(bot);
  const deathDim = dim(bot);
  const died = waitForDeath(bot);
  admin.chat(`/kill ${bot.username}`);
  await died;
  await backToDeathSpot(bot, deathSpot, deathDim);
  await tpToSpawn(admin, bot.username);
}

// B9. /back after PvP death. Admin commands use 1.21.2+ syntax (max_health, item components).
async function scenarioBackAfterPvpDeath(bots, admin) {
  const [victim, killer] = [bots[1], bots[2]];
  announce(admin, "/back after PvP death");
  await tpFarAway(admin, victim.username);
  await tpToPlayer(admin, killer.username, victim.username);
  await sleep(2000);
  const deathSpot = pos(victim);
  const deathDim = dim(victim);
  admin.chat(`/attribute ${victim.username} minecraft:max_health base set 1`);
  await sleep(500);
  const died = waitForDeath(victim);
  try {
    killer.attack(victim.entity);
    await died;
  } finally {
    admin.chat(`/attribute ${victim.username} minecraft:max_health base set 20`);
  }
  await backToDeathSpot(victim, deathSpot, deathDim);
  await resetAllToSpawn(admin, [victim, killer]);
}

// B10. /back cooldown — immediate re-use is rejected (needs back-cooldown > 0)
async function scenarioBackCooldown(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  await separate(admin, sender, target);
  await tpaThenBack(admin, sender, target, sender, target);
  // Re-establish a location so only the cooldown (not "no location") can block the next /back.
  // A death, not a new TPA: waiting out request-cooldown could outlast back-cooldown.
  const died = waitForDeath(sender);
  admin.chat(`/kill ${sender.username}`);
  await died;
  await sleep(3000); // respawn + death-saved notice
  const before = pos(sender);
  await expectMessage(sender, "before using /back again", () => sender.chat("/back"));
  assert(dist(before, pos(sender)) < 1, "/back teleported despite active cooldown");
  await resetAllToSpawn(admin, [sender, target]);
}

// B11. yotpa.bypass.back-cooldown skips the cooldown gate (LuckPerms)
async function scenarioBackCooldownBypass(bots, admin) {
  await requireLuckPerms(admin);
  const [sender, target] = [bots[2], bots[3]];
  await requireNoExplicitNode(admin, sender.username, "yotpa.bypass.back-cooldown");
  admin.chat(`/lp user ${sender.username} permission set yotpa.bypass.back-cooldown true`);
  await sleep(1000);
  try {
    await separate(admin, sender, target);
    await tpaThenBack(admin, sender, target, sender, target);
    // Location consumed; bypass skips cooldown → must reach "no previous location", never "wait"
    const lines = await collectMessages(sender, async () => sender.chat("/back"), 3000);
    const text = lines.join(" ").toLowerCase();
    assert(text.includes("previous location"), `bypass user expected "no previous location", got "${text}"`);
  } finally {
    await restoreNode(admin, sender.username, "yotpa.bypass.back-cooldown");
  }
  await resetAllToSpawn(admin, [sender, target]);
}

// B7. /back fired by three bots at once — each must return to its own origin
async function scenarioBackConcurrent(bots, admin) {
  const target = bots[0];
  const movers = [bots[1], bots[2], bots[3]];
  const origins = [];
  for (const b of movers) {
    await separate(admin, b, target);
    origins.push(pos(b));
    await acceptAndVerify(b, target, b, target);
  }
  for (const b of movers) await pace(b, "back");
  const replies = movers.map((b) => waitForMessage(b, "teleporting back", 8000));
  movers.forEach((b) => b.chat("/back"));
  await Promise.all(replies);
  await sleep(2000);
  movers.forEach((b, i) => {
    const off = dist(pos(b), origins[i]);
    assert(off < 3, `${b.username} did not return to its own origin (off by ${off.toFixed(2)})`);
  });
  await resetAllToSpawn(admin, [target, ...movers]);
}

// ── Regression scenarios ─────────────────────────────────────────

// R1. Destination goes offline mid-countdown → cancelled, sender notified, sender NOT teleported
async function scenarioDestinationOffline(bots, admin) {
  const [sender, target] = [bots[0], bots[4]];
  await separate(admin, sender, target);
  await pace(sender, "request");
  await expectMessage(target, "requested to teleport", () => sender.chat(`/tpa ${target.username}`));
  const before = pos(sender);
  const offlineMsg = waitForMessage(sender, "went offline", 12000);
  target.chat("/tpaccept");
  await sleep(1500);        // countdown running (teleport-delay must be ≥ 3s)
  target.quit();            // destination disconnects mid-countdown
  await offlineMsg;
  await sleep(4000);        // would-be teleport window
  const moved = dist(before, pos(sender));
  assert(moved < 1, `sender moved ${moved.toFixed(2)} blocks despite destination going offline`);

  await sleep(5000);        // respect Paper's connection throttle before rejoin
  bots[4] = track(await createBot(BOT_NAMES[4]));
  await sleep(DELAY.afterSpawn);
  await resetAllToSpawn(admin, [sender]);
}

// R2. Requester quits before the target accepts → /tpaccept must not teleport anyone
async function scenarioRequesterQuit(bots) {
  const [sender, target] = [bots[4], bots[1]];
  await pace(sender, "request");
  await expectMessage(target, "requested to teleport", () => sender.chat(`/tpa ${target.username}`));
  sender.quit();
  await sleep(2500);        // quit-cleanup runs

  const before = pos(target);
  const lines = await collectMessages(target, async () => target.chat("/tpaccept"), 3000);
  const response = lines.join(" | ").toLowerCase();
  assert(response.includes("no pending") || response.includes("offline"),
    `expected no-request/offline response, got: "${response}"`);
  assert(dist(before, pos(target)) < 1, "target moved after accepting a request from a player who quit");

  await sleep(5000);
  bots[4] = track(await createBot(BOT_NAMES[4]));
  await sleep(DELAY.afterSpawn);
}

// R3. Target accepts while the sender is ALREADY moving — must end cancelled, never teleport
async function scenarioAcceptWhileMoving(bots, admin) {
  const [sender, target] = [bots[0], bots[1]];
  await separate(admin, sender, target);
  await pace(sender, "request");
  await expectMessage(target, "requested to teleport", () => sender.chat(`/tpa ${target.username}`));
  const cancelled = waitForMessage(sender, "cancelled due to movement", 12000);
  sender.setControlState("forward", true);   // moving BEFORE the accept lands
  target.chat("/tpaccept");
  await sleep(1200);
  sender.setControlState("forward", false);
  await cancelled;
  await sleep(6000); // would-be teleport window
  const d = dist(pos(sender), pos(target));
  assert(d > 50, `sender ended ${d.toFixed(2)} blocks from target despite cancellation`);
  await resetAllToSpawn(admin, [sender, target]);
}

// R4. /tpainfo heap figures are sane: 0 < headroom ≤ max (accepts old "RAM" and new "heap" wording)
async function scenarioInfoRamSanity(bots, admin) {
  const lines = await collectMessages(admin, async () => admin.chat("/tpainfo"), 2500);
  const grab = (re) => {
    for (const l of lines) {
      const m = l.match(re);
      if (m) return parseInt(m[1].replace(/[,.]/g, ""), 10);
    }
    return null;
  };
  const avail = grab(/(?:available ram|heap headroom):?\s*([\d,.]+)/i);
  const max   = grab(/max (?:ram|heap):?\s*([\d,.]+)/i);
  assert(avail !== null && max !== null, "could not parse heap lines from /tpainfo output");
  assert(avail > 0 && avail <= max, `heap headroom ${avail} MB not within (0, max ${max} MB]`);
}

// 18. Two concurrent TPA flows on disjoint pairs — every teleporter lands at its own destination
async function scenarioSimultaneous(bots, admin) {
  const pairs = [[bots[0], bots[1]], [bots[2], bots[3]]];
  for (const [s, t] of pairs) await separate(admin, s, t);
  for (const [s] of pairs) await pace(s, "request");
  const asked = pairs.map(([s, t]) => waitForMessage(t, "requested to teleport"));
  pairs.forEach(([s, t]) => s.chat(`/tpa ${t.username}`));
  await Promise.all(asked);
  const landed = pairs.map(([s, t]) => waitForMessage(s, `teleported to ${t.username}`, 15000));
  pairs.forEach(([, t]) => t.chat("/tpaccept"));
  await Promise.all(landed);
  await resetAllToSpawn(admin, bots);
}

// ── Main ─────────────────────────────────────────────────────────

async function main() {
  console.log("╔══════════════════════════════════════════════════════╗");
  console.log("║       YoTPA — Full Plugin Test Suite                 ║");
  console.log("╚══════════════════════════════════════════════════════╝");

  if (STRESS_ONLY) SELECTED([]); // --stress with --only: refuse instead of running nothing
  await checkPluginVersion();
  console.log(`Bots: ${BOT_NAMES.join(", ")}`);
  console.log(`Admin: ${ADMIN.username}\n`);

  let admin;
  let bots = [];
  const stressResults = [];
  try {
    admin = await createBot(ADMIN.username);
    await sleep(5000); // throttle gap before next login
    bots = (await createBots(BOT_NAMES)).map(track);
    await sleep(DELAY.afterSpawn);

    if (!STRESS_ONLY) {
      const scenarios = [
        ["TPA — accept (teleport verified)",        () => scenarioTpaAccept(bots, admin)],
        ["TPA — deny",                              () => scenarioTpaDeny(bots)],
        ["TPA — timeout (request-timeout: 15 recommended)", () => scenarioTpaTimeout(bots)],
        ["TPA — self (expect error)",               () => scenarioTpaSelf(bots)],
        ["TPA — non-existent player (expect error)",() => scenarioTpaInvalidPlayer(bots)],
        ["TPA — cooldown enforced",                 () => scenarioCooldown(bots)],
        ["TPAHERE — accept (teleport verified)",    () => scenarioTpahereAccept(bots, admin)],
        ["TPAHERE — deny",                          () => scenarioTpahereDeny(bots)],
        ["TPAHERE — timeout",                       () => scenarioTpahereTimeout(bots)],
        ["TPAHERE — self (expect error)",           () => scenarioTpahereSelf(bots)],
        ["TPAHERE — non-existent player (error)",   () => scenarioTpahereInvalidPlayer(bots)],
        ["Movement cancel during countdown",        () => scenarioMovementCancel(bots, admin)],
        ["Accept with no pending request",          () => scenarioAcceptNoPending(bots)],
        ["Deny with no pending request",            () => scenarioDenyNoPending(bots)],
        ["/tpastats (admin)",                       () => scenarioStats(bots, admin)],
        ["/tpainfo — installed version == this build", () => scenarioInfo(bots, admin)],
        ["/tpareload (admin)",                      () => scenarioReload(bots, admin)],
        ["Simultaneous 2-pair concurrent TPA",      () => scenarioSimultaneous(bots, admin)],
        ["Large distance TPA (1000 blocks)",        () => scenarioLargeDistance(bots, admin)],
        ["Cross-world TPA — Nether → Overworld",    () => scenarioCrossWorldNetherToOverworld(bots, admin)],
        ["Cross-world TPA — Overworld → Nether",    () => scenarioCrossWorldOverworldToNether(bots, admin)],
        ["Cross-world TPA — Overworld → End",       () => scenarioCrossWorldToEnd(bots, admin)],
        ["Cross-world TPAHERE — host in Nether",    () => scenarioCrossWorldTpahereFromNether(bots, admin)],
        ["Large distance + movement cancel",        () => scenarioLargeDistanceMovementCancel(bots, admin)],
        ["/tpareload by admin then verify TPA",     () => scenarioReloadThenTpa(bots, admin)],
        ["BACK — return to origin after TPA",       () => scenarioBackAfterTpa(bots, admin)],
        ["BACK — return to origin after TPAHERE",   () => scenarioBackAfterTpahere(bots, admin)],
        ["BACK — single-use",                       () => scenarioBackSingleUse(bots, admin)],
        ["BACK — no prior location (fresh session)",() => scenarioBackNoLocation(bots)],
        ["BACK — no permission (LuckPerms)",        () => scenarioBackNoPermission(bots, admin)],
        ["BACK — cross-world return",               () => scenarioBackCrossWorld(bots, admin)],
        ["BACK — concurrent /back on 3 bots",       () => scenarioBackConcurrent(bots, admin)],
        ["BACK — after death (admin /kill)",        () => scenarioBackAfterDeath(bots, admin)],
        ["BACK — after PvP death",                  () => scenarioBackAfterPvpDeath(bots, admin)],
        ["BACK — cooldown blocks rapid re-use",     () => scenarioBackCooldown(bots, admin)],
        ["BACK — bypass.back-cooldown (LuckPerms)", () => scenarioBackCooldownBypass(bots, admin)],
        // R1/R2 disconnect and rejoin bots[4] — keep last
        ["REGRESSION — accept while already moving", () => scenarioAcceptWhileMoving(bots, admin)],
        ["REGRESSION — /tpainfo heap figures sane",  () => scenarioInfoRamSanity(bots, admin)],
        ["REGRESSION — destination offline mid-countdown", () => scenarioDestinationOffline(bots, admin)],
        ["REGRESSION — requester quits before accept",     () => scenarioRequesterQuit(bots)],
      ];
      for (const [name, fn] of SELECTED(scenarios)) await run(name, fn);
      printSummary(results);
    }

    if (!QUICK) {
      console.log("\n╔══════════════════════════════════════════════════════╗");
      console.log("║  Stress: latency is reported; correctness gates fail ║");
      console.log("╚══════════════════════════════════════════════════════╝");
      stressResults.push(await stressRapidTpa(bots, 8));
      await sleep(3000);
      for (const b of bots) await pace(b, "request"); // rapid-fire leaves bots[0] on cooldown
      stressResults.push(await stressConcurrentRequests(bots));
      await sleep(3000);
      stressResults.push(await stressCooldownEnforcement(bots));
      await sleep(3000);
      stressResults.push(await stressExpiryFlood(bots, expiryWaitMs(process.argv.slice(2))));
      await sleep(3000);
      stressResults.push(await stressThroughput(bots, 3));
      printStressSummary(stressResults);
    }
  } finally {
    console.log("Disconnecting bots…");
    for (const bot of bots) { try { bot.quit(); } catch {} }
    try { admin?.quit(); } catch {}
  }
  return exitCodeFor(results, stressResults);
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("Suite crashed:", err);
    process.exit(exitCodeFor(results, [], true));
  });
