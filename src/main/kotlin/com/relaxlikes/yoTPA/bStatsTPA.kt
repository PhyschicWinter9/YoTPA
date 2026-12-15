package com.relaxlikes.yoTPA

import org.bstats.bukkit.Metrics
import org.bstats.charts.MultiLineChart
import org.bstats.charts.SimplePie
import java.time.LocalDate

/**
 * bStats telemetry (features.bstats) plus the local /tpastats counters (features.statistics).
 * The two toggles are independent. bStats is decided once at enable: Metrics has no live
 * on/off, so changing features.bstats needs a restart. The global bStats opt-out
 * (plugins/bStats/config.yml) is honoured by Metrics itself.
 */
class BStatsTPA(private val plugin: YoTPA) {

    internal val stats = TpaStats { LocalDate.now() }   // server-local calendar day
    private var metrics: Metrics? = null

    fun initialize() {
        if (!plugin.currentBstatsEnabled) {
            plugin.logger.info("bStats metrics disabled (features.bstats: false)")
            return
        }
        val m = Metrics(plugin, 25926)
        metrics = m
        setupConfigCharts(m)
        // Request charts only report local statistics when they are being collected
        if (plugin.currentStatisticsEnabled) setupRequestCharts(m)
        plugin.logger.info("bStats metrics initialized for YoTPA")
    }

    private fun setupConfigCharts(metrics: Metrics) {
        // Chart suppliers run on bStats' own submission threads — read the plugin's
        // published config snapshot, never the (non-thread-safe) FileConfiguration.
        metrics.addCustomChart(SimplePie("teleport_delay") { plugin.currentTeleportDelay.toString() })

        metrics.addCustomChart(SimplePie("titles_enabled") {
            if (plugin.currentTitlesEnabled) "Enabled" else "Disabled"
        })

        metrics.addCustomChart(SimplePie("request_timeout") {
            when (plugin.currentRequestTimeout) {
                in 0..30 -> "0-30 seconds"
                in 31..60 -> "31-60 seconds"
                in 61..120 -> "61-120 seconds"
                else -> "120+ seconds"
            }
        })

        metrics.addCustomChart(SimplePie("request_cooldown") {
            when (plugin.currentRequestCooldown) {
                in 0..15 -> "0-15 seconds"
                in 16..30 -> "16-30 seconds"
                in 31..60 -> "31-60 seconds"
                else -> "60+ seconds"
            }
        })
    }

    private fun setupRequestCharts(metrics: Metrics) {
        // Legacy chart IDs kept so historical bStats data stays continuous.
        // "teleport_requests" = counts since server start (not persisted across restarts).
        metrics.addCustomChart(MultiLineChart("teleport_requests") {
            val s = stats.sinceStart()
            mapOf("Sent" to s.sent, "Accepted" to s.accepted, "Denied" to s.denied, "Expired" to s.expired)
        })

        metrics.addCustomChart(MultiLineChart("daily_teleport_requests") {
            val s = stats.daily()
            mapOf("Daily Sent" to s.sent, "Daily Accepted" to s.accepted, "Daily Denied" to s.denied, "Daily Expired" to s.expired)
        })

        // Legacy ID "success_rate": it has always measured request ACCEPTANCE (accepted / sent),
        // not teleport success. Kept as-is so the external chart is not silently redefined.
        metrics.addCustomChart(SimplePie("success_rate") {
            if (stats.sinceStart().sent == 0) "No Requests"
            else when (stats.acceptanceRate()) {
                in 0..25 -> "0-25%"
                in 26..50 -> "26-50%"
                in 51..75 -> "51-75%"
                else -> "76-100%"
            }
        })
    }

    // Counters only move while features.statistics is on (read live from the config snapshot)
    fun incrementRequestSent() { if (plugin.currentStatisticsEnabled) stats.sent() }
    fun incrementRequestAccepted() { if (plugin.currentStatisticsEnabled) stats.accepted() }
    fun incrementRequestDenied() { if (plugin.currentStatisticsEnabled) stats.denied() }
    fun incrementRequestExpired() { if (plugin.currentStatisticsEnabled) stats.expired() }

    fun shutdown() {
        metrics?.shutdown()
        metrics = null
    }
}
