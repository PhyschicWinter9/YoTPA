package com.relaxlikes.yoTPA

import java.util.concurrent.atomic.AtomicBoolean

/** Immutable, validated config snapshot. Defaults mirror the bundled config.yml. */
internal data class PluginConfig(
    val requestTimeout: Int = 60,
    val requestCooldown: Int = 30,
    val teleportDelay: Int = 5,
    val backCooldown: Int = 30,
    val mode: PerformanceMode = PerformanceMode.AUTO,
    val countdownSound: String = "block.note_block.pling",
    val successSound: String = "entity.enderman.teleport",
    val cancelSound: String = "entity.villager.no",
    val requestSound: String = "entity.experience_orb.pickup",
    val statisticsEnabled: Boolean = true,
    val bstatsEnabled: Boolean = true,
    val titlesEnabled: Boolean = true,
    val soundsEnabled: Boolean = true,
)

/** A parsed candidate: invalid values are replaced by defaults AND reported in [errors]. */
internal class ConfigCheck(val config: PluginConfig, val errors: List<String>, val warnings: List<String>)

private const val MAX_SECONDS = 86_400   // one day — far above any sane value, far below overflow
private const val MAX_DELAY = 3_600

/**
 * Shared by startup and /tpareload. [get] returns the raw YAML value or null when the key is absent
 * (absent keys are normal — config.yml is never auto-merged — and fall back with a warning).
 */
internal fun parseConfig(get: (String) -> Any?): ConfigCheck {
    val errors = mutableListOf<String>()
    val warnings = mutableListOf<String>()
    val d = PluginConfig()

    fun int(key: String, default: Int, min: Int, max: Int, warnAbove: Int, warnBelow: Int = min): Int {
        val raw = get(key) ?: return default.also { warnings.add("'$key' is missing, using default $default") }
        // Whole numbers in any YAML form (5, 5.0, "5", a Long) still load as before; fractions and
        // text are errors instead of Bukkit getInt()'s silent truncation
        val whole = when (raw) {
            is Number -> raw.toDouble()
            is String -> raw.trim().toDoubleOrNull()
            else -> null
        }?.takeIf { it % 1.0 == 0.0 }
            ?: return default.also { errors.add("'$key' must be a whole number, got '$raw'") }
        if (whole < min || whole > max) return default.also { errors.add("'$key' must be between $min and $max, got $raw") }
        val v = whole.toInt()
        if (v < min || v > max) return default.also { errors.add("'$key' must be between $min and $max, got $v") }
        if (v > warnAbove) warnings.add("'$key' ($v) is very high")
        if (v < warnBelow) warnings.add("'$key' ($v) is very low")
        return v
    }

    fun bool(key: String, default: Boolean): Boolean {
        val raw = get(key) ?: return default.also { warnings.add("'$key' is missing, using default $default") }
        return (raw as? Boolean) ?: default.also { errors.add("'$key' must be true or false, got '$raw'") }
    }

    fun string(key: String, default: String): String {
        val raw = get(key) ?: return default.also { warnings.add("'$key' is missing, using default") }
        return (raw as? String)?.takeIf { it.isNotBlank() } ?: default.also { warnings.add("'$key' is empty, using default") }
    }

    val modeRaw = get("performance.mode")
    val mode = when (modeRaw) {
        null -> d.mode
        else -> PerformanceMode.parse(modeRaw.toString()) ?: d.mode.also {
            errors.add("Invalid performance.mode '$modeRaw'. Valid: ${PerformanceMode.entries.joinToString()}")
        }
    }

    val config = PluginConfig(
        requestTimeout = int("request-timeout", d.requestTimeout, 0, MAX_SECONDS, warnAbove = 300, warnBelow = 10),
        requestCooldown = int("request-cooldown", d.requestCooldown, 0, MAX_SECONDS, warnAbove = 180),
        teleportDelay = int("teleport-delay", d.teleportDelay, 1, MAX_DELAY, warnAbove = 30),
        backCooldown = int("back-cooldown", d.backCooldown, 0, MAX_SECONDS, warnAbove = 300),
        mode = mode,
        countdownSound = string("sounds.countdown", d.countdownSound),
        successSound = string("sounds.success", d.successSound),
        cancelSound = string("sounds.cancel", d.cancelSound),
        requestSound = string("sounds.request", d.requestSound),
        statisticsEnabled = bool("features.statistics", d.statisticsEnabled),
        bstatsEnabled = bool("features.bstats", d.bstatsEnabled),
        titlesEnabled = bool("features.titles", d.titlesEnabled),
        soundsEnabled = bool("features.sounds", d.soundsEnabled),
    )
    return ConfigCheck(config, errors, warnings)
}

internal sealed interface ReloadResult<out T> {
    data object Busy : ReloadResult<Nothing>
    class LoadFailed(val error: Exception) : ReloadResult<Nothing>
    class Rejected<T>(val candidate: T, val errors: List<String>) : ReloadResult<T>
    class Applied<T>(val candidate: T) : ReloadResult<T>
}

/**
 * Stage → validate → publish. Nothing is published unless the whole candidate is valid, and a
 * second reload while one is running is refused (non-blocking — safe on any Folia region thread).
 */
internal class ReloadGate {
    private val busy = AtomicBoolean(false)

    fun <T> reload(stage: () -> T, errorsOf: (T) -> List<String>, publish: (T) -> Unit): ReloadResult<T> {
        if (!busy.compareAndSet(false, true)) return ReloadResult.Busy
        try {
            val candidate = try { stage() } catch (e: Exception) { return ReloadResult.LoadFailed(e) }
            val errors = errorsOf(candidate)
            if (errors.isNotEmpty()) return ReloadResult.Rejected(candidate, errors)
            publish(candidate)
            return ReloadResult.Applied(candidate)
        } finally {
            busy.set(false)
        }
    }
}
