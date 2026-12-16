# YoTPA Phase 1: Stability & Critical Fixes Report

**Overall status: `PARTIAL — implementation complete, runtime verification blocked`**

Every finding has one final disposition, and all deterministic gates pass. Live Paper/Folia,
Mineflayer, LuckPerms and stress verification were deferred by the user (DEBT-01…05). GitHub
Actions runs were not possible without a push (DEBT-06). Because those gates are mandatory, this
is **not** FULLY VERIFIED.

Spec: `doc/prompt/YoTPA-Phase-1-Stability-and-Critical-Fixes.md`. All changes are uncommitted on
`dev/stability`.

---

## 1. Baseline, scope and method

| Item | Value |
|---|---|
| Branch / HEAD | `dev/stability` @ `55d67dbb4ad57f7546a594fc1dacccf4757fb297` (unchanged, nothing committed) |
| Plugin version | 1.6.2 (`VersionConfig.PLUGIN_VERSION`, not bumped) |
| Preserved initial state | 22 untracked `.claude/skills/*` folders left untouched; `doc/` (user's) kept; report added at `doc/YoTPA-Phase-1-Report.md` |
| Toolchain | Gradle 8.13 on JDK 21.0.8.9 via process-local `JAVA_HOME`; Kotlin 2.3.0 compiles with the JDK 25 toolchain; `jvmTarget` 21 |
| Baseline build (before edits) | `clean build` OK; JAR 1,908,230 B, class major 65, no `net/kyori`, 19 relocated bStats entries |
| Final build (after edits) | see §7, a new run rather than a reuse of the baseline |

**Skills actually used:** `ponytail` (FULL, all session); `folia-safety-audit` (01C threading
rules). Superpowers TDD, systematic-debugging and verification-before-completion were followed as
practice (RED → GREEN for every new test family; a real root-cause pass on the one tooling
incident, §9). They were not separately invoked as tools in this context window. `kotlin-tooling-*`
was not used, as instructed.

**Review:** an independent read-only built-in agent reviewed the uncommitted diff in place. §8
gives its results and what was done about them.

---

## 2. Work packages

| WP | Result | Findings | Main changes | Evidence |
|---|---|---|---|---|
| 01A Regression foundation | PASS (live run blocked) | F-31–F-35 | `bot-test/runner.js` (pass/fail/skip, `exitCodeFor`), `index.js` hard assertions + `finally` cleanup, stress correctness gates, `buildVersion()` from `build.gradle.kts`, fixed npm scripts, JUnit 5 test task, CI runs tests + offline runner tests | RUN-01…07 (7/7), M6 mutation killed by 4 tests |
| 01B Request lifecycle & timing | PASS | F-01–F-03, F-15–F-17, F-19 | `Requests.kt` (`RequestBook.take` → None/Live/Expired, exact-instance `expire`), `Settings.kt` (explicit-unit `PerformanceSettings`), `System.nanoTime()` everywhere, ceiling cooldowns, request cooldown survives reconnect | REQ-01…06, CD-01/02, SET-01/02; M1 killed |
| 01C Teleport transaction safety | PASS (Folia/Paper live blocked) | F-04–F-06, F-12, F-13, F-18, F-20 | `Teleports.kt` (`TeleportOp` COUNTDOWN→TELEPORTING single dispatch; `TeleportOps` ownership; `BackHistory` in-flight guard). Folia null/retired handling, death/quit invalidate, title lifecycle, `/back` via `teleportAsync` | OP-01…08, BACK-01…04; M2, M2b, M3 killed |
| 01D Config, reload, messages | PASS | F-07–F-09, F-14, F-21, F-22 | `Config.kt` (`parseConfig` typed+bounded, shared by startup and reload; `ReloadGate`). `MessageManager` stage/publish snapshot; `renderMessage` escapes placeholder values in a single pass; the mode is never half-applied on reload | CFG-01…07, RLD-01/02, MSG-01…06; M4, M5 killed |
| 01E Stats, telemetry, update, shutdown | PASS (runtime blocked) | F-10, F-11, F-23–F-28, F-30 | `Stats.kt` (`TpaStats` calendar-day rollover, SemVer `isNewerVersion`). `Metrics` only if `features.bstats`; `features.statistics` gates counting, `/tpastats` and request charts. `UpdateChecker` stopped flag + delivery recheck. Non-blocking, partial-init-safe `onDisable` | VER-01…04, STAT-01…03 (RED shown against the old logic) |
| 01F Lookup, CI/release, docs | PASS | F-29, F-36–F-39, F-42 | `getPlayerExact`. `release.yml` inputs via `env:` + strict regex. Only `plugin.yml` is expanded. Actions pinned to SHAs. README / CLAUDE.md / config / messages wording corrected | Local hostile-tag test (9 cases); F-37 scratch builds (old fails, new passes) |
| 01G Repository hygiene | PARTIAL by design | F-40, F-41 | Inventory + manifest (§6); ignore rules `.kotlin/`, `run/`. **Nothing untracked or deleted** | `git check-ignore -v` |

---

## 3. Findings register: final dispositions (42)

Legend: FV = FIXED_VERIFIED, FRU = FIXED_RUNTIME_UNVERIFIED, PF = PARTIALLY_FIXED,
AL = ACCEPTED_LIMITATION, DEF = DEFERRED.

| ID | Disp. | Root cause → change | Tests / evidence | Remaining risk / debt |
|---|---|---|---|---|
| F-01 | FV | Tick values were passed to `TimeUnit.MILLISECONDS` / divided by 50. Now explicit `expirationSeconds`/`cleanupSeconds` (executor uses `SECONDS`) and `*Ticks` getters for schedulers | SET-01 | Call sites reviewed statically |
| F-02 | FV | The sweep removed by key. Now `expire(exactRequest)` = `remove(key, instance)` | REQ-01, REQ-02, M1 | — |
| F-03 | FV | Accept didn't check expiry. `take()` returns `Expired` → expiry outcome; valid through exactly the timeout | REQ-03, REQ-04, REQ-05 | — |
| F-04 | FRU | The countdown entry was removed while a Folia future was pending. `TeleportOp` stays current through TELEPORTING; single `claimDispatch`; `complete` only on the exact op | OP-01–04, M2, M2b | DEBT-03 |
| F-05 | FRU | No guard for concurrent `/back`. `BackHistory.tryBegin` per-attempt token; refusal while a TPA is TELEPORTING | BACK-01, BACK-04, BACK-05, M7 | DEBT-02/03 |
| F-06 | FRU | The origin was published before the teleport result. `complete()` publishes only a current, successful op | OP-05–07, M3 | DEBT-02/03 |
| F-07 | FV | Raw `/tpa` argument parsed as MiniMessage. Values are tag-escaped in a single pass; admin templates (incl. tag args) untouched | MSG-01–06, M5 | — |
| F-08 | FRU | Startup skipped validation; bad types were silently coerced. `parseConfig` (whole numbers in any YAML form, bounds max 86,400 s / delay 3,600 s) at startup; invalid fields → default + SEVERE log | CFG-01–08, M8 | Startup log not observed live (DEBT-02) |
| F-09 | FRU | Reload published before validating; messages swallowed errors. `ReloadGate` stage → validate → publish config + messages together; concurrent reload refused | RLD-01/02, M4 | DEBT-02 |
| F-10 | FRU | `Metrics` was always built. Now built only when `features.bstats` at enable; `Metrics.shutdown()` on disable; restart-required documented | Static + build | DEBT-02 |
| F-11 | FRU | Toggle ignored. Gates increments (live), `/tpastats` (new key `commands.tpastats.disabled`), request charts (registered at enable) | Static + resource check | DEBT-02 |
| F-12 | FRU | Null task / retired callbacks ignored. Null registration and retired callback `end` the op; the stale guard cancels the task | OP-02/04 (logic) | DEBT-03 |
| F-13 | FRU | Death didn't cancel. `handleDeath` → `invalidate` + clear title + save death spot | OP-05 | DEBT-02 |
| F-14 | FRU | Reload re-resolved the mode with an old executor/tasks. The running mode is fixed at enable; reload only reports "restart recommended" | Code review | DEBT-02 |
| F-15 | FRU | Cooldown cleared on quit. The request cooldown is kept (bounded by `cleanupCaches`); back cooldown + history stay session-local | REQ-06 | Reconnect not exercised live (DEBT-01/02) |
| F-16 | PF | Replacement races fixed (identity). Notifying the displaced requester is a product/UX decision. The single-request model is kept intentionally | REQ-01/02 | Needs a product decision + new message key |
| F-17 | FV | Floor division → 0 s silent. Ceiling + single map read | CD-01 | — |
| F-18 | FRU | Fixed 6 s title, never cleared. Title stay = delay; cleared on every terminal outcome | Code review | Visual check needs a client (DEBT-02) |
| F-19 | FV | Wall clock. `System.nanoTime()` with wrap-safe subtraction | CD-02, OP-08 | — |
| F-20 | FV | `/back` now uses `teleportAsync` on both platforms. TPA keeps sync Paper `teleport(destination)`: the destination is an online player, so its chunk is loaded | Code review; **live: every `/back` scenario (origin, cross-world, concurrent, after `/kill` and PvP death) passed on Paper 26.4 and Folia 26.3 (§11.11)** | Latency of `/back` not measured (DEBT-05); FRU → FV in 01H–01I |
| F-21 | DEF | README documents `/tpareload` as in-game; enabling console is a contract decision | — | Product decision |
| F-22 | FV | `UpdateChecker` read `plugin.config`. Now reads a `soundsEnabled` lambda over the published snapshot; no mutable-config reads remain | `grep` (0 hits) | — |
| F-23 | FV | Suffixes parsed to 0. SemVer precedence; malformed is never newer | VER-01–04 (RED on old) | — |
| F-24 | FRU | No disable guard; streams unclosed; IOException only. `stopped` flag before/after HTTP, `use{}`, broad catch, delivery-time online+permission recheck (on owner thread on Folia), startup sets `notifiedVersion` | Static | DEBT-02/03 |
| F-25 | AL | Counters are in-memory by spec (no persistence). Label changed to "Since Restart" (key `all-time` kept); documented | Resource check | — |
| F-26 | FV | Fixed 1,728,000-tick repeat. Lazy calendar-date rollover with an injectable clock | STAT-01/02 (RED on old) | — |
| F-27 | AL | `success_rate` ID kept for chart continuity; documented as acceptance (accepted/sent) in code and CLAUDE.md | STAT-03 | External chart name stays legacy |
| F-28 | FV | "RAM" wording → max JVM heap / heap headroom with real thresholds in messages, `/tpainfo`, config, README | Resource check | — |
| F-30 | FRU | Up to 10 s blocking wait; lateinit assumed. `shutdownNow` + 1 s await (interrupt preserved), `isInitialized` guards, `running` flag stops sweep scheduling and late `/back` cooldown writes; `ops.clear()` makes late callbacks stale | Static | DEBT-02 |
| F-29 | FRU | `getPlayer(String)` prefix match → `getPlayerExact` | Static | DEBT-01 |
| F-31 | FV | Exit code ignored failures. `exitCodeFor` (fail / stress gate / crash → 1); `finally` disconnect | RUN-01–06, M6 | Live suite run blocked (DEBT-01) |
| F-32 | FV | Scenarios only logged. Every scenario now hard-asserts (messages, dimension, distance); stress gates set `ok` | `node --check`; **live: full suite 40/40 on Paper 26.4 and Folia 26.3, both stress gates on both (§11.11)** | FRU → FV in 01H–01I |
| F-33 | FV | npm scripts pointed at nonexistent `scenarios/*.js`. Replaced with real entry points | File existence | — |
| F-34 | FV | Hard-coded 1.6.1. Expected version is read from `build.gradle.kts` (config fallback 1.6.2) | RUN-07 | — |
| F-35 | FV | No behavioral gate. CI `build` runs JUnit (46 tests) + offline runner tests | Local run; **CI succeeded on Actions at `1980537`, `378ad61`, `c975443` (§11.5)** | — (moved FRU → FV in 01H–01I) |
| F-36 | FRU | `${{ inputs.tag }}` interpolated into shell. Inputs now arrive via `env:`; strict `^v[0-9]+\.[0-9]+\.[0-9]+$` | 9 hostile inputs locally; 0 `${{ }}` in `run:` | DEBT-06 |
| F-37 | FV | `messages.yml` was Groovy-expanded. Only `plugin.yml` is expanded; CI guard narrowed | Scratch build: old config fails on `$cost`, new passes and copies it verbatim | — |
| F-38 | FRU | Mutable tags. All third-party actions pinned to commit SHAs resolved via `git ls-remote` (annotated `gradle/actions` v4 dereferenced) | Static | DEBT-06; pins need periodic bumps |
| F-39 | DEF | `runServer` 1.21 vs compile 1.21.11: compile floor is deliberate; changing the dev server would download a new server JAR (out of authorization) | — | Revisit with DEBT-02 |
| F-40 | DEF | Tracked `run/` (142 files, ~183 MB) and `screenshot/` (~334 MB). Manifest in §6; untracking needs explicit approval | Inventory | Repo size unchanged |
| F-41 | DEF | Ignore rules don't untrack. `.kotlin/`, `run/` rules added; `git rm --cached` set listed in §6 awaiting approval | `git check-ignore` | Same |
| F-42 | FV | README badges (Paper 1.21.11+, Kotlin 2.3.0), removed nonexistent `/tpacancel` and `/tpatoggle` and the unsupported 500+ / % claims, real permissions and thresholds; CLAUDE.md architecture refreshed | Static | — |

**Totals (after 01H–01I, §11):** FIXED_VERIFIED 18 (F-01, 02, 03, 07, 17, 19, 20, 22, 23, 26, 28, 31, 32, 33, 34, 35, 37, 42) ·
FIXED_RUNTIME_UNVERIFIED 17 (F-04, 05, 06, 08, 09, 10, 11, 12, 13, 14, 15, 18, 24, 29, 30,
36, 38) · PARTIALLY_FIXED 1 (F-16) · ACCEPTED_LIMITATION 2 (F-25, 27) · DEFERRED 4 (F-21, 39,
40, 41) · OPEN 0 · ALREADY_FIXED 0 · FALSE_POSITIVE 0 · BLOCKED 0 → **18 + 17 + 1 + 2 + 4 = 42**.
At Phase 1 close it was 15 FV / 20 FRU; 01H–01I moved F-35 (CI), F-20 and F-32 (live runs). F-05, F-06,
F-13, F-15 and F-29 stay FRU: the live suite passes around them but no scenario exercises their specific fix
(same-player concurrent `/back`, failed-teleport path, death during a countdown, cooldown across reconnect, prefix names).
Per package: 01A 5 · 01B 7 · 01C 7 · 01D 6 · 01E 9 · 01F 6 · 01G 2 = 42.

No accepted limitation weakens a mandatory safety invariant. F-25 and F-27 are labelling and
continuity decisions about in-memory counters.

---

## 4. Verification debt register

> Superseded status: see §11.7 (2026-12-15). DEBT-06 is split there into 06a CI (closed) and 06b release workflow (open).

| ID | Related findings | Missing verification / reason | Needed environment / action | Risk | Blocks FULLY VERIFIED |
|---|---|---|---|---|---|
| DEBT-01 | F-15, F-29, F-31, F-32 | Mineflayer suite not run (`bun install` deferred) | `bun install` in `bot-test/`, `online-mode=false` test server | Scenario assertions themselves unexercised | Yes |
| DEBT-02 | F-05, F-06, F-08–F-11, F-13–F-15, F-18, F-20, F-24, F-30 | No live Paper run of the new teleport/back/reload/stats/shutdown wiring | Paper 1.21.x (and 26.x) test server, one full tpa → accept → countdown → teleport → /back cycle, `/tpareload` valid + invalid, toggles | Wiring bugs only visible at runtime | Yes |
| DEBT-03 | F-04, F-05, F-06, F-12, F-24 | No Folia cross-region run | Folia 1.21.x with players in distinct regions | Region-ownership violations / races | Yes |
| DEBT-04 | F-32 (permission scenarios) | LuckPerms not installed | LuckPerms on the test server | Bypass scenarios unexercised | Yes |
| DEBT-05 | F-20, F-32 | **Partly discharged (2026-12-15):** stress suite passed on Paper 26.1 (§10). Still missing: stress on Paper 1.21.x and Folia; no load beyond 5 bots | Same run on the other platforms | Larger player counts unmeasured | Yes (other platforms) |
| DEBT-06 *(new)* | F-35, F-36, F-38 | CI/release workflows not executed on GitHub Actions (push/tag not authorized) | Push the branch; check the `ci.yml` run; release dry run on a fork or test tag | YAML/pin errors only surface on Actions | Yes |

---

## 5. Compatibility matrix

No new runtime results were produced in Phase 1. The historical rows are unchanged from
CLAUDE.md §4.

| Platform | Java | Phase 1 test type | Result | Notes |
|---|---|---|---|---|
| Paper 1.21.x | 21 | Compile against paper-api 1.21.11 + JUnit core tests | Build ✅, tests 46/46 ✅ | Live: historical bot-suite pass (v1.6.0 era) only; Phase 1 wiring unverified (DEBT-02) |
| Paper 26.1 | — | Live stress suite, 5 bots + admin (§10) | ✅ both gates pass, 0 errors/timeouts | **Stress verified** (historical); functional suite not run |
| Paper 26.4 build 70-alpha (rev a9c5720) | 25 | Startup log; full bot suite (`--quick`, server timings 60/30/30) and stress, 2026-12-15/16 (§11.11) | ✅ functional 40/40, 0 skip; stress both gates; LuckPerms B5/B11 | **Tested** |
| Folia 26.3 build 31-stable (rev 78a3f62) | 25 | Startup log; full bot suite and stress, 2026-12-16 (§11.11) | ✅ functional 40/40, 0 skip (incl. 1000-block, Nether, End, death); stress both gates | **Tested (functional + stress)**; region separation not proven (DEBT-03) |
| Paper 26.2 | 25 | none | — | Assumed (unchanged) |
| Paper 26.3 alpha | 25 | none in Phase 1 | — | Historical boots-clean pass (2026-09-17) predates these changes |
| Folia 1.21.x | 21 | none | — | Partially tested historically; DEBT-03 |
| Folia 26.1/26.2 | — | — | — | Assumed |
| Spigot | — | — | Not supported | Paper-only APIs |

Artifact: Java 21 bytecode (major 65), `api-version: 1.21`, `folia-supported: true`, same floors.

---

## 6. Cleanup manifest (approval required; nothing was untracked)

Ignore rules added: `.kotlin/`, `run/`. Ignore rules **do not untrack**; the paths below are
still tracked and still count toward the repository size.

| Path | Tracked size | Regenerable? | Referenced by | Security notes (values not reproduced) | Proposal |
|---|---|---|---|---|---|
| `run/` (142 files) | ~182.7 MB | Yes: `./gradlew runServer` recreates server, libraries, cache, worlds | CLAUDE.md §7 (`runServer`) | `server.properties`: rcon/proxy secrets empty, `online-mode=true`; ops/whitelist/bans/usercache have 0 entries; `latest.log` has no IPv4 tokens; Paper-global velocity secret empty | `git rm -r --cached run/` (keep local copy) |
| `screenshot/` (11 files: 5 mp4, 5 gif, 1 png) | ~334.4 MB | No (recorded media) | README embeds the GIFs | none | Keep `yotpa.png`; move media to GitHub Release assets or Git LFS, then update README links |
| `.claude/settings.local.json` | small | Per machine | `.gitignore` already lists it | Machine-local permission allowlist; no token-like strings found | `git rm --cached` (keep local) |
| `bot-test/config.js` | small | Yes (template-able) | `.gitignore` lists it; harness imports it | Host/port only, no credentials | Add a `config.example.js`, then `git rm --cached` |
| `.idea/` (15 files) | ~46 KB | Yes (IDE) | `.gitignore` lists it | `discord.xml` presence plugin | `git rm -r --cached .idea/` |
| `.gradle/vcs-1/gc.properties` | 0 B | Yes | `.gitignore` lists `.gradle/` | none | `git rm --cached` |
| `.vscode/settings.json` | 122 B | Yes | — | none | Optional, owner's choice |

History is **not** reduced by untracking. Shrinking the clone would need a history rewrite, which
is out of scope and not proposed.

---

## 7. Commands, counts and final state

| Check | Command | Result |
|---|---|---|
| Kotlin tests | `JAVA_HOME=<jdk21> ./gradlew clean build` | exit 0, BUILD SUCCESSFUL, **46 tests, 0 failed, 0 skipped** (Config 10, MessageFormat 6, Requests 8, Settings 2, StatsAndVersion 7, Teleports 13); 0 compiler warnings |
| Offline harness | `node --test bot-test/test/runner.test.js` | **12 pass, 0 fail** (RUN-08/09 after Phase 1, §10; RUN-10–12 in 01H–01I, §11) |
| JS syntax | `node --check` on all `bot-test/*.js` | OK |
| Mutations (scratch copy) | `scratchpad/mutate.sh` | Baseline pass. **All 9 killed**: M1 unconditional expiry, M2 no ownership guard, M2b no dispatch guard, M3 premature history, M4 invalid config published, M5 parsed placeholders, M6 runner exit code forced 0, M7 `/back` token ignored, M8 Int-only parsing. Repo untouched |
| F-37 negative control | scratch `processResources` | Old config: exit 1 "Missing property (cost)"; new config: exit 0, `$cost` copied verbatim |
| Release tag gate | local bash with 9 inputs | Only `v1.6.2`, `v10.0.33` accepted |
| Artifact | `jar tf` / `javap` | `YoTPA-1.6.2.jar` 1,947,334 B (+39.1 KB vs baseline); major 65; `net/kyori` 0; unrelocated `org/bstats` 0; relocated bStats 19; test classes 0; `plugin.yml` version 1.6.2 / api 1.21 / folia-supported true |
| Live integration / stress | — | Full suite 40/40 and both stress gates on Paper 26.4 and Folia 26.3; LuckPerms B5/B11 pass on both (§11.11). Region separation on Folia unproven (DEBT-03); 1.21.x not run |

**Changed files**
- Production: `YoTPA.kt`, `MessageManager.kt`, `PlayerMoveListener.kt`, `UpdateChecker.kt`,
  `bStatsTPA.kt`, new `Requests.kt`, `Teleports.kt`, `Settings.kt`, `Config.kt`, `Stats.kt`;
  resources `config.yml` (comments), `messages.yml` (1 new key, 4 wording changes).
- Tests: 6 Kotlin test files (46 tests), `bot-test/runner.js`, `bot-test/test/runner.test.js`,
  harness `index.js`, `stress.js`, `version-check.js`, `config.js`, `package.json`.
- Build/CI: `build.gradle.kts` (test deps, plugin.yml-only expansion), `ci.yml`, `release.yml`.
- Docs: `README.md`, `CLAUDE.md`, `.gitignore`, this report.

Contracts preserved: commands/aliases and `plugin.yml` untouched. Same permission nodes and
defaults, config keys, message keys (one added) and `{placeholder}` syntax. Same TPA direction,
single incoming request, session-local single-use `/back`, 4 modes + AUTO, API floor, Java 21
bytecode, Adventure compileOnly, bStats relocation and chart IDs.

Final `git status`: 18 modified tracked files, 9 untracked paths (5 new Kotlin sources,
`src/test/`, `bot-test/runner.js`, `bot-test/test/`, `doc/`), plus the 22 pre-existing untracked
`.claude/skills/*` folders.

---

## 8. Independent review

A read-only built-in agent reviewed the uncommitted diff in place and reported **no blockers**.
It checked these areas and found them correct:
- request races
- TeleportOp identity and single dispatch
- Folia ownership
- reload atomicity
- MiniMessage escaping
- telemetry gating
- shutdown guards
- CI env and regex hardening (it independently re-checked every pinned SHA with `git ls-remote`)
- contract preservation
- allocation-free move hot path

Each finding was checked against the code before acting:

| # | Finding | Verdict | Action |
|---|---|---|---|
| 1 | `/tpa` no longer prefix-matches names (F-29) | Confirmed, intended | Kept; stale comment removed. **Behaviour change, belongs in the next CHANGELOG** |
| 2 | Other plugins' `PLUGIN` teleports now cancel countdowns; CLAUDE.md said otherwise | Confirmed | CLAUDE.md §6 corrected. **Behaviour change, belongs in the next CHANGELOG** |
| 3 | Request cooldown survives reconnect (F-15) | Confirmed, intended | Kept. **Behaviour change, belongs in the next CHANGELOG** |
| 4 | Int-only parsing rejected `5.0` / `"60"` configs that used to load | Confirmed, regression | Fixed: whole numbers in any YAML form load; fractions and text are errors; separate range message. **CFG-08** (M8 killed) |
| 5 | Accept is announced/counted even if the countdown is then refused (TELEPORTING in flight, or Folia teleporter retired) | Confirmed | **Not fixed**: narrow window, the teleporter still gets the cancel message. Residual risk, see below |
| 6 | Late `/back` callback after quit + rejoin could clear a newer `/back`'s in-flight claim and set a cooldown | Confirmed | Fixed: per-attempt token (`remove(uuid, token)`); no cooldown for a player who left. **BACK-05** (M7 killed) |
| 7 | Expiry sweep can log one warning if disable lands between the check and dispatch | Confirmed, harmless | Not changed (log noise at shutdown only) |
| 8 | Titles: cleared only if titles are still enabled; not cleared on disable | Confirmed | `endTitle` now clears unconditionally. On disable titles fade on their own (≤ delay); not changed |
| 9 | Stale comment about threshold reflecting `/tpareload` | Confirmed | Fixed |
| 10 | No `junit-platform-launcher` runtime dependency | Valid for Gradle 9; Gradle 8.13 runs fine | Not changed (wrapper stays 8.13 by contract); note for the Gradle 9 upgrade |
| 11 | Enum-style sound names with `_` in the key don't resolve | Pre-existing, not a regression | Out of Phase 1 scope; noted |
| 12 | New files are untracked and must be committed together (CI needs `bot-test/runner.js` and `bot-test/test/`) | Confirmed | Noted for whoever commits |

**Residual risk after review:** finding 5. The accept message and the stats count are recorded
before `ops.start` can refuse a countdown, which happens only while the same teleporter's previous
teleport is still in flight, or when it retired on Folia. No state is corrupted, and the teleporter
sees "cancelled".

---

## 9. Process notes and deviations

- **Tooling incident (fixed, no data loss):** a Node script that edited `CLAUDE.md` used
  `String.replace` with replacement text containing `` `$` ``. JavaScript treats `` $` `` there as
  "text before the match", so the file was multiplied. Root cause found; `CLAUDE.md` was unmodified
  at session start, so it was regenerated from `HEAD` and the same edits reapplied with literal
  replacements (604 lines, one §1). Other node-edited files were checked and are not affected.
- One read-only inventory command was blocked by a safety check (complex quoting). It contained no
  removal and was re-run in plain syntax as a scratch script.
- Line endings: edited files keep their original working-tree style where it was consistent
  (`UpdateChecker.kt` normalised back to CRLF after a mixed edit).

**Not done (by instruction):** no commit, push, staging, branch, worktree, PR, merge, tag,
version bump, release or deploy; no destructive cleanup or untracking. No `bun install`,
Mineflayer, Paper/Folia downloads or LuckPerms; `run/` neither modified nor started; no GPanel and
no production server access; `../MinecraftBot` not accessed. User skill folders are preserved.

---

## 10. Post-Phase 1: live stress verification (2026-12-15)

You ran `bun run stress` against a Paper **26.1** test server (MC 26.1 protocol, default
`config.yml`: request-timeout 60 s, request-cooldown 30 s). The server address and bot settings are
in your local, uncommitted `bot-test/config.js`.

The first runs exposed four **harness** problems: three bugs and one wait that did not match the
server's config. None was a plugin bug; the plugin's replies were correct in every log.

| # | Symptom | Root cause | Fix |
|---|---|---|---|
| 1 | Cooldown gate FAIL although every re-request was refused | Matched the word "cooldown"; the message says "…before sending another request" | Match the real default message (`MSG.COOLDOWN`) |
| 2 | Expiry flood PASS although no request was created | Senders were on cooldown; the "sent" check matched `[YoTPA]` (contains "tpa") | `sendTpa` waits for "Teleport request sent to"; the gate fails if a request was not created |
| 3 | Throughput timeouts, then ~22 s "latency" | Sender on the 30 s cooldown; the wait was then counted as latency | `sendTpa` waits out the reported cooldown and retries once; latency = send + accept only |
| 4 | Expiry gate FAIL with live requests | Scenario waited 20 s, server timeout is 60 s (config, not a bug) | `--request-timeout=<s>` flag: wait = timeout + 2 s (default 20 s) |

Offline tests added: RUN-08 (cooldown message parsing; the `[YoTPA]` prefix never matches),
RUN-09 (flag parsing).

**Final run:** `bun run stress --request-timeout=60`. It finished without the nonzero-exit error
earlier runs printed.

| Scenario | Avg | P95 | Errors | Gate |
|---|---|---|---|---|
| Rapid-fire /tpa × 8 | 12.8 ms | 14.0 ms | 0 | latency |
| Concurrent 5-bot /tpa burst | 15.0 ms | 18.0 ms | 0 | latency |
| Cooldown enforcement (5 rapid re-requests) | 12.5 ms | 13.0 ms | 0 | **PASS** |
| Expiry flood (62 s wait) | 13.5 ms | 16.0 ms | 0 | **PASS** |
| Throughput (3 full TPA cycles, send → accept) | 27.0 ms | 28.0 ms | 0 | latency |

The earlier runs also showed Phase 1 behaviour working end to end on 26.1:
- requests and denies;
- cooldown refusals with rounded-up seconds;
- countdown → teleport, including overlapping countdowns for different players.

**Dispositions are unchanged.** This is stress coverage on one platform only. The
runtime-dependent findings stay FIXED_RUNTIME_UNVERIFIED until the functional suite runs
(DEBT-01/02).

---

## 11. Phase 01H–01I: final verification and release readiness (2026-12-15)

Spec: `doc/prompt/YoTPA-Phase-01H-01I-Final-Verification-and-Release-Readiness.md`.
Baseline: `dev/stability` at `c975443` (in sync with origin), version 1.6.2. The only pre-existing
working-tree change was your local `bot-test/config.js` (server address, port, MC version), which
was left untouched.

**Outcome: IMPLEMENTATION COMPLETE — VERIFICATION DEFERRED.** Every local gate passes. No live
functional, permission, Folia or new-platform stress run happened in this phase, because the
pre-test gate below failed on network isolation. Phase 2 should start only if you explicitly accept
the outstanding runtime risk, or after the runs in §11.8.

### 11.1 Pre-test gate (read-only panel inspection of the two designated servers only)

| Check | Paper test server | Folia test server | Gate |
|---|---|---|---|
| State / image | running, Java 25 image | running, Java 25 image | ✅ |
| YoTPA config | 60 / 30 / 5 / 30 (timeout / cooldown / delay / back-cooldown), mode AUTO | same | ✅ recorded; the harness now takes these as flags |
| YoTPA startup | enabled 21:04:16, AUTO → HIGH_PERFORMANCE, messages, bStats, update check, no errors | enabled 21:27:04, same, update check on the Folia async scheduler | ✅ startup only |
| Plugins | LuckPerms 5.5.95, ViaVersion/ViaBackwards 5.13.0, spark, YoTPA 1.6.2 | same | ✅ |
| Deployed JAR identity | 1,947,334 B, uploaded 20:28 | 1,947,334 B, uploaded 21:13 | ❌ **unproven**: rebuilding this source gives a different SHA-256 (`a8c44a03…` now vs `97739fb5…` at 20:25), so builds are not byte-reproducible. The deployed file's own hash is needed. **Update (21:59):** with your approval, this build (SHA-256 `a8c44a03…`, 1,947,334 B) was uploaded to `plugins/update/` on both servers (HTTP 200, sizes match). Both servers were restarted at 22:00 with your approval; the update folders emptied (the live JARs were swapped, Folia JAR mtime 22:00:10), YoTPA 1.6.2 enabled clean on both, and there were no exceptions in either log. **The deployed artifact is now this build** |
| Network isolation | public address, `online-mode=false` | public address, `online-mode=false` | ❌ not isolated at first. ✅ **You confirmed both game ports are firewalled to the test machine (2026-12-15).** Not independently checked from outside |
| OP state | `ops.json` holds `TestBot_Adminz` (level 4) | `ops.json` empty | ❌ Paper: anyone can join as that name and get OP. Folia: the admin scenarios cannot run. **Update (22:26, your approval, after isolation):** Folia set to Peaceful and `TestBot_Adminz` made OP; no `TestBot_*` player bot is OP |
| Protocol | ViaVersion present; Mineflayer handshakes as 26.1 (your local config) | same | ⚠️ the server/client version pair must be recorded per run |

By the spec's rules, no bots may run and no OP may be granted while isolation is unverified. All
live work stayed blocked. Everything that could be checked locally was.

### 11.2 Harness defects found and fixed (RED → GREEN, offline 9 → 22; H-1…H-10)

| # | Defect | Evidence | Fix | Test |
|---|---|---|---|---|
| H-1 | The functional suite assumes the fast test config (cooldowns 5 / 10). On the designated servers (30 / 30), almost every scenario after the first would fail on a cooldown refusal, not on a plugin defect | Server configs above; ~14 request/back sends reuse the same bots within seconds | `createCooldownLedger` records each bot's request and `/back` cooldown start from the plugin's own replies; `pace()` waits it out before steps that need a fresh allowance. New flags `--request-cooldown=<s>` and `--back-cooldown=<s>` (defaults 5 / 10) | RUN-10, RUN-11 |
| H-2 | B10 got its fresh `/back` location from a second TPA. Waiting out a 30 s request cooldown lets a 30 s back cooldown expire, so the scenario would fail on any server where they are equal | Timing analysis | The fresh location now comes from an admin `/kill` (death spot), so no new request is needed | covered by H-1 ledger tests; scenario is live-only |
| H-3 | B5/B11 cleanup `permission unset` would destroy an explicit assignment the account already had | Code review (spec §01H.3) | `requireNoExplicitNode` reads `/lp user <name> permission info` first and SKIPs (never PASS) unless the node is explicitly absent. No reply → SKIP | RUN-12 |
| H-5 | B3 "single-use" passed on the "wait" reply. `/back` checks the cooldown before the saved location, so with any back-cooldown > 0 it passed even if the location was never consumed (a false PASS) | Independent review; confirmed at `YoTPA.kt:386-399` | B3 waits out the back cooldown, then requires "no previous location" | live-only scenario; pacing covered by RUN-10 |
| H-6 | First live functional run (Paper 26.4, 22:01–22:17) failed several scenarios through the environment, not the plugin. Fixed-Y admin teleports put bots inside terrain on the new world: they suffocated, landed in Nether lava, drowned at 1000/1000, and mobs killed them at night (admin included). A death correctly cancels the countdown and respawns the bot, which fails the position asserts | Server log: deaths seconds after accepts (e.g. B1 Alpha drowned 3 s after `/tpaccept`); Nether scenarios stopped before `/tpa`; no exceptions | `tpToPos` uses `/spreadplayers` (safe surface within 16 blocks; Nether `under 110`), then **verifies every placement** on the moved bot (dimension, within 24 blocks, no health lost, standing still; a server refusal also fails) and throws `ENVIRONMENT: unsafe placement …` otherwise. Unexpected deaths are logged (`☠`). Paper test server set to Peaceful (your approval, 22:24) | RUN-13, RUN-14 |
| H-7 | B5/B11 cleanup never proved restoration | Spec 01H.3 | `restoreNode` re-reads `permission info` after `unset` and fails unless the node is absent again | reuses RUN-12 parser |
| H-4 | The 5-bot concurrent burst counted a cooldown refusal as a processed request (your 26.1 log: Alpha "wait 4 seconds" inside the burst) | Stress log 2026-12-15 | All bots are paced before the burst; only "Teleport request sent to" counts; refusals are reported separately | ledger tests; burst is latency-only (no gate) |
| H-8 | The H-6 placement cannot work on Folia: Folia disables `/spreadplayers` (official Folia FAQ, "What commands does Folia disable?"). The check was also negative-only (it looked for refusal text, never required a success reply), so a no-op placement near (0, 0) passed because bots spawn within 24 blocks of it | Folia 26.3 run 2026-12-16 08:51–09:02: 25+ placements with no "Spread" confirmation; no bot `/tpa` after any 1000-block, Nether or End placement; zero deaths, zero `/kill` | Platform from the server brand (`--platform=` overrides; unknown brand is an `ENVIRONMENT` error) plus a command audit printed at start (Folia: only `/spreadplayers` of the harness's commands is disabled). Paper keeps `/spreadplayers`. Folia: spectator above the target, scan the loaded columns (target first, rings to 16 blocks) for a solid non-hazard floor with two open blocks above, never under a liquid, never above y 120 in the Nether; `/tp` there; restore the game mode. A `{ x, y, z, fixture: true }` position in `config.js` is a pre-checked spot used as is. Every placement needs the server's success reply **and** a verified result (dimension, within 24 blocks, solid floor under the feet, no health lost, still). Outcomes are `placed`, `already-positioned` (verified before any command, so none is sent), `unsupported`, `failed`, `unsafe` and `timeout`; all but the first two throw `ENVIRONMENT: placement of …`. No terrain is changed. On Folia `separate()` prints the `/tps` reply as region evidence and asserts nothing about regions | RUN-14 (surface), RUN-15–18 |
| H-9 | B5 (`/back` without `yotpa.back`) proved nothing beyond a word in a reply. It ran right after B4 reconnected Epsilon, so the player had **no** `/back` destination; it never checked that the node was in effect, that the player was not OP, or that the player did not move; and it required the word "permission", which the server's own command gate does not send. Folia run 09:42:45 failed it on that word | Folia log (set 09:42:44, `/back` 09:42:45, reply not logged); `YoTPA.kt:381` checks `yotpa.back` first and replies "You don't have permission…"; `plugin.yml` gates `/back` with `permission: yotpa.back` and no `permission-message` | B5 now proves authorization by behaviour: non-OP (own `/seed` refused), a real far-away destination (its death spot), no running `/back` cooldown, effective `yotpa.back` = false from `/lp … permission check`. The refused `/back` must be a refusal (YoTPA's message or the server's command gate; cooldown, no-location, success, other text or silence all fail) and must not move the player. Its reply is always printed. After the node is restored (`finally`, re-read), the same destination must still work (`/back` lands within 5 blocks of the death spot). `--only=<name part>` runs chosen scenarios alone (unknown name → exit 1; no flag → full suite unchanged; no stress). `separate()` prints a REGION VERDICT parsed from `/tps` ("separate" only when the server locates a different region near each bot; decimals are ignored as TPS figures) | RUN-19–22 |
| H-10 | Final independent review (01I.1) of H-8/H-9: no false-PASS path found in placement or B5; two confirmed defects and three loose matches | Review 2026-12-16 | (1) `--stress --only=…` ran nothing and exited 0 → now refused (exit 1) before any bot connects. (2) `command()` accepted any success reply, so a late `/tp` reply could "confirm" the game-mode restore → a reply must name the player (`confirmsFor`; spreadplayers' reply names nobody); the restore is skipped when the mode already matches (vanilla sends no reply then). (3) B5 counted any line containing "permission" as a denial → only YoTPA's exact `errors.no-permission` text, Bukkit's default permission-message, or Brigadier's unknown-command reply count. (4) Portal and gateway blocks are never standing room. (5) `regionVerdict`: duplicate region lines count once; "same" needs a line ending in "regions: 1". Recorded, not changed (all fail safe, Paper passed 40/40 with them): 1.5 s settle after the reply, brand required on Paper, stricter floor check | RUN-16, 17, 19, 21, 22 (22/22) |

Re-checked from 01H.1 and still correct: both stress gates use the real messages; expiry waits
timeout + 2 s; throughput latency excludes cooldown waits; exit code is nonzero on any failure,
stress gate or crash (RUN-05/06). The harness tells apart request created (`MSG.SENT`), cooldown
refusal (`MSG.COOLDOWN`), acceptance (`MSG.ACCEPTED`), and teleport completion (success message
plus position and dimension checks in `acceptAndVerify`). The rapid-fire metric still times any
reply, refusals included, which is fine for a latency-only row.

### 11.3 Permission contract: static evidence (01H.3)

| Node | Enforced by | Evidence |
|---|---|---|
| `yotpa.use` | `plugin.yml` command `permission:` (Bukkit checks it before the executor) | 4 commands declare it; no handler re-check (CLAUDE.md wording corrected) |
| `yotpa.back` | handler | `YoTPA.kt` `handleBackCommand`, first check |
| `yotpa.bypass.cooldown` | handler, at validation and when setting | `validateTeleportRequest`, `updateCooldown` |
| `yotpa.bypass.back-cooldown` | handler | skips only the cooldown block; permission and single-use history still apply (B11 asserts "no previous location") |
| `yotpa.bypass.timeout` | snapshot at request creation | `storeRequest`; affects expiry only |
| `yotpa.reload` / `.stats` / `.info` | `plugin.yml` plus handler | handler checks at the start of each command |
| `yotpa.admin` | `UpdateChecker.isAdmin` | `hasPermission("yotpa.admin") || isOp`: by documented contract, a raw OP is notified even when the node is explicitly denied |
| `yotpa.*` | `plugin.yml` children | all 9 nodes listed |

No live permission run (DEBT-04 stays open). The Paper test admin is OP by design; no `TestBot_*`
player bot holds OP on either server.

### 11.4 Folia static audit (01H.4)

Clean on every class in the folia-safety-audit checklist:
- **Cross-region entity access:** location reads happen on the owner (`teleporter.scheduler` at
  countdown start; `destination.location` read inside `destination.scheduler`; the death spot is
  saved in the player's own death event).
- **Sounds:** use the entity-emitter overload.
- **Schedulers:** entity / global-region / async on Folia, Bukkit only behind `!isFolia`.
- **Start/cancel race:** the start runs on the teleporter's scheduler, and a stale-task guard
  covers the rest.
- **Null registration and the retired callback:** both end the op.
- **Off-thread work:** the expiry sweep makes no Bukkit calls.
- **Shutdown:** `running` flag; the Folia tasks' stale guard cancels them once `ops` is cleared.

The deterministic JUnit tests (TeleportsTest 13, RequestsTest 8) cover the interleavings bots cannot
force: stale callbacks, exact-instance completion, a single dispatch, and `/back` attempt tokens.
**No Folia runtime evidence:** DEBT-03 stays open.

### 11.5 Build, artifact and CI (01I.2)

| Check | Command | Result |
|---|---|---|
| Clean build, tests forced to rerun | `JAVA_HOME=<jdk-21.0.8.9> ./gradlew clean build --rerun-tasks --no-build-cache` | exit 0; JUnit **46 / 46**, 0 skipped (Config 10, MessageFormat 6, Requests 8, Settings 2, StatsAndVersion 7, Teleports 13) |
| Offline harness | `node --test bot-test/test/runner.test.js` | **12 / 12**, 0 skipped |
| JS syntax | `node --check` on all 9 harness files | all OK |
| JAR | `build/libs/YoTPA-1.6.2.jar` | 1,947,334 B, SHA-256 `a8c44a035fce3955ccade712970bc3340e5f2cd7b274bfd5320b14b903a79970` |
| `plugin.yml` | from the JAR | version 1.6.2, api-version 1.21, folia-supported true, main `com.relaxlikes.yoTPA.YoTPA` |
| Bytecode | class major versions | 42 plugin classes at 65 (Java 21); 14 relocated bStats classes at 52 |
| Shading | entry scan | Kotlin stdlib 1,033 entries; bStats only under `com/relaxlikes/yotpa/lib/bstats/` (0 under `org/bstats/`); Adventure 0 |
| Resources | entry scan | `plugin.yml`, `config.yml`, `messages.yml` present |
| GitHub Actions CI | public API | `CI` succeeded on push at `1980537`, `378ad61`, `c975443` |
| Release workflow | public API + local dry run | last real run: `v1.6.2` at `55d67db` (before Phase 1 changed the workflow). Dry run of the version-match and changelog-extraction steps passes for 1.6.2. Publication itself is unexercised |

### 11.6 Independent review (01I.1)

A separate reviewer read this phase's harness diff (§11.2) against the plugin source. It confirmed
one defect, H-5, which was pre-existing since Phase 1 and is now fixed. It also confirmed that pacing
covers every send expecting success, and that no paced step defeats its scenario: the cooldown
scenario's second send and the second `/back` in B10/B11 are deliberately unpaced. Two
lower-confidence points were adopted. `requireNoExplicitNode` now returns "absent" only with
positive proof (the LuckPerms listing header or its "no permissions set" line), and it matches the
name case-insensitively. Remaining notes, not changed:
- Forgetting the cooldown flags gives false FAILs, never false PASSes.
- A `--stress`-only run that starts while bots are still on a cooldown from a previous run can
  report refusals in the latency-only burst.
- The rapid-fire row also times cooldown refusals (latency-only). Production code did not change in this
phase. Phase 1's production review (§8) and its 9 mutation kills still apply, because no production
file changed since `b3cc210`.

### 11.7 Verification debt reconciliation

| Debt | Findings | Previous | New evidence | Current | Remaining limitation | Blocks full verification | Next action |
|---|---|---|---|---|---|---|---|
| DEBT-01 Mineflayer functional suite | F-15, F-29, F-31, F-32 | Partial (stress ran on 26.1) | Full suite 40/40, 0 skip on Paper 26.4 and Folia 26.3 at the servers' real timings (H-1…H-9) | **Closed for 26.4 / 26.3** | 1.21.x not run; F-15/F-29 specifics not exercised | No (for the tested platforms) | Run on 1.21.x before claiming it |
| DEBT-02 Paper runtime | F-05, F-06, F-08–F-11, F-13–F-15, F-18, F-20, F-24, F-30 | Partial | Paper 26.4: tpa/tpahere/accept/deny/timeout/countdown/movement cancel, `/back` (all variants), `/tpareload` (valid), `/tpastats`, `/tpainfo` live | **Partial** | Not exercised live: `/tpareload` with an invalid config, `features.*` toggles, shutdown, death during a countdown, titles (needs a client); 1.21.x | No for the tested flows | Targeted manual checks of the listed items |
| DEBT-03 Folia cross-region | F-04, F-05, F-06, F-12, F-24 | Open | Folia 26.3: full suite 40/40 incl. 1000-block TPA, cross-world TPA/TPAHERE, cross-world and post-death `/back`; no errors or thread exceptions in the server log | **Open (narrowed)** | Players ~1,400 blocks apart and in different dimensions behaved correctly, but **no region-ownership evidence was captured**: the `REGION EVIDENCE` / `REGION VERDICT` output was not provided, so distinct regions are not proven | Yes (for a cross-region claim) | Rerun `--only="Large distance"` on Folia and record the `REGION VERDICT` lines |
| DEBT-04 LuckPerms | F-32 | Open | B5 (behavioural: non-OP, real destination, no cooldown, effective node false, no move, destination intact) and B11 passed on Folia, targeted and in the full suite, and in Paper's full suite | **Closed** | — | No | — |
| DEBT-05 Stress | F-20, F-32 | Partial (26.1) | Both gates PASS, 0 errors on Paper 26.4 and Folia 26.3 (plus 26.1 earlier) | **Closed for target platforms** | 5 bots only; `/back` latency unmeasured; 1.21.x not run | No | Larger-load test only if the support claim needs it |
| DEBT-06a CI | F-35 | Open | CI succeeded on Actions at 3 pushes | **Closed** | — | No | — |
| DEBT-06b Release workflow | F-36, F-38 | Open | Local dry run of the version and changelog steps | **Open** | Publication, `softprops` pin and `workflow_dispatch` path unexercised since Phase 1 | Yes (release only) | Runs naturally on the next authorized tag; do not tag just to test |

Paper/Folia 1.21.x runtime coverage is also not established and stays a known gap. No server was
provisioned.

### 11.8 Consolidated runtime request (done: isolation confirmed, runs recorded in §11.11)

Prerequisites, all yours:
1. **Isolate both servers.** Firewall ports 25595 and 25596 to your test machine's address only,
   and confirm. Until then, remove `TestBot_Adminz` from the Paper `ops.json` or stop the server
   when you are not testing.
2. **Prove the deployed JAR.** Run `sha256sum plugins/YoTPA-1.6.2.jar` on each server and send me
   the hashes. Or approve uploading the JAR built here (`a8c44a03…`) to both test servers.
3. **Grant OP to `TestBot_Adminz` on Folia** (after isolation). The admin scenarios need it.

Then, from `bot-test`, once per server (set host/port in your local `config.js`; never commit it):

```powershell
bun run test -- --request-timeout=60 --request-cooldown=30 --back-cooldown=30
```

Send: the full log, the exit status, and the server-side `logs/latest.log` lines containing
`YoTPA`, `Exception`, `Thread` or `region` for the run window. On Folia, also send the admin's
`/tps` output while two bots stand in distinct regions (for example spawn and 10,000 blocks out),
as region-separation evidence. The suite takes far longer at these cooldowns. Expect about an hour
per server.

### 11.9 Release readiness gate (01I.4)

| Gate | Result |
|---|---|
| Deterministic regression tests | ✅ 46/46 (clean build, `--rerun-tasks --no-build-cache`, 2026-12-16) |
| Offline harness tests | ✅ 22/22; `node --check` on all harness files |
| Required live functional tests | ✅ 40/40, 0 skip on Paper 26.4 and Folia 26.3 |
| Paper runtime behaviour | ✅ Paper 26.4 (the items in DEBT-02 remain unexercised) |
| Required permission tests | ✅ B5 (behavioural) and B11 on both |
| Folia cross-region behaviour | ⚠️ functional at 1,400 blocks and across dimensions; region ownership **not proven** (DEBT-03) |
| Stress gates in the required environments | ✅ Paper 26.4, Folia 26.3 (and 26.1) |
| No unresolved critical production defect | ✅ none found; B5 was a harness defect (H-9), not a plugin one |
| Configuration and security invariants | ✅ unchanged and covered by tests |
| Build and artifact | ✅ deployed JAR `a8c44a03…` downloaded from Folia: content byte-identical (1,084 files) to today's clean build of the same source; shadow layout, Java 21 bytecode, bStats relocated, no Adventure |
| 42 findings accurately dispositioned | ✅ 18 FV / 17 FRU / 1 PF / 2 AL / 4 DEF |
| Documentation matches verified behaviour | ✅ CLAUDE.md §4 and report §5 |
| Verification debt documented | ✅ §11.7 (DEBT-02 partial, DEBT-03 open, DEBT-06b open; 1.21.x untested) |
| User changes preserved | ✅ `bot-test/config.js` untouched |
| No unauthorized Git or release operations | ✅ nothing staged, committed, pushed or tagged |

**READY FOR A RELEASE DECISION, WITH DOCUMENTED LIMITS.** No known production defect; every required
functional, permission and stress gate passed on Paper 26.4 and Folia 26.3. Before the release notes may
claim Folia *cross-region* safety, DEBT-03 needs the region evidence; without it, claim Folia 26.3 as tested
for functionality and stress only. 1.21.x stays assumed (historical pass only), and the release workflow
(DEBT-06b) is first exercised by the tag itself.

**Confirmation run (H-10), done 2026-12-16:** `--only="no permission"` 1/1 on Paper and Folia;
`--only="Large distance"` 2/2 on Paper and Folia (user output). The `REGION VERDICT` lines were not provided, so
DEBT-03 stays open.

**Proposed next version:** **1.7.0**, a minor bump. Rationale: three intentional behaviour changes
(exact-name targeting, countdown cancelled by other plugins' teleports, cooldown survives reconnect),
plus a new message key and stricter config validation. No contract is removed. Not applied.

### 11.10 Proposed release notes (draft for `RELEASE_NOTES_MODRINTH.md`, not applied)

> **YoTPA 1.7.0: Stability release.** Fixes request expiry, duplicate or ghost teleports, `/back`
> history races, all-or-nothing `/tpareload`, statistics/bStats toggles and message-formatting
> injection (full list in CHANGELOG). **Behaviour changes:** `/tpa` needs the full player name; any
> other teleport during the countdown cancels it; the request cooldown survives a reconnect.
> **Compatibility:** built for Paper 1.21.x–26.x (Java 21+). Tested this release: Paper 26.4 and
> Folia 26.3 (full bot suite and stress), stress on Paper 26.1. Paper/Folia 1.21.x: expected to work,
> not re-tested this release.

### 11.11 Live runs after isolation (2026-12-15/16)

Both runs used the deployed artifact `a8c44a03…`, built from the current source (§11.5). Bots were
run by the user; panel access was read-only except for the authorized actions in §11.1.

- **Paper 26.4, 22:26–22:46 (H-6 harness).** Stress: both gates PASS, 0 errors (Rapid 12.4 ms, Burst 13.0, Cooldown 12.5, Expiry 13.5, Throughput 26.3 avg).
  Server log: every Overworld, Nether and End placement confirmed; the only deaths were the intended
  ones (two admin `/kill`s, one PvP kill); no exceptions; B5/B11 each read the account's permissions,
  set the node, unset it and read again. **The functional PASS/FAIL list and exit status were not
  provided**, so DEBT-01/02/04 stay open on Paper.
- **Folia 26.3, 08:51–09:02 (H-6 harness).** Stress: both gates PASS, 0 errors (Rapid 45.6 ms,
  Burst 53.2, Cooldown 48.0, Expiry 50.5, Throughput 99.0 avg; recorded as measured, not compared
  with Paper, because it was a different time and network path). Server log: no exceptions and no
  warnings beyond offline mode. Request, deny, timeout, self and invalid targets, `/tpahere`, the
  admin commands, the reconnect cases, B5/B11 set and unset, the cooldown loop and the burst all
  ran. Every placement-dependent scenario stopped at placement (H-8), so **cross-world, distance,
  death and `/back`-after-death are unverified on Folia, and there is no region evidence.** DEBT-03
  stays open. Stress evidence from this run stands: placement is not used by stress.
- **Folia 26.3, 09:30–09:47 (H-8 harness, `--quick`).** Functional **39/40 PASS, 1 FAIL, 0 SKIP**
  (user output). Every placement got a server success reply (spectator, `/tp` above, `/tp` to the found
  floor, game mode restored). Overworld, 1000-block, Nether and End placements, cross-world TPA/TPAHERE,
  `/back` (origin, single-use, cross-world, concurrent, after `/kill` and PvP death, cooldown), the
  bypass node (B11) and all regression scenarios passed. No errors in the server log; `/tps` ran 18 times.
  **FAIL: B5 "BACK — no permission"**: timed out waiting for a reply containing "permission" after
  `yotpa.back false` (set 09:42:44, `/back` 09:42:45, unset and re-read 09:42:51/52). The reply text is not
  in the server log. Leading hypothesis, *unconfirmed*: the command dispatcher refuses the command
  (`plugin.yml` has `permission: yotpa.back` and no `permission-message`) before YoTPA's own
  no-permission reply, so access is denied but the wording differs. The assertion is unchanged; message
  timeouts now print the last lines received, so the next run shows the actual reply. Not yet classified
  as harness or plugin. Exit status and `REGION EVIDENCE` lines: not yet provided.
- **Next:** rerun on Folia with H-8 (`bun run test`, `config.js` port 25596), then rerun Paper once,
  because H-8 adds the success-reply and floor checks to the Paper path. Each run must report the
  PASS/FAIL/SKIP summary, the exit status and the `REGION EVIDENCE` lines. DEBT-03 closes only if
  the `/tps` output, or the console during the run, shows the two bots in different regions.
- **Final runs, 2026-12-16 (H-9 harness).** Targeted on Folia: B5 `--only="no permission"` 1/1 and B11
  `--only="bypass"` 1/1 (log 09:57–09:59 matches each step). Full `--quick` suite: **Folia 40/40, Paper 40/40, 0 fail,
  0 skip** (user output). Exit lines were not shown; with 0 failures and no crash `exitCodeFor` returns 0 (RUN-05).
  No `ERROR` or `Exception` in either server log. Not provided: the `unauthorized /back →` line (so whether the
  refusal came from YoTPA or the server's command gate is unrecorded) and the `REGION EVIDENCE`/`REGION VERDICT`
  lines (DEBT-03 stays open).
- **Artifact identity:** the Folia copy of `plugins/YoTPA-1.6.2.jar` (downloaded read-only) has SHA-256
  `a8c44a03…`; extracted, it is byte-identical to today's clean build. Paper's copy has the same size and the same
  22:00 install time.

## 12. Final Phase 1 status (2026-12-16)

**READY FOR A RELEASE DECISION, WITH DOCUMENTED LIMITS.** Baseline `dev/stability` at `b09e7de`; CI
(`ci.yml`: build, 46 JUnit tests, offline harness tests) succeeded on GitHub Actions at `5ac0e2a` and `b09e7de`.
Findings: 18 FV / 17 FRU / 1 PF / 2 AL / 4 DEF = 42 (§3). Open debt: DEBT-02 (partial: invalid-config reload,
`features.*` toggles, shutdown, death during a countdown, titles), DEBT-03 (Folia region ownership unproven),
DEBT-06b (release publication first runs on the tag), and 1.21.x not re-tested. Newly noted, pre-existing and
outside the 42: `jar` and `shadowJar` both write `build/libs/YoTPA-<v>.jar`; `clean build` yields the shadow JAR,
so the release asset is checked after publishing. Release preparation for 1.7.0: `doc/release/YoTPA-1.7.0-Release-Proposal.md`
(not applied). Phase 02 not started.
