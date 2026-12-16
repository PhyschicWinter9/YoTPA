/**
 * Scenario runner + exit-code policy, kept free of mineflayer so it can be
 * tested offline (`node --test bot-test/test`).
 */

/** Throw from a scenario when an environment precondition is missing (e.g. no LuckPerms). */
export class SkipError extends Error {}

export function createRunner({ pause = async () => {}, log = console } = {}) {
  const results = [];

  async function run(name, fn) {
    log.log(`\n${"─".repeat(60)}\n▶  ${name}\n${"─".repeat(60)}`);
    try {
      await fn();
      log.log(`✅ PASS — ${name}`);
      results.push({ name, status: "pass" });
    } catch (err) {
      const message = err?.message ?? String(err);
      if (err instanceof SkipError) {
        log.log(`⏭  SKIP — ${name}: ${message}`);
        results.push({ name, status: "skip", err: message });
      } else {
        log.error(`❌ FAIL — ${name}: ${message}`);
        results.push({ name, status: "fail", err: message });
      }
    }
    await pause();
  }

  return { results, run };
}

export function summarize(results) {
  const count = (s) => results.filter((r) => r.status === s).length;
  return { total: results.length, passed: count("pass"), failed: count("fail"), skipped: count("skip") };
}

/**
 * Nonzero when any functional scenario failed, any stress correctness gate failed,
 * or the run itself crashed. Skips are reported, never counted as passes or failures.
 */
export function exitCodeFor(results, stressResults = [], crashed = false) {
  if (crashed) return 1;
  if (summarize(results).failed > 0) return 1;
  if (stressResults.some((s) => s.ok === false)) return 1;
  return 0;
}

export function printSummary(results, log = console) {
  const { total, passed, failed, skipped } = summarize(results);
  const icon = { pass: "✅", fail: "❌", skip: "⏭ " };
  log.log(`\n${"═".repeat(60)}\n  FUNCTIONAL TEST SUMMARY\n${"═".repeat(60)}`);
  for (const r of results) log.log(`  ${icon[r.status]}  ${r.name}${r.err ? `  →  ${r.err}` : ""}`);
  log.log(`\n  ${passed}/${total} passed, ${failed} failed, ${skipped} skipped\n${"═".repeat(60)}\n`);
}

/** Default-message markers the stress harness matches (never the "[YoTPA]" prefix, which contains "tpa"). */
export const MSG = {
  SENT: "teleport request sent to",
  COOLDOWN: "before sending another request",
  ACCEPTED: "you accepted",
  NO_PENDING: "no pending",
  EXPIRED: "has expired",
  BACK_OK: "teleporting back to your previous location",
};

