package com.relaxlikes.yoTPA

internal const val TICKS_PER_SECOND = 20L

internal enum class PerformanceMode {
    AUTO, ULTRA_LIGHT, LIGHT, BALANCED, HIGH_PERFORMANCE;

    companion object {
        /** AUTO resolution by maximum JVM heap (-Xmx), not physical RAM. */
        fun forHeap(maxHeapMb: Long): PerformanceMode = when {
            maxHeapMb <= 768 -> ULTRA_LIGHT
            maxHeapMb <= 1536 -> LIGHT
            maxHeapMb <= 3072 -> BALANCED
            else -> HIGH_PERFORMANCE
        }

        fun parse(name: String?): PerformanceMode? = entries.firstOrNull { it.name.equals(name?.trim(), ignoreCase = true) }
    }
}

/**
 * Per-mode tuning, fixed at enable (executor, map sizing and task periods are built once).
 * Units are in the names; convert only at the scheduler/executor boundary.
 */
internal data class PerformanceSettings(
    val useExecutor: Boolean,
    val executorThreads: Int,
    val countdownTicks: Long,
    val expirationSeconds: Long,
    val cleanupSeconds: Long,
    val initialCapacity: Int,
    val loadFactor: Float,
    val concurrencyLevel: Int,
    val enablePlayerCache: Boolean,
    val enableTeleportDataCache: Boolean,
    val movementThreshold: Double,
) {
    val expirationTicks: Long get() = expirationSeconds * TICKS_PER_SECOND
    val cleanupTicks: Long get() = cleanupSeconds * TICKS_PER_SECOND

    companion object {
        fun of(mode: PerformanceMode): PerformanceSettings = when (mode) {
            PerformanceMode.ULTRA_LIGHT -> PerformanceSettings(
                useExecutor = false, executorThreads = 0,
                countdownTicks = 20, expirationSeconds = 30, cleanupSeconds = 300,
                initialCapacity = 8, loadFactor = 0.75f, concurrencyLevel = 2,
                enablePlayerCache = false, enableTeleportDataCache = false, movementThreshold = 0.5
            )
            PerformanceMode.LIGHT -> PerformanceSettings(
                useExecutor = true, executorThreads = 2,
                countdownTicks = 20, expirationSeconds = 20, cleanupSeconds = 240,
                initialCapacity = 16, loadFactor = 0.75f, concurrencyLevel = 2,
                enablePlayerCache = true, enableTeleportDataCache = false, movementThreshold = 0.4
            )
            // AUTO is always resolved before this is called; mapping it to BALANCED is a safety net
            PerformanceMode.BALANCED, PerformanceMode.AUTO -> PerformanceSettings(
                useExecutor = true, executorThreads = 3,
                countdownTicks = 20, expirationSeconds = 10, cleanupSeconds = 120,
                initialCapacity = 16, loadFactor = 0.75f, concurrencyLevel = 4,
                enablePlayerCache = true, enableTeleportDataCache = true, movementThreshold = 0.3
            )
            PerformanceMode.HIGH_PERFORMANCE -> PerformanceSettings(
                useExecutor = true, executorThreads = 4,
                countdownTicks = 5, expirationSeconds = 5, cleanupSeconds = 60,
                initialCapacity = 32, loadFactor = 0.75f, concurrencyLevel = 8,
                enablePlayerCache = true, enableTeleportDataCache = true, movementThreshold = 0.25
            )
        }
    }
}
