package com.relaxlikes.yoTPA

import org.bukkit.Location
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One teleport attempt: COUNTDOWN → TELEPORTING → removed (terminal). Not a data class —
 * reference identity is the operation identity that guards against stale tasks/callbacks.
 */
internal class TeleportOp(
    // UUID, not Player — no zombie references, no cross-region Player access on Folia
    val destinationUUID: UUID,
    /** Teleporter position captured on its own thread; movement origin and /back target. */
    val origin: Location,
    val startNanos: Long,
    val durationNanos: Long,
) {
    enum class Phase { COUNTDOWN, TELEPORTING }

    // @Volatile: countdown ticks may hop Folia region threads
    @Volatile var lastShownSecond: Int = -1
    private val dispatched = AtomicBoolean(false)

    val phase: Phase get() = if (dispatched.get()) Phase.TELEPORTING else Phase.COUNTDOWN

    fun remainingNanos(nowNanos: Long): Long = durationNanos - (nowNanos - startNanos)

    internal fun claimDispatch(): Boolean = dispatched.compareAndSet(false, true)
}

/** Current teleport operation per teleporter UUID. */
internal class TeleportOps(private val map: ConcurrentHashMap<UUID, TeleportOp>) {
    operator fun get(uuid: UUID): TeleportOp? = map[uuid]
    val size: Int get() = map.size
    fun isEmpty(): Boolean = map.isEmpty()
    val entries: MutableSet<MutableMap.MutableEntry<UUID, TeleportOp>> get() = map.entries

    /** Starts [op], replacing a running countdown. Refused (false) while a teleport is in flight. */
    fun start(uuid: UUID, op: TeleportOp): Boolean {
        var started = false
        map.compute(uuid) { _, current ->
            if (current?.phase == TeleportOp.Phase.TELEPORTING) current else op.also { started = true }
        }
        return started
    }

    /** COUNTDOWN → TELEPORTING, at most once, and only while [op] is still the current operation. */
    fun beginTeleport(uuid: UUID, op: TeleportOp): Boolean = map[uuid] === op && op.claimDispatch()

    fun isCurrent(uuid: UUID, op: TeleportOp): Boolean = map[uuid] === op

    enum class Outcome { STALE, FAILED, SUCCEEDED }

    /** Ends [op] if it is still current. True = caller owned it and may give terminal feedback. */
    fun end(uuid: UUID, op: TeleportOp): Boolean = map.remove(uuid, op)

    /**
     * Terminal step after the teleport call. Only a current op that SUCCEEDED publishes its origin
     * as /back history; a stale op (replaced, quit, death, disable) changes nothing.
     */
    fun complete(uuid: UUID, op: TeleportOp, success: Boolean, history: BackHistory): Outcome {
        if (!end(uuid, op)) return Outcome.STALE
        if (!success) return Outcome.FAILED
        history.save(uuid, op.origin)
        return Outcome.SUCCEEDED
    }

    /** Movement / external teleport: cancels a countdown, never an in-flight teleport. */
    fun cancelCountdown(uuid: UUID): TeleportOp? {
        val current = map[uuid] ?: return null
        return if (current.phase == TeleportOp.Phase.COUNTDOWN && map.remove(uuid, current)) current else null
    }

    /** Quit / death / disable: whatever is running becomes stale; a later completion changes nothing. */
    fun invalidate(uuid: UUID): TeleportOp? = map.remove(uuid)

    /** O(1), allocation-free — called on every position change by the move listener. */
    fun countdownOrigin(uuid: UUID): Location? = map[uuid]?.takeIf { it.phase == TeleportOp.Phase.COUNTDOWN }?.origin

    fun clear() = map.clear()
}

/** Session-local, single-use /back locations plus a per-player in-flight guard. */
internal class BackHistory(private val locations: ConcurrentHashMap<UUID, Location>) {
    // One token per /back attempt: a late callback from an earlier attempt (e.g. before a
    // quit + rejoin) can only release its own claim, never a newer one.
    private val inFlight = ConcurrentHashMap<UUID, Any>()

    fun save(uuid: UUID, location: Location) { locations[uuid] = location }
    fun peek(uuid: UUID): Location? = locations[uuid]
    fun has(uuid: UUID): Boolean = locations.containsKey(uuid)

    /** Drops [location] only if it is still the saved record (e.g. its world was unloaded). */
    fun discard(uuid: UUID, location: Location) {
        locations.computeIfPresent(uuid) { _, current -> if (current === location) null else current }
    }

    /** Claims the player's single /back slot; returns this attempt's token, or null while another is in flight. */
    fun tryBegin(uuid: UUID): Any? {
        val token = Any()
        return if (inFlight.putIfAbsent(uuid, token) == null) token else null
    }

    /** Ends a /back. Success consumes exactly [used] — a newer record (e.g. a death) survives. */
    fun complete(uuid: UUID, used: Location, success: Boolean, attempt: Any) {
        if (success) discard(uuid, used)
        inFlight.remove(uuid, attempt)
    }

    fun forget(uuid: UUID) {
        locations.remove(uuid)
        inFlight.remove(uuid)
    }

    fun clear() {
        locations.clear()
        inFlight.clear()
    }
}
