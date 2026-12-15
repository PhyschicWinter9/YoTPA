package com.relaxlikes.yoTPA

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

// Bukkit-free request lifecycle. All times are System.nanoTime() values: elapsed time is
// measured monotonically (immune to wall-clock jumps) and compared by subtraction (wrap-safe).

/**
 * A pending teleport request. Deliberately NOT a data class: identity is the request's
 * identity, so a stale expiry can never remove a replacement with identical fields.
 */
internal class TpaRequest(
    val requesterUUID: UUID,
    val targetUUID: UUID,
    val createdNanos: Long,
    val isHereRequest: Boolean,
    // Captured on the command thread at creation so the off-thread sweep needs no Bukkit call
    val bypassTimeout: Boolean,
) {
    /** Valid through exactly [timeoutSeconds]; expired strictly after. */
    fun isExpired(nowNanos: Long, timeoutSeconds: Int): Boolean =
        !bypassTimeout && nowNanos - createdNanos > TimeUnit.SECONDS.toNanos(timeoutSeconds.toLong())
}

/** Outcome of claiming a target's pending request for accept/deny. */
internal sealed interface Take {
    data object None : Take
    class Live(val request: TpaRequest) : Take
    class Expired(val request: TpaRequest) : Take
}

/**
 * One pending request per target. Every terminal outcome (accept, deny, expiry, quit) goes
 * through an atomic map removal, so exactly one of them wins for a given request.
 */
internal class RequestBook(private val map: ConcurrentHashMap<UUID, TpaRequest>) {
    val size: Int get() = map.size

    /** Stores [request], replacing (and returning) any pending request for the same target. */
    fun put(request: TpaRequest): TpaRequest? = map.put(request.targetUUID, request)

    /** Claims the target's request. An expired request is claimed as an expiry, never as live. */
    fun take(target: UUID, nowNanos: Long, timeoutSeconds: Int): Take {
        val request = map.remove(target) ?: return Take.None
        return if (request.isExpired(nowNanos, timeoutSeconds)) Take.Expired(request) else Take.Live(request)
    }

    /** Pure read — safe from any thread; removal happens later via [expire]. */
    fun expiredSnapshot(nowNanos: Long, timeoutSeconds: Int): List<TpaRequest> =
        map.values.filter { it.isExpired(nowNanos, timeoutSeconds) }

    /** Removes exactly this request; false if it was already accepted, denied or replaced. */
    fun expire(request: TpaRequest): Boolean = map.remove(request.targetUUID, request)

    /** Quit cleanup: drop the player's incoming request and every request they sent. */
    fun removeInvolving(uuid: UUID) {
        map.remove(uuid)
        map.values.removeIf { it.requesterUUID == uuid }
    }

    fun clear() = map.clear()
}

/** Whole seconds still to wait (ceiling, so ≥ 1 while active), or 0 when free / disabled. */
internal fun cooldownRemainingSeconds(lastNanos: Long?, nowNanos: Long, cooldownSeconds: Int): Long {
    if (lastNanos == null || cooldownSeconds <= 0) return 0
    val remaining = TimeUnit.SECONDS.toNanos(cooldownSeconds.toLong()) - (nowNanos - lastNanos)
    return if (remaining <= 0) 0 else (remaining + NANOS_PER_SECOND - 1) / NANOS_PER_SECOND
}

internal const val NANOS_PER_SECOND = 1_000_000_000L
