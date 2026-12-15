package com.relaxlikes.yoTPA

import io.papermc.paper.threadedregions.scheduler.ScheduledTask
import org.bukkit.NamespacedKey
import org.bukkit.Registry
import org.bukkit.Sound
import org.bukkit.entity.Player
import org.bukkit.event.EventHandler
import org.bukkit.event.Listener
import org.bukkit.event.player.PlayerJoinEvent
import org.bukkit.plugin.java.JavaPlugin
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.TimeUnit
import java.util.logging.Level

/**
 * Checks for plugin updates by querying the GitHub Releases API.
 *
 * Behaviour:
 * - Startup: checks immediately, logs result to console, notifies OPs on join
 * - Daily: re-checks every 24 hours; notifies online OPs only when a new version
 *   is discovered — completely silent if nothing changed
 */
class UpdateChecker(
    private val plugin: JavaPlugin,
    private val currentVersion: String,
    private val githubRepo: String,
    private val messages: MessageManager,
    private val soundsEnabled: () -> Boolean   // reads the published config snapshot
) : Listener {

    @Volatile var latestVersion: String? = null
        private set

    @Volatile var updateAvailable: Boolean = false
        private set

    // Version we last alerted about — prevents re-notifying for the same release
    @Volatile private var notifiedVersion: String? = null

    private val apiUrl = "https://api.github.com/repos/$githubRepo/releases/latest"

    // Resolved once via the registry — replaces the deprecated string-based playSound overload
    private val notifySound: Sound? by lazy {
        Registry.SOUNDS.get(NamespacedKey.minecraft("block.note_block.pling"))
    }

    // Set by shutdown(): in-flight checks and queued notifications become no-ops
    @Volatile private var stopped = false

    private var periodicFoliaTask: ScheduledTask? = null
    private var periodicTaskId: Int = -1

    companion object {
        private const val CHECK_INTERVAL_HOURS = 24L
        private val CHECK_INTERVAL_TICKS = CHECK_INTERVAL_HOURS * 60 * 60 * 20
    }

    /** Run the startup check and schedule the daily re-check. */
    fun check() {
        // Never run the HTTP request on the startup thread — with 5 s connect + 5 s read
        // timeouts a slow GitHub API would stall server startup by up to ~10 s
        if (YoTPA.isFolia) {
            plugin.server.asyncScheduler.runNow(plugin) { _ -> runCheck(isStartup = true) }
        } else {
            plugin.server.scheduler.runTaskAsynchronously(plugin, Runnable { runCheck(isStartup = true) })
        }
        scheduleDailyCheck()
    }

    /** Cancel the daily task — call from onDisable(). */
    fun shutdown() {
        stopped = true
        periodicFoliaTask?.cancel()
        if (periodicTaskId != -1) {
            runCatching { plugin.server.scheduler.cancelTask(periodicTaskId) }
        }
    }

    // ─── Scheduling ───────────────────────────────────────────────────────────

    private fun scheduleDailyCheck() {
        if (YoTPA.isFolia) {
            periodicFoliaTask = plugin.server.asyncScheduler.runAtFixedRate(
                plugin,
                { _ -> runCheck(isStartup = false) },
                CHECK_INTERVAL_HOURS, CHECK_INTERVAL_HOURS, TimeUnit.HOURS
            )
        } else {
            periodicTaskId = plugin.server.scheduler.runTaskTimerAsynchronously(
                plugin,
                Runnable { runCheck(isStartup = false) },
                CHECK_INTERVAL_TICKS, CHECK_INTERVAL_TICKS
            ).taskId
        }
    }

    // ─── HTTP check ───────────────────────────────────────────────────────────

    private fun runCheck(isStartup: Boolean) {
        if (stopped) return
        try {
            val connection = URI(apiUrl).toURL().openConnection() as HttpURLConnection
            connection.apply {
                requestMethod = "GET"
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("User-Agent", "YoTPA-UpdateChecker")
                connectTimeout = 5000
                readTimeout = 5000
            }

            val tag = try {
                if (connection.responseCode != HttpURLConnection.HTTP_OK) {
                    plugin.logger.warning("Update check failed: HTTP ${connection.responseCode}")
                    return
                }
                val body = connection.inputStream.bufferedReader().use { it.readText() }
                Regex(""""tag_name"\s*:\s*"([^"]+)"""").find(body)?.groupValues?.get(1)
            } finally {
                connection.disconnect()
            }
            // Plugin disabled while the request was in flight: drop the result
            if (stopped || tag == null) return
            val display = tag.trimStart('v', 'V')

            latestVersion = display
            updateAvailable = isNewerVersion(tag, currentVersion)

            if (isStartup) {
                // Startup: always log whether an update was found or not
                if (updateAvailable) {
                    notifiedVersion = display   // the daily check must not re-announce this one
                    plugin.logger.info("════════════════════════════════════════")
                    plugin.logger.info("  Update available: v$currentVersion → v$display")
                    plugin.logger.info("  https://modrinth.com/plugin/yotpa")
                    plugin.logger.info("════════════════════════════════════════")
                } else {
                    plugin.logger.info("YoTPA is up to date (v$currentVersion)")
                }
            } else if (updateAvailable && display != notifiedVersion) {
                // Daily check: only act when a version we haven't seen before is found
                notifiedVersion = display
                plugin.logger.info("[YoTPA] New version available: v$currentVersion → v$display")
                notifyOnlineOps(display)
            }
            // Daily check + no new version = completely silent
        } catch (e: Exception) {
            // Network, malformed URL/response or scheduler-after-disable: never propagate
            plugin.logger.log(Level.WARNING, "Could not check for updates: ${e.message}")
        }
    }

    // ─── Notifications ────────────────────────────────────────────────────────

    /** Notify all currently online OPs/admins immediately when a new version is detected. */
    private fun notifyOnlineOps(latest: String) {
        if (YoTPA.isFolia) {
            plugin.server.globalRegionScheduler.run(plugin) { _ ->
                // Permission is checked at delivery, on each player's own thread
                plugin.server.onlinePlayers.forEach { player ->
                    player.scheduler.run(plugin, { _ -> notifyPlayer(player, latest) }, null)
                }
            }
        } else {
            plugin.server.scheduler.runTask(plugin, Runnable {
                plugin.server.onlinePlayers.forEach { notifyPlayer(it, latest) }
            })
        }
    }

    /** Notify a joining OP/admin if an update is already known. */
    @EventHandler
    fun onPlayerJoin(event: PlayerJoinEvent) {
        val player = event.player
        if (!isAdmin(player) || !updateAvailable) return

        val latest = latestVersion ?: return
        if (YoTPA.isFolia) {
            player.scheduler.runDelayed(plugin, { _ -> notifyPlayer(player, latest) }, null, 40L)
        } else {
            plugin.server.scheduler.runTaskLater(plugin, Runnable { notifyPlayer(player, latest) }, 40L)
        }
    }

    private fun isAdmin(player: Player) = player.hasPermission("yotpa.admin") || player.isOp

    /** Delivery-time checks: still enabled, still online, still an admin (permissions may have changed). */
    private fun notifyPlayer(player: Player, latest: String) {
        if (stopped || !player.isOnline || !isAdmin(player)) return
        player.sendMessage(messages.getUpdateAvailable(currentVersion, latest))
        if (soundsEnabled()) {
            notifySound?.let { player.playSound(player, it, 1.0f, 1.0f) }
        }
    }
}
