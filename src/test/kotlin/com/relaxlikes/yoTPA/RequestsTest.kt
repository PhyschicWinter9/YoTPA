package com.relaxlikes.yoTPA

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertSame
import kotlin.test.assertTrue

class RequestsTest {
    private val a = UUID.randomUUID()
    private val b = UUID.randomUUID()
    private val t = UUID.randomUUID()
    private val sec = TimeUnit.SECONDS.toNanos(1)

    private fun req(from: UUID, at: Long = 0, bypass: Boolean = false) = TpaRequest(from, t, at, false, bypass)
    private fun book() = RequestBook(ConcurrentHashMap())

    @Test fun `REQ-01 delayed expiry of A cannot remove replacement B`() {
        val book = book()
        val reqA = req(a)
        book.put(reqA)
        val observed = book.expiredSnapshot(nowNanos = 61 * sec, timeoutSeconds = 60)
        assertEquals(listOf(reqA), observed)
        val reqB = req(b, at = 61 * sec)
        assertSame(reqA, book.put(reqB))                     // B replaces A before the sweep's removal runs
        assertFalse(book.expire(observed.single()))          // stale expiry is a no-op → no notification for B
        assertIs<Take.Live>(book.take(t, 62 * sec, 60))      // B is still acceptable
    }

    @Test fun `REQ-02 requests with identical fields are still distinct identities`() {
        val book = book()
        val first = req(a)
        val twin = req(a)
        book.put(first)
        book.put(twin)
        assertFalse(book.expire(first))
        assertTrue(book.expire(twin))
    }

    @Test fun `REQ-03 expired request cannot be accepted and is consumed as expiry`() {
        val book = book()
        book.put(req(a))
        val take = book.take(t, nowNanos = 61 * sec, timeoutSeconds = 60)
        assertIs<Take.Expired>(take)
        assertEquals(Take.None, book.take(t, 61 * sec, 60))  // exactly one terminal outcome
    }

    @Test fun `REQ-04 expiry boundary and timeout bypass`() {
        val r = req(a)
        assertFalse(r.isExpired(60 * sec, 60))               // exactly at timeout: still valid
        assertTrue(r.isExpired(60 * sec + 1, 60))
        assertFalse(req(a, bypass = true).isExpired(Long.MAX_VALUE, 60))
        val book = book()
        book.put(req(a, bypass = true))
        assertTrue(book.expiredSnapshot(1_000_000 * sec, 60).isEmpty())
        assertIs<Take.Live>(book.take(t, 1_000_000 * sec, 60))
    }

    @Test fun `REQ-05 accept and expiry race yields one terminal outcome`() {
        val book = book()
        val r = req(a)
        book.put(r)
        val swept = book.expiredSnapshot(61 * sec, 60)
        assertIs<Take.Expired>(book.take(t, 61 * sec, 60))  // command wins
        assertFalse(book.expire(swept.single()))            // sweep loses: no second notification/counter
        val r2 = req(a)
        book.put(r2)
        assertTrue(book.expire(r2))                          // sweep wins
        assertEquals(Take.None, book.take(t, 0, 60))         // command loses
    }

    @Test fun `REQ-06 quit removes incoming and outgoing requests only`() {
        val book = book()
        val other = UUID.randomUUID()
        val incoming = TpaRequest(b, a, 0, false, false)     // a is target
        val outgoing = TpaRequest(a, t, 0, true, false)      // a is requester
        val unrelated = TpaRequest(b, other, 0, false, false)
        listOf(incoming, outgoing, unrelated).forEach(book::put)
        book.removeInvolving(a)
        assertEquals(1, book.size)
        assertIs<Take.Live>(book.take(other, 0, 60))
    }

    @Test fun `CD-01 remaining cooldown is a ceiling and never silently zero while active`() {
        assertEquals(1, cooldownRemainingSeconds(0, 29 * sec + sec / 5 * 4, 30)) // 0.2 s left
        assertEquals(30, cooldownRemainingSeconds(0, 0, 30))
        assertEquals(1, cooldownRemainingSeconds(0, 30 * sec - 1, 30))
        assertEquals(0, cooldownRemainingSeconds(0, 30 * sec, 30))
        assertEquals(0, cooldownRemainingSeconds(null, 0, 30))
        assertEquals(0, cooldownRemainingSeconds(0, 0, 0))                     // zero disables
    }

    @Test fun `CD-02 monotonic arithmetic survives nanoTime wrap-around`() {
        val last = Long.MAX_VALUE - 10
        val now = Long.MIN_VALUE + 10                                           // 21 ns later, wrapped
        assertEquals(30, cooldownRemainingSeconds(last, now, 30))
        val r = TpaRequest(a, t, last, false, false)
        assertFalse(r.isExpired(now, 60))
    }
}