/** Seconds left in a request-cooldown refusal, or null if `text` is not one. */
export function cooldownWaitSeconds(text) {
  if (!text.toLowerCase().includes(MSG.COOLDOWN)) return null;
  const m = /wait\s+(\d+)\s+second/i.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * Expiry-flood wait: `--request-timeout=<seconds>` (the server's config value) + 2 s margin.
 * Defaults to 20 s, which suits the recommended fast test config (request-timeout: 15).
 */
export function expiryWaitMs(argv) {
  const arg = argv.find((a) => a.startsWith("--request-timeout="));
  const seconds = arg ? Number(arg.split("=")[1]) : NaN;
  return Number.isInteger(seconds) && seconds > 0 ? (seconds + 2) * 1000 : 20000;
}

/** Server cooldowns in seconds from `--request-cooldown=<s>` / `--back-cooldown=<s>`; defaults = fast test config. */
export function cooldownArgs(argv) {
  const read = (flag, fallback) => {
    const arg = argv.find((a) => a.startsWith(`--${flag}=`));
    const n = arg ? Number(arg.split("=")[1]) : NaN;
    return Number.isInteger(n) && n >= 0 ? n : fallback;
  };
  return { request: read("request-cooldown", 5), back: read("back-cooldown", 10) };
}

/**
 * Tracks when each bot's plugin cooldowns started, from the replies the bot receives:
 * a request cooldown starts on "Teleport request sent to", a /back cooldown on the
 * /back success reply. waitMs() = time left plus a 1 s margin.
 */
export function createCooldownLedger(cooldowns, now = Date.now) {
  const started = new Map();
  return {
    observe(name, text) {
      const t = text.toLowerCase();
      if (t.includes(MSG.SENT)) started.set(`${name}:request`, now());
      else if (t.includes(MSG.BACK_OK)) started.set(`${name}:back`, now());
    },
    waitMs(name, kind) {
      const at = started.get(`${name}:${kind}`);
      return at === undefined ? 0 : Math.max(0, at + (cooldowns[kind] + 1) * 1000 - now());
    },
  };
}

/**
 * Whether `/lp user <name> permission info` output shows an explicit assignment of `node`.
 * "unknown" when there was no reply. shortcut: reads only the first info page, fine for test accounts.
 */
export function explicitNodeState(lines, node) {
  if (lines.length === 0) return "unknown";
  const escaped = node.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[\\s>])${escaped}(?![\\w.-])`, "i");
  if (lines.some((l) => re.test(l))) return "present";
  // "absent" needs positive proof: the listing header, or LuckPerms' "no permissions set" line
  const listed = lines.some((l) => /permissions:|does not have any permissions/i.test(l));
  return listed ? "absent" : "unknown";
}

/**
 * Admin placement near `pos`: /spreadplayers picks a standable surface block (never lava, water
 * or fire) within 16 blocks, where a fixed-Y /tp can land inside terrain or fluids on a new world.
 * In the Nether, `under 110` keeps the spot below the bedrock roof.
 */
export function safePlaceCommand(playerName, pos) {
  const under = pos.dim.endsWith("the_nether") ? " under 110" : "";
  return `/execute in ${pos.dim} run spreadplayers ${pos.x} ${pos.z} 0 16${under} false ${playerName}`;
}

/**
 * Why a bot is NOT safely placed at `target` (null = fine). `state` is read after the move settles:
 * dimension, position, health (and health before the move), and y again a moment later. Any
 * health lost during placement fails it: lava, suffocation or drowning show up before death.
 */
export function placementProblem(target, state) {
  const short = (d) => String(d).replace(/^minecraft:/, "");
  if (short(state.dimension) !== short(target.dim)) return `in dimension ${short(state.dimension)}, expected ${short(target.dim)}`;
  const off = Math.hypot(state.position.x - target.x, state.position.z - target.z);
  if (off > 24) return `${off.toFixed(1)} blocks from (${target.x}, ${target.z}), expected within 24`;
  if (state.health <= 0) return "dead after placement";
  if (state.health < state.healthBefore) return `lost health ${state.healthBefore} → ${state.health} after placement (hazard: lava, suffocation, drowning?)`;
  if (Math.abs(state.yLater - state.position.y) > 0.5) return `still falling or moving (y ${state.position.y.toFixed(1)} → ${state.yLater.toFixed(1)})`;
  if (!isFloor(state.below)) return `no valid standing surface (under feet: ${state.below?.name ?? "unknown"})`;
  return null;
}

// Blocks that are never a safe floor, or never safe to stand in.
const HAZARD = /lava|magma|fire|campfire|cactus|sweet_berry|powder_snow|cobweb|pointed_dripstone|wither_rose|portal|gateway/;
const isFloor = (b) => !!b && b.boundingBox === "block" && !HAZARD.test(b.name);
const isOpen = (b) => !!b && b.boundingBox === "empty" && !HAZARD.test(b.name) && !/water|bubble_column/.test(b.name);

/** Vanilla commands the harness sends (admin.js, index.js, stress.js). */
export const HARNESS_COMMANDS = ["execute", "spreadplayers", "tp", "gamemode", "kill", "attribute", "effect", "say", "lp", "tps"];
// Folia FAQ "What commands does Folia disable?" (docs.papermc.io/folia/faq), lowercased command names.
const FOLIA_DISABLED = ["bossbar", "clone", "data", "datapack", "debug", "function", "item", "loot", "reload", "return", "ride",
  "rotate", "schedule", "scoreboard", "spectate", "spreadplayers", "tag", "team", "teammsg", "tick", "trigger", "perf", "save-all", "restart"];

export function unsupportedCommands(platform, commands) {
  return platform === "folia" ? commands.filter((c) => FOLIA_DISABLED.includes(c)) : [];
}

/** "paper" or "folia" from the server brand; --platform=paper|folia overrides. Never guesses. */
export function detectPlatform(brand, argv) {
  const flag = argv.find((a) => a.startsWith("--platform="))?.split("=")[1];
  if (flag !== undefined) {
    if (flag === "paper" || flag === "folia") return flag;
    throw new Error(`ENVIRONMENT: --platform=${flag} is not paper or folia`);
  }
  if (/folia/i.test(brand ?? "")) return "folia";
  if (/paper|purpur|pufferfish/i.test(brand ?? "")) return "paper";
  throw new Error(`ENVIRONMENT: cannot tell Paper from Folia (server brand: ${brand ?? "none"}); pass --platform=paper|folia`);
}

const CONFIRM = /^(Spread \d+ entit|Teleported |Set .*game mode)/;
/** Is this admin reply the success reply for a command about `name`? (null: the reply names nobody, e.g. spreadplayers) */
export const confirmsFor = (text, name) => CONFIRM.test(text) && (name == null || text.includes(name));

export const placementMethod = (platform) => (platform === "folia" ? "probe-tp" : "spreadplayers");

export const tpCommand = (name, dim, x, y, z) => `/execute in ${dim} run tp ${name} ${x + 0.5} ${y} ${z + 0.5}`;

/** Highest y (top → bottom) where feet and head are open and the block below is a safe floor. */
export function findStandY(blockAt, top, bottom) {
  for (let y = top; y > bottom; y--) {
    const feet = blockAt(y), head = blockAt(y + 1), floor = blockAt(y - 1);
    if (!feet || !head || !floor) return { unloaded: true };
    if (isOpen(feet) && isOpen(head) && isFloor(floor)) return { y };
    // standing in liquid ends the column: anything below is submerged
    if (/water|lava/.test(feet.name)) return { y: null };
  }
  return { y: null };
}

/** Columns to probe around (x, z): the target first, then rings out to 16 blocks. */
export function probeColumns(x, z) {
  const cols = [{ x, z }];
  for (let r = 4; r <= 16; r += 4)
    for (let dx = -r; dx <= r; dx += 4)
      for (let dz = -r; dz <= r; dz += 4)
        if (Math.max(Math.abs(dx), Math.abs(dz)) === r && Math.hypot(dx, dz) <= 16) cols.push({ x: x + dx, z: z + dz });
  return cols;
}

/** One placement verdict. Without a confirmed command (or a verified already-there state) it is never success. */
export function placementOutcome({ already, refusal, confirmed, problem }) {
  if (already) return { outcome: "already-positioned", ok: true };
  if (refusal) return { outcome: /unknown or incomplete|unknown command/i.test(refusal) ? "unsupported" : "failed", ok: false, detail: refusal };
  if (!confirmed) return { outcome: "timeout", ok: false, detail: "no success reply from the server" };
  if (problem) return { outcome: "unsafe", ok: false, detail: problem };
  return { outcome: "placed", ok: true };
}

/**
 * --only=<name part>[,<name part>…]: run just the scenarios whose name contains each part (case-insensitive).
 * No flag: the full list, unchanged. A part that matches nothing is an error, never a silent empty run.
 */
export function selectScenarios(scenarios, argv) {
  const flag = argv.find((a) => a.startsWith("--only="));
  if (flag === undefined) return scenarios;
  if (argv.includes("--stress")) throw new Error("--only cannot be combined with --stress (it selects functional scenarios only)");
  const parts = flag.slice("--only=".length).split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) throw new Error("--only= names no scenario");
  for (const p of parts) if (!scenarios.some(([n]) => n.toLowerCase().includes(p))) throw new Error(`unknown scenario "${p}" in --only`);
  return scenarios.filter(([n]) => parts.some((p) => n.toLowerCase().includes(p)));
}

/** Effective value from `/lp user <name> permission check <node>` ("true"/"false"/"undefined"/"unknown"). */
export function effectiveNodeValue(lines) {
  for (const l of lines) {
    const m = /result:\s*(true|false|undefined)\b/i.exec(l);
    if (m) return m[1].toLowerCase();
  }
  return "unknown";
}

/** Is the bot OP, judged from its own `/seed` reply (an OP-only command)? true / false / "unknown". */
export function opFromSeedReply(lines) {
  if (lines.some((l) => /^seed:/i.test(l.trim()))) return true;
  if (lines.some((l) => /unknown or incomplete command|unknown command|permission/i.test(l))) return false;
  return "unknown";
}

/** What an unauthorized /back reply proves. Only a refusal (YoTPA's or the server's command gate) is "denied". */
export function backReplyVerdict(lines) {
  const has = (re) => lines.some((l) => re.test(l));
  if (has(/teleporting back/i)) return { verdict: "teleported" };
  if (has(/before using \/back again/i)) return { verdict: "cooldown" };
  if (has(/previous location to return/i)) return { verdict: "no-location" };
  if (has(/don.t have permission to use this command/i)) return { verdict: "denied", by: "plugin" }; // messages.yml errors.no-permission
  // the server's command gate: Brigadier hides the command, or Bukkit's default permission-message
  if (has(/unknown or incomplete command|unknown command|you do not have permission to perform this command/i)) return { verdict: "denied", by: "server" };
  return { verdict: lines.length ? "other" : "none" };
}

/**
 * Folia region evidence from the server's /tps reply for two players a and b (same world).
 * "separate": the server names a region within 256 blocks of each, and they are different regions.
 * "same": the server reports exactly one region. Anything else, including no reply, is "inconclusive".
 */
export function regionVerdict(lines, a, b) {
  const regions = [];
  // integer block coordinates on a line that locates a region; decimals in parentheses are TPS figures
  for (const l of lines.filter((x) => /region/i.test(x) && /around|block|position/i.test(x)))
    for (const m of l.matchAll(/\(\s*(-?\d+)\s*,\s*(-?\d+)(?:\s*,\s*(-?\d+))?\s*\)/g))
      regions.push(m[3] === undefined ? { x: +m[1], z: +m[2] } : { x: +m[1], z: +m[3] });
  const seen = new Set(); // the same region printed twice is one region
  for (let i = regions.length - 1; i >= 0; i--) { const k = regions[i].x + "," + regions[i].z; if (seen.has(k)) regions.splice(i, 1); else seen.add(k); }
  const nearest = (p) => {
    let best = -1, bestD = 256;
    regions.forEach((r, i) => { const d = Math.hypot(r.x - p.x, r.z - p.z); if (d <= bestD) { best = i; bestD = d; } });
    return best;
  };
  const ia = nearest(a), ib = nearest(b);
  if (ia >= 0 && ib >= 0 && ia !== ib) return "separate";
  if (lines.some((l) => /regions?:\s*1\s*$/i.test(l.trim()))) return "same";
  return "inconclusive";
}
