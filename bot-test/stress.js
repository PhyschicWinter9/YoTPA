/**
 * YoTPA — Stress & Performance Test
 *
 * Simulates heavy concurrent load with 5 bots to validate:
 *   - Thread-safety of ConcurrentHashMap structures
 *   - Performance mode adaptive behaviour (Paper + Folia)
 *   - Cooldown enforcement under rapid fire
 *   - Request expiry / cleanup under load
 *   - Response latency (ms from command → plugin message)
 *   - Throughput (requests / second the plugin can process)
 *
 * NOTE: True 500+ player simulation requires a separate tool
 * (e.g. https://github.com/nicholasgasior/mcpt or a multi-process
 * bot farm). This suite stress-tests the plugin logic at the
 * maximum rate 5 clients can generate and measures latency as a
 * proxy for server-side performance.
 */

import { DELAY } from "./config.js";
import { sleep } from "./bot-factory.js";
import { MSG, cooldownWaitSeconds } from "./runner.js";

// ── Latency tracker ─────────────────────────────────────────────

export class Metrics {
  constructor(label) {
    this.label = label;
    this.samples = [];   // latency in ms
    this.errors = 0;
    this.timeouts = 0;
    // true/false only for correctness gates; undefined = latency report (never fails the run)
    this.ok = undefined;
  }

  record(ms) { this.samples.push(ms); }
  fail()      { this.errors++; }
  timeout()   { this.timeouts++; }

  get count()  { return this.samples.length; }
  get total()  { return this.samples.reduce((a, b) => a + b, 0); }
  get avg()    { return this.count ? (this.total / this.count).toFixed(1) : "N/A"; }
  get min()    { return this.count ? Math.min(...this.samples).toFixed(1) : "N/A"; }
  get max()    { return this.count ? Math.max(...this.samples).toFixed(1) : "N/A"; }
  get p95()    {
    if (!this.count) return "N/A";
    const sorted = [...this.samples].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.95)].toFixed(1);
  }

  print() {
    console.log(`\n  📊 ${this.label}`);
    console.log(`     Samples  : ${this.count}`);
    console.log(`     Avg      : ${this.avg} ms`);
    console.log(`     Min/Max  : ${this.min} / ${this.max} ms`);
    console.log(`     P95      : ${this.p95} ms`);
    console.log(`     Errors   : ${this.errors}`);
    console.log(`     Timeouts : ${this.timeouts}`);
  }
}

/**
 * Measure ms from calling fn() until bot receives a message matching substr.
 * Returns latency in ms, or null on timeout.
 */
function measureLatency(bot, substr, triggerFn, timeoutMs = 5000) {
  const wanted = (Array.isArray(substr) ? substr : [substr]).map((x) => x.toLowerCase());
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setTimeout(() => {
      bot.removeListener("message", handler);
      resolve(null); // timeout
    }, timeoutMs);

    function handler(msg) {
      const text = msg.toString().toLowerCase();
      if (wanted.some((w) => text.includes(w))) {
        clearTimeout(timer);
        bot.removeListener("message", handler);
        resolve(Date.now() - start);
      }
    }

    bot.on("message", handler);
    triggerFn();
  });
}

/** Resolves with the first marker in `markers` that appears in a message to `bot`, or null on timeout. */
function firstMessage(bot, markers, triggerFn, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { bot.removeListener("message", handler); resolve(null); }, timeoutMs);
    function handler(msg) {
      const text = msg.toString().toLowerCase();
      const hit = markers.find((m) => text.includes(m));
      if (hit) { clearTimeout(timer); bot.removeListener("message", handler); resolve(hit); }
    }
    bot.on("message", handler);
    triggerFn();
  });
}

/**
 * Sends /tpa and waits for the real "request sent" reply. If the sender is still on
 * request cooldown, waits out the time the plugin reports and retries once.
 * Returns the send latency in ms, or null if no request was created.
 */
async function sendTpa(sender, target, timeoutMs = 4000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let waitSeconds = null;
    const start = Date.now();
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => { sender.removeListener("message", handler); resolve(null); }, timeoutMs);
      function handler(msg) {
        const text = msg.toString();
        const wait = cooldownWaitSeconds(text);
        if (wait !== null || text.toLowerCase().includes(MSG.SENT)) {
          clearTimeout(timer);
          sender.removeListener("message", handler);
          waitSeconds = wait;
          resolve(text);
        }
      }
      sender.on("message", handler);
      sender.chat(`/tpa ${target.username}`);
    });
    if (reply === null) return null;
    if (waitSeconds === null) return Date.now() - start;
    console.log(`    (${sender.username} on cooldown — waiting ${waitSeconds + 1}s)`);
    await sleep((waitSeconds + 1) * 1000);
  }
  return null;
}

