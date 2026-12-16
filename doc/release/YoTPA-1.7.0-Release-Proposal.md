# YoTPA 1.7.0 — Release proposal (for approval, nothing applied)

Baseline: `dev/stability` at `b09e7de` (CI green: run 49718582679; also green at `5ac0e2a`). Production
source is unchanged since the build that passed the live suites (`a8c44a03…`).

## 1. Exact version changes

Only one place sets the version; everything else follows from it.

| File | Change | Why |
|---|---|---|
| `build.gradle.kts:8` | `const val PLUGIN_VERSION = "1.6.2"` → `"1.7.0"` | Single source of truth. `plugin.yml` gets it via `${version}`; `release.yml` requires the tag to equal it; the harness reads it for the `/tpainfo` check |
| `CHANGELOG.md` | `## [Unreleased]` → `## [Unreleased]` (left empty) + `## [1.7.0] - <release date>` with the headline in §2 above the existing entries | `release.yml` extracts the `## [1.7.0]` section as the GitHub Release body and fails without it |
| `RELEASE_NOTES_MODRINTH.md` | Prepend the §3 section | Newest section becomes the Modrinth description |
| `CLAUDE.md:15` | `**Current version**: 1.6.2` → `1.7.0` | Working-context accuracy |
| `CLAUDE.md` §8 | Add the 1.7.0 line in §4 below after the 1.6.2 entry | Same |

Not changed: `plugin.yml` (keeps `version: ${version}`), `api-version: 1.21`, `paper-api 1.21.11`
`compileOnly`, `jvmTarget`/`release` 21, Adventure `compileOnly`, bStats relocation, artifact name
`YoTPA-<version>.jar`, all commands, permissions, config and message keys. Version strings in
`src/test` are test data for the version comparator and stay. `bot-test/config.js` `currentVersion` is a
fallback in your private file; the harness reads `build.gradle.kts`, so it needs no edit.

## 2. CHANGELOG.md — inserted under `## [Unreleased]`

```markdown
## [Unreleased]

## [1.7.0] - <release date>

### 🛡️ Stability & Reliability Update

A full audit of request, countdown, `/back`, reload and threading code fixed 42 findings. No new
features and no config migration; three behaviour changes are listed under **Changed**.
```

The existing `### Changed`, `### Fixed` and `### Tested` lists stay as they are under it.

## 3. RELEASE_NOTES_MODRINTH.md — new top section

```markdown
### Changelog v1.7.0 — Stability & Reliability Update

A full stability audit of YoTPA: request handling, the teleport countdown, `/back`, `/tpareload`
and Folia threading were reviewed end to end, and every problem found was fixed. No new features
and no config changes needed.

**Behaviour Changes (please read):**
- `/tpa` and `/tpahere` now need the **full player name** (case-insensitive). `/tpa Ste` no longer
  reaches `Steve`, so a request can't go to the wrong player.
- **Any teleport during the countdown cancels it**, including other plugins' teleports (homes,
  warps) and `/back`. Only End gateways are ignored.
- The **request cooldown survives a reconnect** (no more relog bypass). The `/back` cooldown and
  saved location are still cleared when a player leaves.

**Fixes:**
- Expired requests can no longer be accepted, and a newer request can't be removed by the old one's expiry
- Teleports finish exactly once: no duplicate, ghost or overwritten teleports from late callbacks,
  deaths or disconnects; `/back` only saves a location after a teleport actually succeeded
- Dying during a countdown cancels it; countdown titles are always cleared
- `/tpareload` is all-or-nothing: config and messages are checked first, and nothing changes if they're invalid
- Invalid values at startup fall back to defaults with a clear console message
- `features.statistics` and `features.bstats` are now honoured
- Player names can no longer inject formatting or click actions into messages
- Cooldowns always show at least 1 second; timing no longer drifts with the system clock
- Update checker handles pre-release versions correctly and shuts down cleanly
- Daily statistics reset at midnight; `$` is allowed in `messages.yml`; `/tpainfo` memory figures are accurate

**Server Compatibility:**
- **Tested for this release (full automated suite: 40 scenarios incl. LuckPerms permissions, plus stress):**
  Paper 26.4, Folia 26.3
- **Expected to work (same single JAR, not re-tested for 1.7.0):** Paper and Folia 1.21.x – 26.x, Purpur and other Paper forks
- **Requires:** Java 21+ (1.21.x servers) / Java 25+ (26.x servers)

**Migration from v1.6.x:**
1. Stop your server
2. Replace `YoTPA-1.6.x.jar` with `YoTPA-1.7.0.jar`
3. Start your server. `config.yml` and `messages.yml` are kept; one new message
   (`commands.tpastats.disabled`) is added automatically. Check the console once: any invalid
   config value is now reported and replaced by its default instead of being silently misread.

**Feedback & Ideas:** https://github.com/PhyschicWinter9/YoTPA/issues

---
```

