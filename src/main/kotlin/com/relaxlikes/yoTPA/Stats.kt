package com.relaxlikes.yoTPA

import java.time.LocalDate
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

internal data class StatCounts(val sent: Int, val accepted: Int, val denied: Int, val expired: Int)

private val SEMVER = Regex("""^v?(0|[1-9]\d{0,8})(?:\.(0|[1-9]\d{0,8}))?(?:\.(0|[1-9]\d{0,8}))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$""")

/**
 * SemVer precedence for release tags (leading "v", missing minor/patch = 0, build metadata ignored).
 * A prerelease sorts before its release. Anything malformed is never "newer" — a bad tag can't nag admins.
 */
internal fun isNewerVersion(candidate: String, current: String): Boolean {
    val c = SEMVER.matchEntire(candidate.trim()) ?: return false
    val r = SEMVER.matchEntire(current.trim()) ?: return false
    for (i in 1..3) {
        val cv = c.groupValues[i].ifEmpty { "0" }.toInt()
        val rv = r.groupValues[i].ifEmpty { "0" }.toInt()
        if (cv != rv) return cv > rv
    }
    val cp = c.groupValues[4]
    val rp = r.groupValues[4]
    if (cp.isEmpty() || rp.isEmpty()) return cp.isEmpty() && rp.isNotEmpty()   // release > prerelease
    val ci = cp.split('.')
    val ri = rp.split('.')
    for (i in 0 until minOf(ci.size, ri.size)) {
        val a = ci[i].toLongOrNull()
        val b = ri[i].toLongOrNull()
        val cmp = when {
            a != null && b != null -> a.compareTo(b)
            a != null -> -1          // numeric identifiers sort before alphanumeric ones
            b != null -> 1
            else -> ci[i].compareTo(ri[i])
        }
        if (cmp != 0) return cmp > 0
    }
    return ci.size > ri.size
}

/**
 * Request counters for /tpastats. Process-lifetime only (no persistence): "since start" resets on
 * restart. The daily bucket is keyed by the server-local calendar date and rolls over lazily on the
 * first use after the date changes — no timer, so lag, sleep or DST cannot make it drift.
 * shortcut: an increment racing the exact rollover may land in the old day, fine for a status display.
 */
internal class TpaStats(private val today: () -> LocalDate) {
    private class Bucket(val date: LocalDate?) {
        val sent = AtomicInteger()
        val accepted = AtomicInteger()
        val denied = AtomicInteger()
        val expired = AtomicInteger()
        fun counts() = StatCounts(sent.get(), accepted.get(), denied.get(), expired.get())
    }

    private val total = Bucket(null)
    private val day = AtomicReference(Bucket(today()))

    private fun currentDay(): Bucket {
        val b = day.get()
        val now = today()
        if (b.date == now) return b
        val fresh = Bucket(now)
        return if (day.compareAndSet(b, fresh)) fresh else day.get()
    }

    fun sent() { total.sent.incrementAndGet(); currentDay().sent.incrementAndGet() }
    fun accepted() { total.accepted.incrementAndGet(); currentDay().accepted.incrementAndGet() }
    fun denied() { total.denied.incrementAndGet(); currentDay().denied.incrementAndGet() }
    fun expired() { total.expired.incrementAndGet(); currentDay().expired.incrementAndGet() }

    fun daily(): StatCounts = currentDay().counts()
    fun sinceStart(): StatCounts = total.counts()

    /** Accepted requests / sent requests, as a percentage (acceptance, not teleport success). */
    fun acceptanceRate(): Int {
        val s = total.counts()
        return if (s.sent > 0) (s.accepted.toLong() * 100 / s.sent).toInt() else 0
    }
}
