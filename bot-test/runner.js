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
  return null;
}