Deliberately **not** claimed: Folia cross-region verification (no region-ownership evidence, DEBT-03),
re-tested 1.21.x support, or anything about load beyond 5 players.

## 4. CLAUDE.md §8 entry

```markdown
- **1.7.0** (<release date>) — Stability & Reliability Update: 42-finding audit fixed (request
  expiry, single-completion teleports, `/back` history, all-or-nothing reload, toggles, message
  escaping, monotonic timing, SemVer update check); exact-name targeting, countdown cancelled by any
  teleport, request cooldown kept across reconnect. Full bot suite + stress on Paper 26.4 / Folia 26.3.
```

## 5. Release workflow review (`release.yml`)

- Trigger: pushing a `vX.Y.Z` tag (or manual run naming an existing tag). Inputs reach the shell only
  via `env:` and are shape-checked; actions are SHA-pinned. CI-side validated in Phase 1 (F-36, F-38).
- Gates, in order: tag shape → tag exists → tag equals `PLUGIN_VERSION` → `## [1.7.0]` section exists
  (becomes the release body; extraction stops at the next `## [` or a `---` line) → `clean build`
  (runs the 46 JUnit tests) → JAR exists → GitHub Release with the JAR attached plus GitHub's generated notes.
- **Never exercised since Phase 1 (DEBT-06b):** the `softprops/action-gh-release` pin and the
  publication step run for the first time on this tag.
- **Artifact name collision (pre-existing, not in the 42 findings):** both `jar` and `shadowJar` write
  `build/libs/YoTPA-<v>.jar`. `clean build` (used by CI and the workflow) yields the 1.9 MB shadow JAR,
  verified here and in CI, but the workflow only checks that the file exists. Check the asset after
  publishing (step 7 below).
- The update checker reads `releases/latest`, so servers are notified once the GitHub Release exists.

## 6. Required release artifacts

- `YoTPA-1.7.0.jar` (shadow JAR, ≈1.9 MB, Java 21 bytecode, `version: 1.7.0`, `folia-supported: true`,
  Kotlin stdlib bundled, bStats relocated under `com/relaxlikes/yotpa/lib/bstats`, no `net/kyori`)
- GitHub Release `v1.7.0` (body from CHANGELOG), Modrinth version (body from RELEASE_NOTES_MODRINTH.md)

## 7. Release procedure (each step needs your go-ahead)

1. Apply §1–§4 on `dev/stability`. Run `JAVA_HOME=<jdk21> ./gradlew clean build`: tests 46/46,
   `node --test bot-test/test/runner.test.js` 22/22.
2. Confirm the bumped JAR differs from the tested one only in `plugin.yml`: extract both and
   `diff -r` (expected: only `version: 1.7.0`). This keeps the live test evidence valid for the
   released bytes.
3. Commit ("release : v1.7.0") and push `dev/stability`; wait for CI green.
4. Open a PR `dev/stability` → `main`, review, merge (CLAUDE.md §7: `main` = released).
5. On the merge commit in `main`: `git tag v1.7.0 && git push origin v1.7.0`.
6. Watch the Release workflow. If the publish step fails (DEBT-06b), fix the workflow and re-run it
   manually with input `tag = v1.7.0`; never re-tag.
7. Download the release asset: size ≈1.9 MB, `jar tf` shows `kotlin/` and the relocated bStats
   classes, `plugin.yml` says `1.7.0`.
8. Modrinth (manual): upload the JAR, paste §3, loaders Paper / Folia / Purpur, game versions as
   currently listed plus 26.4 (keep 1.21.x listed as "expected to work", not as newly tested).
9. Optional: on the test servers the installed JAR is 1.6.2, so the harness's `/tpainfo` version
   scenario would fail until 1.7.0 is installed there.

## 8. Release blockers

**None hard.** Conditions and open items:

- Your approval for each step above (bump, commit, push, PR/merge, tag, Modrinth).
- DEBT-03: release notes must not claim Folia cross-region safety (they don't). Closing it needs a
  recorded `REGION VERDICT: separate`; optional for the release.
- DEBT-06b: first real run of the publish step happens on this tag (fallback in step 6).
- DEBT-02 (partial): invalid-config `/tpareload`, `features.*` toggles, shutdown, death during a
  countdown and titles were not exercised live; covered by unit tests and review only.
- Paper 26.4 is an alpha build; 1.21.x is "expected to work", not re-tested.
- Asset check (step 7) because of the `jar`/`shadowJar` name collision.
