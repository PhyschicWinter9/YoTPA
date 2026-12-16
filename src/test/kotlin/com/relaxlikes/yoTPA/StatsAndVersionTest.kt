package com.relaxlikes.yoTPA

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class StatsAndVersionTest {

    @Test fun `VER-01 numeric components compare numerically`() {
        assertTrue(isNewerVersion("1.6.10", "1.6.2"))
        assertTrue(isNewerVersion("v1.7.0", "1.6.2"))
        assertFalse(isNewerVersion("1.6.2", "1.6.2"))
        assertFalse(isNewerVersion("1.6.1", "1.6.2"))
        assertFalse(isNewerVersion("1.6", "1.6.0"))      // missing segment = 0
    }

    @Test fun `VER-02 a prerelease is older than its release and newer than the previous release`() {
        assertFalse(isNewerVersion("1.7.0-beta", "1.7.0"))
        assertTrue(isNewerVersion("1.7.0", "1.7.0-beta"))
        assertTrue(isNewerVersion("1.7.0-beta", "1.6.2"))
        assertTrue(isNewerVersion("1.7.0-beta.2", "1.7.0-beta.1"))
        assertTrue(isNewerVersion("1.7.0-rc.1", "1.7.0-beta.9"))
        assertTrue(isNewerVersion("1.7.0-beta.10", "1.7.0-beta.9"))   // numeric identifiers numerically
    }

    @Test fun `VER-03 build metadata is ignored`() {
        assertFalse(isNewerVersion("1.6.2+build.7", "1.6.2"))
    }

    @Test fun `VER-04 malformed versions are never reported as newer`() {
        listOf("", "latest", "1.x.0", "1..2", "-1.0.0", "1.6.2-", "99999999999999999999.0.0").forEach {
            assertFalse(isNewerVersion(it, "1.6.2"), it)
        }
        assertFalse(isNewerVersion("1.7.0", "garbage"))
    }

    @Test fun `STAT-01 daily counters roll over on the calendar date, all-time does not`() {
        var today = LocalDate.of(2026, 12, 14)
        val stats = TpaStats { today }
        stats.sent(); stats.accepted(); stats.sent()
        assertEquals(StatCounts(2, 1, 0, 0), stats.daily())
        today = today.plusDays(1)                                 // midnight passed, however late the tick
        assertEquals(StatCounts(0, 0, 0, 0), stats.daily())
        stats.denied(); stats.expired()
        assertEquals(StatCounts(0, 0, 1, 1), stats.daily())
        assertEquals(StatCounts(2, 1, 1, 1), stats.sinceStart())
    }

    @Test fun `STAT-02 a clock that jumps backwards (DST-free date change) still starts a fresh day`() {
        var today = LocalDate.of(2026, 3, 29)
        val stats = TpaStats { today }
        stats.sent()
        today = LocalDate.of(2026, 3, 28)
        assertEquals(StatCounts(0, 0, 0, 0), stats.daily())
    }

    @Test fun `STAT-03 acceptance rate is accepted over sent, 0 with no requests`() {
        val stats = TpaStats { LocalDate.of(2026, 1, 1) }
        assertEquals(0, stats.acceptanceRate())
        repeat(4) { stats.sent() }
        stats.accepted()
        assertEquals(25, stats.acceptanceRate())
    }
}
