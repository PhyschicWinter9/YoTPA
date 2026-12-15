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
