package com.relaxlikes.yoTPA

import org.bukkit.Location
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class TeleportsTest {
    private val p = UUID.randomUUID()
    private val dest = UUID.randomUUID()

    private fun loc(x: Double) = Location(null, x, 64.0, 0.0)
    private fun op(origin: Location = loc(0.0)) = TeleportOp(dest, origin, startNanos = 0, durationNanos = 5 * NANOS_PER_SECOND)
    private fun ops() = TeleportOps(ConcurrentHashMap())
    private fun history() = BackHistory(ConcurrentHashMap())

    @Test fun `OP-01 an operation dispatches its teleport exactly once`() {
        val ops = ops()
        val op = op()
        assertTrue(ops.start(p, op))
        assertTrue(ops.beginTeleport(p, op))
        assertFalse(ops.beginTeleport(p, op))
        assertEquals(TeleportOp.Phase.TELEPORTING, op.phase)
    }

    @Test fun `OP-02 stale completion cannot remove or publish over a replacement countdown`() {
        val ops = ops()
        val history = history()
        val old = op(loc(1.0))
        ops.start(p, old)
        val replacement = op(loc(2.0))
        assertTrue(ops.start(p, replacement))                    // countdown replacement is allowed
        assertFalse(ops.beginTeleport(p, old))                    // stale task cannot dispatch
        assertEquals(TeleportOps.Outcome.STALE, ops.complete(p, old, success = true, history)) // stale: no history
        assertSame(replacement, ops[p])
        assertNull(history.peek(p))
    }

    @Test fun `OP-03 a new countdown cannot replace an in-flight teleport`() {
        val ops = ops()
        val inFlight = op()
        ops.start(p, inFlight)
        ops.beginTeleport(p, inFlight)
        assertFalse(ops.start(p, op()))
        assertSame(inFlight, ops[p])
    }

    @Test fun `OP-04 countdown cancellation never touches an in-flight teleport`() {
        val ops = ops()
        val op = op()
        ops.start(p, op)
        assertSame(op.origin, ops.countdownOrigin(p))
        ops.beginTeleport(p, op)
        assertNull(ops.countdownOrigin(p))                       // movement is no longer tracked
        assertNull(ops.cancelCountdown(p))                       // external teleport/move can't cancel ours
        assertSame(op, ops[p])
        val other = UUID.randomUUID()
        val countdown = op()
        ops.start(other, countdown)
        assertSame(countdown, ops.cancelCountdown(other))
        assertNull(ops[other])
    }

    @Test fun `OP-05 death during flight keeps death history - stale success does not overwrite it`() {
        val ops = ops()
        val history = history()
        val op = op(loc(10.0))
        ops.start(p, op)
        ops.beginTeleport(p, op)
        ops.invalidate(p)                                         // death / quit / disable
        val deathSpot = loc(99.0)
        history.save(p, deathSpot)
        assertEquals(TeleportOps.Outcome.STALE, ops.complete(p, op, success = true, history))
        assertSame(deathSpot, history.peek(p))
    }

    @Test fun `OP-06 failed teleport preserves previous history and ends the operation`() {
        val ops = ops()
        val history = history()
        val previous = loc(5.0)
        history.save(p, previous)
        val op = op(loc(6.0))
        ops.start(p, op)
        ops.beginTeleport(p, op)
        assertEquals(TeleportOps.Outcome.FAILED, ops.complete(p, op, success = false, history))
        assertSame(previous, history.peek(p))
        assertNull(ops[p])
    }

    @Test fun `OP-07 successful owned teleport publishes the origin captured at dispatch`() {
        val ops = ops()
        val history = history()
        val op = op(loc(7.0))
        ops.start(p, op)
        ops.beginTeleport(p, op)
        assertEquals(TeleportOps.Outcome.SUCCEEDED, ops.complete(p, op, success = true, history))
        assertSame(op.origin, history.peek(p))
        assertNull(ops[p])
    }

    @Test fun `OP-08 remaining time is monotonic and wrap-safe`() {
        val op = TeleportOp(dest, loc(0.0), startNanos = Long.MAX_VALUE - 5, durationNanos = 100)
        assertEquals(84, op.remainingNanos(Long.MIN_VALUE + 10))  // 16 ns elapsed across the wrap
    }

    @Test fun `BACK-01 overlapping back operations are rejected until the first completes`() {
        val history = history()
        history.save(p, loc(1.0))
        val first = assertNotNull(history.tryBegin(p))
        assertNull(history.tryBegin(p))
        history.complete(p, history.peek(p)!!, success = false, attempt = first)
        assertNotNull(history.tryBegin(p))
    }

    @Test fun `BACK-02 success consumes exactly the used record - a newer record survives`() {
        val history = history()
        val used = loc(1.0)
        history.save(p, used)
        val a = history.tryBegin(p)!!
        val newer = loc(1.0)                                      // equal coordinates, different record
        history.save(p, newer)                                    // e.g. death while /back was in flight
        history.complete(p, used, success = true, attempt = a)
        assertSame(newer, history.peek(p))
        val b = history.tryBegin(p)!!
        history.complete(p, newer, success = true, attempt = b)
        assertNull(history.peek(p))                               // single-use
    }

    @Test fun `BACK-03 failure keeps the saved location`() {
        val history = history()
        val saved = loc(3.0)
        history.save(p, saved)
        val a = history.tryBegin(p)!!
        history.complete(p, saved, success = false, attempt = a)
        assertSame(saved, history.peek(p))
    }

    @Test fun `BACK-04 session cleanup forgets location and in-flight claim`() {
        val history = history()
        history.save(p, loc(1.0))
        history.tryBegin(p)
        history.forget(p)
        assertNull(history.peek(p))
        assertNotNull(history.tryBegin(p))
    }

    @Test fun `BACK-05 a late callback from a previous session cannot release a newer back`() {
        val history = history()
        history.save(p, loc(1.0))
        val old = history.tryBegin(p)!!
        history.forget(p)                                         // quit while the first /back is in flight
        history.save(p, loc(2.0))                                 // rejoin, new record
        val current = history.tryBegin(p)!!
        history.complete(p, loc(9.0), success = false, attempt = old)   // old future completes late
        assertNull(history.tryBegin(p))                           // the newer /back still holds the slot
        history.complete(p, history.peek(p)!!, success = true, attempt = current)
        assertNotNull(history.tryBegin(p))
    }
}
