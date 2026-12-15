package com.relaxlikes.yoTPA

import com.relaxlikes.yoTPA.PerformanceMode.BALANCED
import com.relaxlikes.yoTPA.PerformanceMode.HIGH_PERFORMANCE
import com.relaxlikes.yoTPA.PerformanceMode.LIGHT
import com.relaxlikes.yoTPA.PerformanceMode.ULTRA_LIGHT
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

class SettingsTest {
    @Test fun `SET-01 maintenance intervals per mode in explicit units`() {
        val modes = listOf(ULTRA_LIGHT, LIGHT, BALANCED, HIGH_PERFORMANCE).map(PerformanceSettings::of)
        assertEquals(listOf(30L, 20L, 10L, 5L), modes.map { it.expirationSeconds })
        assertEquals(listOf(300L, 240L, 120L, 60L), modes.map { it.cleanupSeconds })
        assertEquals(listOf(20L, 20L, 20L, 5L), modes.map { it.countdownTicks })
        // Scheduler paths (ULTRA_LIGHT) convert seconds → ticks exactly once
        assertEquals(600L, modes[0].expirationTicks)
        assertEquals(6000L, modes[0].cleanupTicks)
        assertFalse(modes[0].useExecutor)
    }

    @Test fun `SET-02 AUTO selection thresholds by max heap`() {
        assertEquals(ULTRA_LIGHT, PerformanceMode.forHeap(768))
        assertEquals(LIGHT, PerformanceMode.forHeap(769))
        assertEquals(LIGHT, PerformanceMode.forHeap(1536))
        assertEquals(BALANCED, PerformanceMode.forHeap(1537))
        assertEquals(BALANCED, PerformanceMode.forHeap(3072))
        assertEquals(HIGH_PERFORMANCE, PerformanceMode.forHeap(3073))
    }
}