// ── Stress scenarios ─────────────────────────────────────────────

/**
 * STRESS-1: Rapid-fire /tpa requests — measure latency per request.
 * The sender fires N requests in succession; target auto-accepts each.
 */
export async function stressRapidTpa(bots, iterations = 10) {
  const metrics = new Metrics(`Rapid-fire /tpa × ${iterations}`);
  const [sender, target] = [bots[0], bots[1]];
  console.log(`\n  [Stress] Rapid-fire /tpa × ${iterations} iterations…`);

  for (let i = 0; i < iterations; i++) {
    // Measure how fast the plugin acks the request
    const latency = await measureLatency(
      sender,
      "tpa",                              // any "tpa" keyword in sender's ack message
      () => sender.chat(`/tpa ${target.username}`),
      4000
    );

    if (latency === null) {
      metrics.timeout();
      console.log(`    [${i + 1}/${iterations}] timeout`);
    } else {
      metrics.record(latency);
      console.log(`    [${i + 1}/${iterations}] ${latency} ms`);
    }

    // Accept or deny so pending requests don't stack up
    await sleep(300);
    target.chat("/tpadeny");
    // Wait for cooldown to lift between sends (skip last iteration)
    if (i < iterations - 1) await sleep(DELAY.requestWait);
  }

  metrics.print();
  return metrics;
}

/**
 * STRESS-2: All 5 bots send /tpa simultaneously → race condition test.
 * Checks that ConcurrentHashMap handles concurrent writes without errors.
 */
export async function stressConcurrentRequests(bots) {
  const metrics = new Metrics("Concurrent 5-bot /tpa burst");
  console.log("\n  [Stress] 5 bots sending /tpa simultaneously…");

  const pairs = [
    [bots[0], bots[1]],
    [bots[1], bots[2]],
    [bots[2], bots[3]],
    [bots[3], bots[4]],
    [bots[4], bots[0]],
  ];

  // Fire all 5 requests at the same instant — stresses ConcurrentHashMap writes.
  // Only real sends count; a cooldown refusal (left by an earlier scenario) is not a request.
  const start = Date.now();
  let refused = 0;
  await Promise.all(
    pairs.map(async ([sender, target]) => {
      const t0 = Date.now();
      const reply = await firstMessage(sender, [MSG.SENT, MSG.COOLDOWN],
        () => sender.chat(`/tpa ${target.username}`), 6000);
      if (reply === null) metrics.timeout();
      else if (reply === MSG.COOLDOWN) refused++;
      else metrics.record(Date.now() - t0);
    })
  );
  const wall = Date.now() - start;
  console.log(`  ${metrics.count}/${pairs.length} requests created in ${wall} ms wall time`);
  if (refused > 0) console.log(`  ⚠️  ${refused} refused by a running cooldown — not a concurrency result (pass --request-cooldown=<s>)`);

  // Deny all pending requests to clean up
  await sleep(500);
  for (const [, target] of pairs) target.chat("/tpadeny");
  await sleep(1000);

  metrics.print();
  return metrics;
}

/**
 * STRESS-3: Cooldown enforcement under rapid re-request.
 * Fires the same request 5× in 500 ms; only the 1st should succeed.
 */
export async function stressCooldownEnforcement(bots) {
  const metrics = new Metrics("Cooldown enforcement (5 rapid re-requests)");
  console.log("\n  [Stress] Cooldown enforcement — 5 rapid re-requests…");

  const [sender, target] = [bots[0], bots[2]];
  let blocked = 0;

  // First request must really be sent (waits out any cooldown left by earlier scenarios)
  if ((await sendTpa(sender, target)) === null) {
    console.log("  ⚠️  Could not send the initial request — gate cannot run");
    metrics.ok = false;
    metrics.print();
    return metrics;
  }
  target.chat("/tpadeny");
  await sleep(500);

  // Now hammer 4 more while cooldown is active — each must get the cooldown refusal
  for (let i = 0; i < 4; i++) {
    const latency = await measureLatency(
      sender,
      MSG.COOLDOWN,
      () => sender.chat(`/tpa ${target.username}`),
      3000
    );
    if (latency !== null) { blocked++; metrics.record(latency); }
    else metrics.timeout();
    await sleep(200);
  }

  console.log(`  Blocked by cooldown: ${blocked}/4 (expected 4; needs request-cooldown > ~4s)`);
  metrics.ok = blocked === 4; // correctness gate
  if (blocked < 4) console.log(`  ⚠️  Some re-requests got no cooldown refusal`);
  else             console.log(`  ✅  All cooldown blocks enforced correctly`);

  metrics.print();
  return metrics;
}

/**
 * STRESS-4: Request expiry flood.
 * Unanswered requests must be gone after the wait. Needs request-timeout < waitMs
 * (fast test config: request-timeout: 15).
 */
