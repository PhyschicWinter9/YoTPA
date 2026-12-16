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

### Changelog v1.6.2

**Minecraft 26.3 Compatibility:**
- Verified YoTPA against the new Minecraft/Paper 26.3 ("Wilderness Bound") update
- No code changes needed — YoTPA already worked on it, this release just confirms and documents that
- Booted and tested on a real Paper 26.3 server (Java 25): the plugin loads cleanly, commands work, and nothing broke

**Server Compatibility:**
- **Fully Tested:** Paper 1.21.x – 26.2.x, Folia 1.21.x – 26.1.x, Purpur 1.21.x
- **Early Access (verified, not yet full-tested):** Paper 26.3.x — Minecraft 26.3 is brand new and Paper only has experimental/alpha builds so far (no stable release yet); YoTPA boots and runs cleanly on them, but hasn't had the full automated test pass a "Fully Tested" version gets. Folia has no 26.3 build yet either.
- **Should Work:** Pufferfish, and any Paper/Folia fork
- **Requires:** Java 21+ (1.21.x servers) / Java 25+ (26.x servers)

**Breaking Changes:**
- None. Drop-in replacement for v1.6.1 — no config or message migration needed.

**Migration from v1.6.1:**
1. Stop your server
2. Replace `YoTPA-1.6.1.jar` with `YoTPA-1.6.2.jar`
3. Start your server — existing `config.yml` and `messages.yml` are fully preserved

**Feedback & Ideas:** https://github.com/PhyschicWinter9/YoTPA/issues

---

### Changelog v1.6.1

**Folia Thread-Safety Fixes:**
- Teleport countdown now starts on the teleporter's own region thread — fixes cross-region location/title access when a plain `/tpa` is accepted
- Closed a race where moving during the exact moment a countdown started could leave it running (and teleporting) after it was cancelled
- Sounds played to the other player no longer read their location from a foreign region thread
- Message system and bStats charts hardened against cross-thread visibility issues after `/tpareload`

**Bug Fixes:**
- `/back` into a world that has since been unloaded now fails gracefully instead of erroring
- `/tpainfo` "Available RAM" now shows true headroom instead of a misleading low number
- Offline players no longer get permanently cached as "Unknown" in expiry messages
- Sound names like `Block.Note_Block.Pling` are now normalised instead of silently falling back to the default sound
- Update notification now respects the `features.sounds` toggle

**Improvements:**
- Server startup no longer waits on the update check (previously up to ~10 s on a slow network)
- JAR is ~35% smaller (1.9 MB, down from 3.0 MB) — Adventure is provided by Paper and no longer bundled
- Update notification message is now customizable/translatable via `messages.yml` (`update.available`, auto-merged into existing files)
- `yotpa.admin` (update notifications, default: OP) is now properly declared
- bStats updated to 3.1.0

**Server Compatibility:**
- **Fully Tested:** Paper 1.21.x – 26.2.x, Folia 1.21.x – 26.1.x, Purpur 1.21.x
- **Should Work:** Pufferfish, and any Paper/Folia fork
- **Requires:** Java 21+ (1.21.x servers) / Java 25+ (26.x servers)

**Breaking Changes:**
- None. Drop-in replacement for v1.6.0 — no config or message migration needed.

**Migration from v1.6.0:**
1. Stop your server
2. Replace `YoTPA-1.6.0.jar` with `YoTPA-1.6.1.jar`
3. Start your server — existing `config.yml` and `messages.yml` are fully preserved

**Feedback & Ideas:** https://github.com/PhyschicWinter9/YoTPA/issues

---

### Changelog v1.6.0

**New Features:**
- `/back` command — teleports you to your previous location after a TPA or death (single-use, location is consumed on use)
- Death location tracking — death spot saved automatically so you can `/back` after respawning to collect your items
- Configurable `/back` cooldown — `back-cooldown` in `config.yml` (default: 30s, set 0 to disable)
- Daily update notifications — plugin re-checks for new releases every 24 hours; online OPs/admins are notified once when a new version is found, completely silent if nothing changed
- Full Folia regionized-server support — auto-detected at startup, no configuration needed

**Improvements:**
- Thread-safety: post-teleport `sendMessage` and `playSound` now correctly dispatched on the player's region thread on Folia
- `TeleportData` now stores destination as `UUID` instead of a live `Player` reference — eliminates zombie references and cross-region access on Folia
- `PerformanceSettings` cached on enable/reload — no per-tick object allocation on hot paths
- Single batch task drives all Paper countdowns — O(1) scheduler overhead at any player count
- Sound objects resolved once at config load — zero registry lookups at runtime per sound play

**Bug Fixes:**
- Teleport no longer sends a false success message if another plugin cancels the teleport event
- bStats `titles_enabled` chart now reads the correct config key (`features.titles`)
- TPA requests for disconnected players now cleaned up immediately on quit instead of waiting for the expiry timer
- bStats and update checker tasks are now properly cancelled on plugin disable

**New Permissions:**
- `yotpa.back` — access to `/back` (default: everyone)
- `yotpa.bypass.back-cooldown` — skip the `/back` cooldown (default: OP)

**Server Compatibility:**
- **Fully Tested:** Paper 1.21.x – 26.1.x, Folia 1.21.x, Purpur 1.21.x
- **Should Work:** Pufferfish, and any Paper/Folia fork
- **Requires:** Java 21+ (1.21.x servers) / Java 25+ (26.1.x servers)

**Breaking Changes:**
- None. Drop-in replacement for v1.5.0.

**Migration from v1.5.0:**
1. Stop your server
2. Replace `YoTPA-1.5.0.jar` with `YoTPA-1.6.0.jar`
3. Start your server — existing `config.yml` and `messages.yml` are fully preserved

**Feedback & Ideas:** https://github.com/PhyschicWinter9/YoTPA/issues
