package com.relaxlikes.yoTPA

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class ConfigTest {
    private fun parse(vararg pairs: Pair<String, Any?>) = parseConfig(mapOf(*pairs)::get)

    private val valid = arrayOf(
        "request-timeout" to 60, "request-cooldown" to 30, "teleport-delay" to 5, "back-cooldown" to 30,
        "performance.mode" to "AUTO",
        "sounds.countdown" to "block.note_block.pling", "sounds.success" to "entity.enderman.teleport",
        "sounds.cancel" to "entity.villager.no", "sounds.request" to "entity.experience_orb.pickup",
        "features.statistics" to true, "features.bstats" to true, "features.titles" to true, "features.sounds" to true,
    )

    @Test fun `CFG-01 complete valid config has no errors or warnings`() {
        val check = parse(*valid)
        assertTrue(check.errors.isEmpty(), check.errors.toString())
        assertTrue(check.warnings.isEmpty(), check.warnings.toString())
        assertEquals(PluginConfig(), check.config)
    }

    @Test fun `CFG-02 missing keys fall back to documented defaults with a warning`() {
        val check = parse()
        assertTrue(check.errors.isEmpty())
        assertEquals(PluginConfig(), check.config)
        assertTrue(check.warnings.any { "request-timeout" in it })
    }

    @Test fun `CFG-03 wrong types are errors and never published as garbage`() {
        val check = parse(*valid, "request-timeout" to "sixty", "teleport-delay" to 2.5, "features.sounds" to "yes")
        assertEquals(3, check.errors.size, check.errors.toString())
        assertEquals(60, check.config.requestTimeout)     // startup fallback is the default, not the bad value
        assertEquals(5, check.config.teleportDelay)
        assertTrue(check.config.soundsEnabled)
    }

    @Test fun `CFG-04 negative, zero-delay and oversized values are rejected`() {
        val check = parse(*valid, "request-timeout" to -1, "teleport-delay" to 0, "back-cooldown" to 3_000_000_000L,
            "request-cooldown" to 999_999)
        assertEquals(4, check.errors.size, check.errors.toString())
    }

    @Test fun `CFG-05 documented zero semantics stay valid`() {
        val check = parse(*valid, "back-cooldown" to 0, "request-cooldown" to 0)
        assertTrue(check.errors.isEmpty(), check.errors.toString())
        assertEquals(0, check.config.backCooldown)
    }

    @Test fun `CFG-06 performance mode is case-insensitive and invalid names are errors`() {
        assertEquals(PerformanceMode.LIGHT, parse(*valid, "performance.mode" to "light").config.mode)
        val bad = parse(*valid, "performance.mode" to "TURBO")
        assertEquals(1, bad.errors.size)
        assertEquals(PerformanceMode.AUTO, bad.config.mode)
    }

    @Test fun `CFG-07 feature toggles are read independently`() {
        val c = parse(*valid, "features.bstats" to false, "features.statistics" to false).config
        assertFalse(c.bstatsEnabled)
        assertFalse(c.statisticsEnabled)
        assertTrue(c.titlesEnabled)
    }

    @Test fun `RLD-01 invalid candidate is never published and the reason reaches the caller`() {
        val published = mutableListOf<Int>()
        val gate = ReloadGate()
        val rejected = gate.reload({ 7 }, { listOf("bad") }, published::add)
        assertIs<ReloadResult.Rejected<Int>>(rejected)
        assertEquals(listOf("bad"), rejected.errors)
        val failed = gate.reload<Int>({ error("YAML broken") }, { emptyList() }, published::add)
        assertIs<ReloadResult.LoadFailed>(failed)
        assertEquals("YAML broken", failed.error.message)
        assertTrue(published.isEmpty())
        assertIs<ReloadResult.Applied<Int>>(gate.reload({ 8 }, { emptyList() }, published::add))
        assertEquals(listOf(8), published)
    }

    @Test fun `RLD-02 concurrent reloads are refused instead of interleaving`() {
        val gate = ReloadGate()
        var inner: ReloadResult<Int>? = null
        gate.reload({ inner = gate.reload({ 1 }, { emptyList() }) {}; 2 }, { emptyList() }) {}
        assertEquals(ReloadResult.Busy, inner)
        assertIs<ReloadResult.Applied<Int>>(gate.reload({ 3 }, { emptyList() }) {})   // gate released afterwards
    }

    @Test fun `CFG-08 whole numbers written as 5_0 or quoted still load, fractions and huge values do not`() {
        val check = parse(*valid, "teleport-delay" to 5.0, "request-timeout" to "90", "back-cooldown" to 10L)
        assertTrue(check.errors.isEmpty(), check.errors.toString())
        assertEquals(5, check.config.teleportDelay)
        assertEquals(90, check.config.requestTimeout)
        assertEquals(10, check.config.backCooldown)
        val bad = parse(*valid, "teleport-delay" to 2.5, "request-timeout" to 3_000_000_000L)
        assertEquals(2, bad.errors.size)
        assertTrue(bad.errors.any { "between" in it && "request-timeout" in it }, bad.errors.toString())
    }
}