export async function stressExpiryFlood(bots, waitMs = 20000) {
  const metrics = new Metrics(`Expiry flood (${waitMs / 1000}s wait)`);
  const pairs = [[bots[0], bots[1]], [bots[2], bots[3]]];
  console.log(`\n  [Stress] Expiry flood — sending ${pairs.length} unanswered requests, waiting ${waitMs / 1000}s…`);
  console.log(`  (Needs request-timeout below ${waitMs / 1000}s — fast test config uses 15)`);

  let sent = 0;
  for (const [sender, target] of pairs) {
    const latency = await sendTpa(sender, target);
    if (latency !== null) { sent++; metrics.record(latency); }
    else metrics.timeout();
  }
  if (sent < pairs.length) {
    // Never pass on requests that were never created
    console.log(`  ⚠️  Only ${sent}/${pairs.length} requests were sent — gate cannot pass`);
    metrics.ok = false;
    metrics.print();
    return metrics;
  }

  console.log(`  Waiting ${waitMs / 1000}s for expiry…`);
  await sleep(waitMs);

  // Accept after expiry: swept already → "no pending"; expired but not yet swept → "has expired".
  // "you accepted" means the request was still live.
  let expiredCount = 0;
  let stillLive = 0;
  for (const [, target] of pairs) {
    const reply = await firstMessage(target, [MSG.NO_PENDING, MSG.EXPIRED, MSG.ACCEPTED],
      () => target.chat("/tpaccept"), 3000);
    if (reply === MSG.ACCEPTED) stillLive++;
    else if (reply !== null) expiredCount++;
  }

  console.log(`  Expired and cleaned up: ${expiredCount}/${pairs.length}`);
  metrics.ok = expiredCount === pairs.length; // correctness gate
  if (metrics.ok) console.log(`  ✅  All requests expired and cleaned up correctly`);
  else if (stillLive > 0) console.log(`  ⚠️  ${stillLive} request(s) still pending after ${waitMs / 1000}s — is the server's request-timeout longer than the wait? Pass --request-timeout=<seconds>`);
  else console.log(`  ⚠️  No expiry reply for some requests — check the expiry sweep`);

  metrics.print();
  return metrics;
}

/**
 * STRESS-5: Throughput benchmark — measures accepted teleports/second.
 * Each cycle waits out the sender's request cooldown, so wall time includes it.
 */
export async function stressThroughput(bots, cycles = 5) {
  const metrics = new Metrics(`Throughput (${cycles} full TPA cycles)`);
  console.log(`\n  [Stress] Throughput — ${cycles} full /tpa → accept cycles…`);

  const [sender, target] = [bots[3], bots[4]];
  const wallStart = Date.now();

  for (let i = 0; i < cycles; i++) {
    // Cooldown waits inside sendTpa are excluded: latency = actual send + accept round trips
    const sent = await sendTpa(sender, target);
    if (sent === null) { metrics.timeout(); continue; }
    const accepted = await measureLatency(target, MSG.ACCEPTED, () => target.chat("/tpaccept"), 5000);
    if (accepted === null) { metrics.timeout(); continue; }
    const latency = sent + accepted;
    metrics.record(latency);
    console.log(`    Cycle ${i + 1}/${cycles}: ${latency} ms send → accept`);

    // Wait for the teleport to land (countdown + up to one batch period)
    await sleep(9000);
  }

  const wall = (Date.now() - wallStart) / 1000;
  const tps = (metrics.count / wall).toFixed(2);
  console.log(`\n  Wall time : ${wall.toFixed(1)}s (includes request cooldowns)`);
  console.log(`  Throughput: ${tps} accepted teleports/sec`);

  metrics.print();
  return metrics;
}

/**
 * Print a combined summary table for all metric results.
 */
export function printStressSummary(allMetrics) {
  console.log(`\n${"═".repeat(60)}`);
  console.log("  STRESS TEST SUMMARY");
  console.log(`${"═".repeat(60)}`);
  console.log(
    `  ${"Scenario".padEnd(38)} ${"Avg".padStart(7)} ${"P95".padStart(7)} ${"Err".padStart(5)}`
  );
  console.log(`  ${"─".repeat(57)}`);
  for (const m of allMetrics) {
    const name = m.label.length > 38 ? m.label.slice(0, 35) + "…" : m.label;
    console.log(
      `  ${name.padEnd(38)} ${(m.avg + " ms").padStart(7)} ${(m.p95 + " ms").padStart(7)} ${String(m.errors + m.timeouts).padStart(5)}  ${m.ok === undefined ? "latency" : m.ok ? "GATE PASS" : "GATE FAIL"}`
    );
  }
  console.log(`${"═".repeat(60)}\n`);
}
