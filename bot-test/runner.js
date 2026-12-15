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
