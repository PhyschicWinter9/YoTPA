package com.relaxlikes.yoTPA

import net.kyori.adventure.text.Component
import net.kyori.adventure.title.Title
import org.bukkit.Bukkit
import org.bukkit.Location
import org.bukkit.NamespacedKey
import org.bukkit.Registry
import org.bukkit.Sound
import org.bukkit.command.Command
import org.bukkit.configuration.file.YamlConfiguration
import org.bukkit.command.CommandSender
import org.bukkit.entity.Player
import org.bukkit.plugin.java.JavaPlugin
import java.io.File
import java.time.Duration
import java.util.*
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.logging.Level

class YoTPA : JavaPlugin() {

    companion object {
        /** True when running on Folia (regionized multithreading server). */
        val isFolia: Boolean = try {
            Class.forName("io.papermc.paper.threadedregions.RegionizedServer")
            true
        } catch (_: ClassNotFoundException) {
            false
        }
    }

    val pluginVersion: String get() = pluginMeta.version

    // ─── Performance mode ─────────────────────────────────────────────────────

    @Volatile
    private var performanceMode: PerformanceMode = PerformanceMode.AUTO

    @Volatile
    private var detectedMode: PerformanceMode = PerformanceMode.BALANCED

    // ─── Thread-safe data structures ─────────────────────────────────────────
    // All maps are ConcurrentHashMap — safe for concurrent read/write from
    // main thread, executor workers, and Folia region threads simultaneously.

    private lateinit var requests: RequestBook
    private lateinit var cooldowns: ConcurrentHashMap<UUID, Long>  // System.nanoTime() of last request
    // Current teleport operation per teleporter; its origin doubles as the movement-cancel origin
    // (in-memory, not PDC: O(1) lookup on every PlayerMoveEvent, no cross-restart pollution)
    private lateinit var ops: TeleportOps
    private lateinit var playerNameCache: ConcurrentHashMap<UUID, String>
    private lateinit var history: BackHistory                                  // /back destinations
    private lateinit var backCooldowns: ConcurrentHashMap<UUID, Long>          // /back use, System.nanoTime()

    // False before enable completes and from the start of disable: late async callbacks bail out
    @Volatile
    private var running = false

    // ─── Configuration (one immutable snapshot, swapped atomically) ─────────────
    // Written by startup and /tpareload, read from any thread (commands, Folia regions,
    // executor sweep, bStats). Sounds are resolved from the registry once per snapshot so
    // playSound() needs zero registry lookups.

    private class Live(
        val cfg: PluginConfig,
        val countdownSound: Sound?,
        val successSound: Sound?,
        val cancelSound: Sound?,
        val requestSound: Sound?,
    )

    @Volatile
    private var live = Live(PluginConfig(), null, null, null, null)

    private val requestTimeout get() = live.cfg.requestTimeout
    private val requestCooldown get() = live.cfg.requestCooldown
    private val teleportDelay get() = live.cfg.teleportDelay
    private val backCooldown get() = live.cfg.backCooldown
    private val soundsEnabled get() = live.cfg.soundsEnabled
    private val titlesEnabled get() = live.cfg.titlesEnabled
    private val countdownSound get() = live.countdownSound
    private val successSound get() = live.successSound
    private val cancelSound get() = live.cancelSound
    private val requestSound get() = live.requestSound

    private val reloadGate = ReloadGate()

    // Cached performance settings — written only from main thread, read from any thread
    @Volatile
    private var cachedSettings: PerformanceSettings? = null
    private inline val settings: PerformanceSettings get() = cachedSettings ?: PerformanceSettings.of(detectedMode)

    // Paper batch countdown task (single repeating task for all active countdowns)
    private var paperBatchTaskId: Int = -1

    // Background executor (null in ULTRA_LIGHT mode)
    private var executor: ScheduledExecutorService? = null

    // Monotonic counter for worker thread names — avoids the racy Thread.activeCount()
    private val workerThreadCounter = AtomicInteger(0)

    private lateinit var bStats: BStatsTPA
    private lateinit var messageManager: MessageManager
    private lateinit var updateChecker: UpdateChecker

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    override fun onEnable() {
        saveDefaultConfig()
        loadStartupConfig()

        detectAndApplyPerformanceMode()
        cachedSettings = PerformanceSettings.of(detectedMode)

        initializeDataStructures()
        initializeExecutor()

        messageManager = MessageManager(this)
        messageManager.initialize()

        bStats = BStatsTPA(this)
        bStats.initialize()

        updateChecker = UpdateChecker(this, pluginVersion, "PhyschicWinter9/YoTPA", messageManager) { soundsEnabled }
        updateChecker.check()

        registerCommands()
        // PlayerMoveListener reads the threshold from the performance settings fixed at enable
        server.pluginManager.registerEvents(PlayerMoveListener(plugin = this), this)
        server.pluginManager.registerEvents(updateChecker, this)

        startMaintenanceTasks()

        // Paper: one batch task drives all active countdowns — O(1) scheduler overhead
        // Folia: per-entity tasks are started in startTeleportCountdown instead
        if (!isFolia) startPaperBatchTask()

        logger.info("═══════════════════════════════════════")
        logger.info("YoTPA Developer: PhyschicWinter9 & VIBEs Coding XD")
        logger.info("YoTPA Version: $pluginVersion")
        logger.info("Performance Mode: ${detectedMode.name}")
        logger.info("Optimization Level: ${getOptimizationLevel()}")
        logger.info("═══════════════════════════════════════")
        running = true
    }

    override fun onDisable() {
        running = false
        // Folia countdown tasks need no handle: once ops is cleared their stale-task guard cancels them
        if (!isFolia && paperBatchTaskId != -1) {
            runCatching { Bukkit.getScheduler().cancelTask(paperBatchTaskId) }
        }

        // Worker jobs are idempotent sweeps — stop them now instead of blocking shutdown for seconds
        executor?.let { exec ->
            exec.shutdownNow()
            try {
                if (!exec.awaitTermination(1, TimeUnit.SECONDS)) logger.warning("Worker threads still stopping")
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }

        // isInitialized guards: onDisable also runs after a failed or partial onEnable
        if (::bStats.isInitialized) bStats.shutdown()
        if (::updateChecker.isInitialized) updateChecker.shutdown()
        if (::ops.isInitialized) clearAllData()

        logger.info("YoTPA plugin has been disabled!")
    }

    /** Called by PlayerMoveListener on every position change — O(1), null unless a countdown runs. */
    fun getCountdownOrigin(player: Player): Location? = ops.countdownOrigin(player.uniqueId)

    // ─── Performance mode detection ───────────────────────────────────────────

    /** Startup only: the effective mode is fixed for the process lifetime (executor, maps, task periods). */
    private fun detectAndApplyPerformanceMode() {
        performanceMode = live.cfg.mode
        detectedMode = resolveMode(performanceMode)
        logger.info("Performance mode: $performanceMode (detected: $detectedMode)")
    }

    private fun resolveMode(requested: PerformanceMode): PerformanceMode =
        if (requested == PerformanceMode.AUTO) PerformanceMode.forHeap(getMaxMemoryMB()) else requested

    private fun initializeDataStructures() {
        val s = settings

        requests = RequestBook(ConcurrentHashMap(s.initialCapacity, s.loadFactor, s.concurrencyLevel))
        cooldowns = ConcurrentHashMap(s.initialCapacity * 2, s.loadFactor, s.concurrencyLevel)
        history = BackHistory(ConcurrentHashMap(s.initialCapacity, s.loadFactor, s.concurrencyLevel))
        backCooldowns = ConcurrentHashMap(s.initialCapacity * 2, s.loadFactor, s.concurrencyLevel)

        ops = TeleportOps(
            if (s.enableTeleportDataCache) ConcurrentHashMap(s.initialCapacity, s.loadFactor, s.concurrencyLevel)
            else ConcurrentHashMap(4, 0.75f, 1)
        )

        playerNameCache = if (s.enablePlayerCache)
            ConcurrentHashMap(s.initialCapacity * 2, s.loadFactor, s.concurrencyLevel)
        else
            ConcurrentHashMap(4, 0.75f, 1)
    }

    private fun initializeExecutor() {
        val s = settings
        if (s.useExecutor) {
            executor = Executors.newScheduledThreadPool(s.executorThreads) { runnable ->
                Thread(runnable, "YoTPA-Worker-${workerThreadCounter.incrementAndGet()}").apply {
                    isDaemon = true
                    priority = Thread.NORM_PRIORITY
                }
            }
        }
    }

    /** Read by PlayerMoveListener on every event — volatile read, no lock. */
    fun getMovementThreshold(): Double = settings.movementThreshold

    // Read-only views of the cached config values for BStatsTPA's chart callbacks —
    // bStats invokes suppliers from its own submission threads, where touching the
    // (non-thread-safe) FileConfiguration could race with /tpareload.
    val currentTeleportDelay: Int get() = teleportDelay
    val currentRequestTimeout: Int get() = requestTimeout
    val currentRequestCooldown: Int get() = requestCooldown
    val currentTitlesEnabled: Boolean get() = titlesEnabled
    val currentStatisticsEnabled: Boolean get() = live.cfg.statisticsEnabled
    val currentBstatsEnabled: Boolean get() = live.cfg.bstatsEnabled

    /**
     * Death (player's own thread): any pre-death countdown or in-flight teleport becomes stale —
     * a late completion can no longer publish over the death spot — then the death spot is saved.
     */
    fun handleDeath(player: Player) {
        if (ops.invalidate(player.uniqueId) != null) endTitle(player)
        history.save(player.uniqueId, player.location.clone())
    }

    /**
     * Send the "death location saved, use /back" notification after respawn.
     * Only sent if the player actually has a saved death location.
     */
    fun sendDeathBackNotification(player: Player) {
        if (history.has(player.uniqueId)) {
            sendMessage(player, messageManager.getBackDeathSaved())
        }
    }

    // ─── Commands ─────────────────────────────────────────────────────────────

    override fun onCommand(sender: CommandSender, command: Command, label: String, args: Array<out String>): Boolean {
        if (sender !is Player) {
            sendMessage(sender, messageManager.getPlayerOnly())
            return true
        }

        return when (command.name.lowercase()) {
            "tpa" -> {
                handleTpaCommand(sender, args); true
            }

            "tpaccept" -> {
                handleTpAcceptCommand(sender); true
            }

            "tpadeny" -> {
                handleTpDenyCommand(sender); true
            }

            "tpahere" -> {
                handleTpaHereCommand(sender, args); true
            }

            "tpareload" -> {
                handleReloadCommand(sender); true
            }

            "tpastats" -> {
                handleStatsCommand(sender); true
            }

            "tpainfo" -> {
                handleInfoCommand(sender); true
            }

            "back" -> {
                handleBackCommand(sender); true
            }

            else -> false
        }
    }

    private fun handleTpaCommand(player: Player, args: Array<out String>) {
        if (args.isEmpty()) {
            sendMessage(player, messageManager.getTpaUsage()); return
        }

        val target = getPlayerByName(args[0])
        if (target == null) {
            sendMessage(player, messageManager.getPlayerNotFound(args[0])); return
        }

        if (!validateTeleportRequest(player, target)) return

        storeRequest(player, target, false)
        updateCooldown(player)
        sendMessage(player, messageManager.getTpaSent(target.name))
        sendMessage(target, messageManager.getTpaReceived(player.name))
        playSound(target, requestSound)
        bStats.incrementRequestSent()
    }

    private fun handleTpaHereCommand(player: Player, args: Array<out String>) {
        if (args.isEmpty()) {
            sendMessage(player, messageManager.getTpaHereUsage()); return
        }

        val target = getPlayerByName(args[0])
        if (target == null) {
            sendMessage(player, messageManager.getPlayerNotFound(args[0])); return
        }

        if (!validateTeleportRequest(player, target)) return

        storeRequest(player, target, true)
        updateCooldown(player)
        sendMessage(player, messageManager.getTpaHereSent(target.name))
        sendMessage(target, messageManager.getTpaHereReceived(player.name))
        playSound(target, requestSound)
        bStats.incrementRequestSent()
    }

    private fun handleTpAcceptCommand(player: Player) {
        val request = when (val take = requests.take(player.uniqueId, System.nanoTime(), requestTimeout)) {
            Take.None -> { sendMessage(player, messageManager.getTpAcceptNoRequest()); return }
            is Take.Expired -> { notifyExpired(take.request); return }
            is Take.Live -> take.request
        }

        val requester = Bukkit.getPlayer(request.requesterUUID)
        if (requester == null || !requester.isOnline) {
            sendMessage(player, messageManager.getTpAcceptRequesterOffline())
            return
        }

        val (teleporter, destination) = if (request.isHereRequest) player to requester else requester to player

        sendMessage(player, messageManager.getTpAcceptAcceptedSender(requester.name))
        sendMessage(requester, messageManager.getTpAcceptAcceptedTarget(player.name))
        startTeleportCountdown(teleporter, destination)
        bStats.incrementRequestAccepted()
    }

    private fun handleTpDenyCommand(player: Player) {
        val request = when (val take = requests.take(player.uniqueId, System.nanoTime(), requestTimeout)) {
            Take.None -> { sendMessage(player, messageManager.getTpDenyNoRequest()); return }
            is Take.Expired -> { notifyExpired(take.request); return }
            is Take.Live -> take.request
        }

        val requester = Bukkit.getPlayer(request.requesterUUID)
        val requesterName = requester?.name ?: getPlayerName(request.requesterUUID)

        sendMessage(player, messageManager.getTpDenyDeniedSender(requesterName))
        requester?.let {
            sendMessage(it, messageManager.getTpDenyDeniedTarget(player.name))
            playSound(it, cancelSound)
        }
        playSound(player, cancelSound)
        bStats.incrementRequestDenied()
    }

    private fun handleBackCommand(player: Player) {
        if (!player.hasPermission("yotpa.back")) {
            sendMessage(player, messageManager.getNoPermission())
            return
        }

        // Cooldown check — bypass permission skips this block entirely
        if (!player.hasPermission("yotpa.bypass.back-cooldown")) {
            val remaining = cooldownRemainingSeconds(backCooldowns[player.uniqueId], System.nanoTime(), backCooldown)
            if (remaining > 0) {
                sendMessage(player, messageManager.getBackCooldown(remaining))
                return
            }
        }

        val uuid = player.uniqueId
        val saved = history.peek(uuid)
        // isWorldLoaded guard: the saved world may have been unloaded since (Multiverse etc.) —
        // teleport/teleportAsync would throw instead of failing gracefully
        if (saved == null || !saved.isWorldLoaded) {
            if (saved != null) history.discard(uuid, saved)
            sendMessage(player, messageManager.getBackNoLocation())
            return
        }

        // One /back at a time, and never on top of an in-flight TPA teleport
        val attempt = if (ops[uuid]?.phase == TeleportOp.Phase.TELEPORTING) null else history.tryBegin(uuid)
        if (attempt == null) {
            sendMessage(player, messageManager.getTeleportCancelledGeneral())
            return
        }

        // teleportAsync on Paper too: the saved spot may be in an unloaded chunk, and the async
        // variant loads it without stalling the main thread
        val future = try {
            player.teleportAsync(saved)
        } catch (e: Exception) {
            history.complete(uuid, saved, success = false, attempt = attempt)
            logger.log(Level.WARNING, "/back teleport could not start", e)
            sendMessage(player, messageManager.getTeleportCancelledGeneral())
            return
        }
        future.whenComplete { success, error ->
            if (error != null) logger.log(Level.WARNING, "/back teleport failed", error)
            val ok = success == true && error == null
            // Single-use: success consumes exactly this record; failure keeps it for a retry
            history.complete(uuid, saved, ok, attempt)
            // a player who quit meanwhile starts a fresh session: no cooldown from the old one
            if (!running || !player.isOnline) return@whenComplete
            if (ok) backCooldowns[uuid] = System.nanoTime()
            // feedback on the player's own thread (Folia); null = player already gone
            player.scheduler.run(this, { _ ->
                if (ok) {
                    sendMessage(player, messageManager.getBackTeleporting())
                    playSound(player, successSound)
                } else {
                    sendMessage(player, messageManager.getTeleportCancelledGeneral())
                }
            }, null)
        }
    }

    // In-game only (README: "use /tpareload in-game"); console reload is a deferred product decision.
    private fun handleReloadCommand(player: Player) {
        if (!player.hasPermission("yotpa.reload")) {
            sendMessage(player, messageManager.getTpaReloadNoPermission())
            return
        }

        // Stage config + messages, validate, and only then publish both. A failure at any step
        // leaves the previous complete state live.
        val result = reloadGate.reload(
            stage = { stageConfig() to messageManager.stage() },
            errorsOf = { (check, _) -> check.errors },
            publish = { (check, messages) ->
                messageManager.publish(messages)
                publishConfig(check.config)
            }
        )

        fun warnings(list: List<String>) {
            if (list.isEmpty()) return
            sendMessage(player, messageManager.getTpaReloadWarningsHeader())
            list.forEach { player.sendMessage(messageManager.getTpaReloadWarningItem(it)) }
        }

        when (result) {
            ReloadResult.Busy -> {
                sendMessage(player, messageManager.getTpaReloadFailed())
                player.sendMessage(messageManager.getTpaReloadError("Another reload is already running"))
            }
            is ReloadResult.LoadFailed -> {
                sendMessage(player, messageManager.getTpaReloadFailed())
                player.sendMessage(messageManager.getTpaReloadError(result.error.message ?: "Unknown error"))
                player.sendMessage(messageManager.getTpaReloadFixSyntax())
                logger.log(Level.SEVERE, "Failed to reload config.yml / messages.yml", result.error)
            }
            is ReloadResult.Rejected -> {
                sendMessage(player, messageManager.getTpaReloadValidationFailed())
                result.errors.forEach { player.sendMessage(messageManager.getTpaReloadErrorItem(it)) }
                warnings(result.candidate.first.warnings)
                sendMessage(player, messageManager.getTpaReloadNotApplied())
                sendMessage(player, messageManager.getTpaReloadUsingPrevious())
            }
            is ReloadResult.Applied -> {
                sendMessage(player, messageManager.getTpaReloadSuccess())
                warnings(result.candidate.first.warnings)
                // The running mode (executor, maps, task periods) is fixed at enable. Report a
                // different requested mode honestly instead of half-applying it.
                val requested = resolveMode(result.candidate.first.config.mode)
                if (requested != detectedMode) {
                    sendMessage(player, messageManager.getTpaReloadModeChanged(detectedMode.name, requested.name))
                    sendMessage(player, messageManager.getTpaReloadRestartRecommended())
                }
            }
        }
    }

    private fun handleStatsCommand(player: Player) {
        if (!player.hasPermission("yotpa.stats")) {
            sendMessage(player, messageManager.getTpaStatsNoPermission())
            return
        }
        if (!live.cfg.statisticsEnabled) {
            sendMessage(player, messageManager.getTpaStatsDisabled())
            return
        }

        val stats = bStats.stats
        fun counts(s: StatCounts) {
            player.sendMessage(messageManager.getTpaStatsSent(s.sent.toString()))
            player.sendMessage(messageManager.getTpaStatsAccepted(s.accepted.toString()))
            player.sendMessage(messageManager.getTpaStatsDenied(s.denied.toString()))
            player.sendMessage(messageManager.getTpaStatsExpired(s.expired.toString()))
        }

        player.sendMessage(messageManager.getTpaStatsHeader())
        player.sendMessage(messageManager.getTpaStatsAllTime())   // since server start
        counts(stats.sinceStart())
        player.sendMessage(messageManager.getTpaStatsAcceptanceRate(stats.acceptanceRate().toString()))
        player.sendMessage(messageManager.getTpaStatsDaily())     // server-local calendar day
        counts(stats.daily())
    }

    private fun handleInfoCommand(player: Player) {
        if (!player.hasPermission("yotpa.info")) {
            sendMessage(player, messageManager.getTpaInfoNoPermission())
            return
        }

        player.sendMessage(messageManager.getTpaInfoHeader())
        player.sendMessage(messageManager.getTpaInfoVersion(pluginVersion))
        player.sendMessage(messageManager.getTpaInfoPerformanceMode(detectedMode.name))
        player.sendMessage(messageManager.getTpaInfoAvailableRam(getAvailableMemoryMB().toString()))
        player.sendMessage(messageManager.getTpaInfoMaxRam(getMaxMemoryMB().toString()))
        player.sendMessage(messageManager.getTpaInfoOptimization(getOptimizationLevel()))
        player.sendMessage(messageManager.getTpaInfoActiveRequests(requests.size.toString()))
        player.sendMessage(messageManager.getTpaInfoActiveTeleports(ops.size.toString()))
    }

    // ─── Teleport lifecycle ───────────────────────────────────────────────────
    // Each accepted request becomes one TeleportOp: COUNTDOWN → TELEPORTING → ended. Every
    // task/callback checks it still owns the op (TeleportOps), so a stale tick, a late
    // destination snapshot or a late teleport completion can never touch a newer operation.

    fun startTeleportCountdown(teleporter: Player, destination: Player) {
        if (isFolia) {
            // The teleporter may be owned by a different region than the command sender
            // (plain /tpa: teleporter = requester). Its location read, title, and task
            // registration must run on ITS region thread. Dispatching also serialises the
            // countdown start with the teleporter's move events, closing the window where
            // a movement-cancel fires before the task handle is registered.
            // null = teleporter already retired: nothing was started, nothing to clean up.
            teleporter.scheduler.run(this, { _ -> beginCountdown(teleporter, destination) }, null)
        } else {
            beginCountdown(teleporter, destination)
        }
    }

    private fun beginCountdown(teleporter: Player, destination: Player) {
        val uuid = teleporter.uniqueId
        val delay = teleportDelay
        val op = TeleportOp(
            destinationUUID = destination.uniqueId,
            origin = teleporter.location.clone(),   // teleporter's own thread
            startNanos = System.nanoTime(),
            durationNanos = delay * NANOS_PER_SECOND
        )
        op.lastShownSecond = delay
        // A newer accept replaces a running countdown, but never an in-flight teleport
        if (!ops.start(uuid, op)) {
            sendMessage(teleporter, messageManager.getTeleportCancelledGeneral())
            return
        }

        if (titlesEnabled) {
            // Title stays for the configured delay; it is cleared on every terminal outcome
            val times = Title.Times.times(Duration.ofMillis(250), Duration.ofSeconds(delay.toLong()), Duration.ofMillis(500))
            teleporter.showTitle(Title.title(messageManager.getTeleportTitle(), messageManager.getTeleportSubtitle(), times))
        }
        sendCountdownMessage(teleporter, delay)

        // Folia: per-entity task required for region-thread ownership
        // Paper: the single batch task in startPaperBatchTask() handles all countdowns
        if (isFolia) {
            val task = teleporter.scheduler.runAtFixedRate(this, { task ->
                // Stale-task guard: a cancelled, replaced or already-dispatched op stops its own
                // task — never touching the map, which may already hold a newer operation.
                if (!ops.isCurrent(uuid, op) || op.phase != TeleportOp.Phase.COUNTDOWN) task.cancel()
                else processCountdown(teleporter, op)
            }, { ops.end(uuid, op) }, settings.countdownTicks, settings.countdownTicks)
            // null = teleporter retired between start and registration: drop the op, don't leak it
            if (task == null) ops.end(uuid, op)
        }
    }

    /** Runs on the teleporter's own thread (Folia entity task / Paper main thread). */
    private fun processCountdown(teleporter: Player, op: TeleportOp) {
        val uuid = teleporter.uniqueId
        // Resolve the destination fresh each tick — safe from any thread, no zombie references.
        val destination = Bukkit.getPlayer(op.destinationUUID)
        if (destination == null) {
            if (ops.end(uuid, op)) {
                endTitle(teleporter)
                sendMessage(teleporter, messageManager.getTeleportCancelledDestinationOffline())
                playSound(teleporter, cancelSound)
            }
            return
        }

        val remaining = op.remainingNanos(System.nanoTime())
        if (remaining <= 0) {
            // Exactly one dispatch per operation, and only while it is still current
            if (ops.beginTeleport(uuid, op)) performTeleport(teleporter, destination, op)
        } else {
            val remainingSeconds = ((remaining + NANOS_PER_SECOND - 1) / NANOS_PER_SECOND).toInt()
            if (remainingSeconds != op.lastShownSecond) {
                op.lastShownSecond = remainingSeconds
                sendCountdownMessage(teleporter, remainingSeconds)
                playSound(teleporter, countdownSound)
            }
        }
    }

    private fun sendCountdownMessage(player: Player, seconds: Int) {
        sendMessage(player, messageManager.getTeleportCountdownMessage(seconds))
    }

    /** Clears the countdown title; only called by the owner of the operation that showed it. */
    private fun endTitle(player: Player) {
        // unconditional: titles may have been switched off by /tpareload after this one was shown
        player.clearTitle()
    }

    /** Movement past the threshold or a world change (player's own thread). */
    fun cancelTeleportDueToMovement(player: Player) {
        if (ops.cancelCountdown(player.uniqueId) == null) return
        endTitle(player)
        sendMessage(player, messageManager.getTeleportCancelledMovement())
        playSound(player, cancelSound)
    }

    /** A teleport we did not start (other plugin, command, portal): ends a countdown, never our own teleport. */
    fun cancelCountdownOnExternalTeleport(player: Player) {
        if (ops.cancelCountdown(player.uniqueId) != null) endTitle(player)
    }

    /**
     * Called when a player disconnects: invalidates their operation (late callbacks become no-ops)
     * and drops session state. Pending requests they sent or received are removed immediately.
     */
    fun cleanupPlayerOnQuit(player: Player) {
        val uuid = player.uniqueId
        ops.invalidate(uuid)
        requests.removeInvolving(uuid)
        // Request cooldown is kept across reconnects (anti-spam); cleanupCaches() drops it once expired.
        playerNameCache.remove(uuid)
        history.forget(uuid)
        backCooldowns.remove(uuid)
    }

    private fun performTeleport(teleporter: Player, destination: Player, op: TeleportOp) {
        val uuid = teleporter.uniqueId
        if (!isFolia) {
            // Paper: synchronous on the main thread. The destination is an online player, so its
            // chunk is already loaded — no synchronous chunk load here.
            val success = runCatching { teleporter.teleport(destination) }
                .onFailure { e -> logger.log(Level.WARNING, "Teleport failed", e) }
                .getOrDefault(false)
            finishTeleport(teleporter, destination.name, op, success)
            if (success) playSound(destination, successSound)
            return
        }

        // Folia: the destination may be owned by another region — snapshot its location on ITS
        // thread, then launch teleportAsync (handles the cross-region move itself).
        val destName = destination.name   // immutable — safe from any thread
        val abort = Runnable {
            // destination retired (left) before its location could be read
            if (ops.end(uuid, op)) {
                teleporter.scheduler.run(this, { _ ->
                    endTitle(teleporter)
                    sendMessage(teleporter, messageManager.getTeleportCancelledDestinationOffline())
                }, null)
            }
        }
        val scheduled = destination.scheduler.run(this, { _ ->
            if (!ops.isCurrent(uuid, op)) return@run   // quit / death / disable while hopping
            val future = try {
                teleporter.teleportAsync(destination.location.clone())
            } catch (e: Exception) {
                logger.log(Level.WARNING, "Teleport could not start", e)
                null
            }
            if (future == null) {
                if (ops.end(uuid, op)) teleporter.scheduler.run(this, { _ -> endTitle(teleporter) }, null)
                return@run
            }
            future.whenComplete { success, error ->
                if (error != null) logger.log(Level.WARNING, "Teleport failed", error)
                val ok = success == true && error == null
                if (!running) { ops.end(uuid, op); return@whenComplete }
                // Outcome (history, feedback) on the teleporter's own thread; null/retired = it left
                val hop = teleporter.scheduler.run(this, { _ -> finishTeleport(teleporter, destName, op, ok) },
                    { ops.end(uuid, op) })
                if (hop == null) ops.end(uuid, op)
                if (ok) destination.scheduler.run(this, { _ -> playSound(destination, successSound) }, null)
            }
        }, abort)
        if (scheduled == null) abort.run()
    }

    /** Teleporter's own thread. /back history is published only by a current op that succeeded. */
    private fun finishTeleport(teleporter: Player, destName: String, op: TeleportOp, success: Boolean) {
        when (ops.complete(teleporter.uniqueId, op, success, history)) {
            TeleportOps.Outcome.STALE -> {}   // replaced/invalidated meanwhile: report nothing
            TeleportOps.Outcome.FAILED -> {
                endTitle(teleporter)
                sendMessage(teleporter, messageManager.getTeleportCancelledGeneral())
                playSound(teleporter, cancelSound)
            }
            TeleportOps.Outcome.SUCCEEDED -> {
                endTitle(teleporter)
                sendMessage(teleporter, messageManager.getTeleportSuccess(destName))
                playSound(teleporter, successSound)
            }
        }
    }

    // ─── Paper batch countdown task ───────────────────────────────────────────

    /**
     * One repeating task processes ALL active teleport countdowns each interval.
     * Replaces N per-player scheduled tasks with a single O(active-teleports) loop,
     * keeping scheduler overhead at O(1) regardless of concurrent player count.
     *
     * Period is driven by settings.countdownTicks rather than a hardcoded 1 tick:
     * - ULTRA_LIGHT / LIGHT / BALANCED: 20 ticks (1 s)  — no missed second since countdown is time-based
     * - HIGH_PERFORMANCE: 5 ticks (250 ms)               — tighter polling for better responsiveness
     * Polling every 1 tick (50 ms) would waste ~95-98 % of main-thread work for no gain.
     */
    private fun startPaperBatchTask() {
        val interval = settings.countdownTicks
        paperBatchTaskId = Bukkit.getScheduler().scheduleSyncRepeatingTask(this, {
            if (ops.isEmpty()) return@scheduleSyncRepeatingTask
            // ConcurrentHashMap iteration is safe without a snapshot: the iterator uses weak-consistency
            // semantics and will not throw CME even when entries are removed mid-loop.
            val iter = ops.entries.iterator()
            while (iter.hasNext()) {
                val (uuid, op) = iter.next()
                val teleporter = Bukkit.getPlayer(uuid)
                if (teleporter == null || !teleporter.isOnline) {
                    iter.remove()
                    continue
                }
                if (op.phase == TeleportOp.Phase.COUNTDOWN) processCountdown(teleporter, op)
            }
        }, 1L, interval)
    }

    // ─── Maintenance tasks ────────────────────────────────────────────────────

    private fun startMaintenanceTasks() {
        val s = settings

        val exec = executor
        if (exec != null) {
            exec.scheduleAtFixedRate({
                runCatching { checkExpiredRequests() }
                    .onFailure { e -> logger.log(Level.WARNING, "Error during expiration check", e) }
            }, s.expirationSeconds, s.expirationSeconds, TimeUnit.SECONDS)

            exec.scheduleAtFixedRate({
                runCatching { cleanupCaches() }
                    .onFailure { e -> logger.log(Level.WARNING, "Error during cache cleanup", e) }
            }, s.cleanupSeconds, s.cleanupSeconds, TimeUnit.SECONDS)
        } else {
            // ULTRA_LIGHT: no executor, use scheduler
            val expirationTicks = s.expirationTicks
            val cleanupTicks = s.cleanupTicks
            if (isFolia) {
                server.globalRegionScheduler.runAtFixedRate(
                    this,
                    { _ -> checkExpiredRequests() },
                    expirationTicks,
                    expirationTicks
                )
                server.globalRegionScheduler.runAtFixedRate(this, { _ -> cleanupCaches() }, cleanupTicks, cleanupTicks)
            } else {
                Bukkit.getScheduler()
                    .scheduleSyncRepeatingTask(this, { checkExpiredRequests() }, expirationTicks, expirationTicks)
                Bukkit.getScheduler().scheduleSyncRepeatingTask(this, { cleanupCaches() }, cleanupTicks, cleanupTicks)
            }
        }
    }

    private fun checkExpiredRequests() {
        // bypassTimeout is captured at request creation — no Bukkit API call needed here,
        // making this scan safe to run from an executor thread or Folia global-region thread.
        if (!running) return   // never schedule onto a disabled plugin
        val expired = requests.expiredSnapshot(System.nanoTime(), requestTimeout)
        if (expired.isEmpty()) return

        val dispatch: () -> Unit = { processExpiredRequests(expired) }
        if (isFolia) server.globalRegionScheduler.run(this) { _ -> dispatch() }
        else Bukkit.getScheduler().runTask(this, dispatch)
    }

    private fun processExpiredRequests(expired: List<TpaRequest>) {
        // expire() removes only the exact request observed by the sweep: if it was accepted, denied
        // or replaced meanwhile, this is a no-op and nobody gets a wrong expiry message.
        expired.forEach { request -> if (requests.expire(request)) notifyExpired(request) }
    }

    /** Terminal "expired" outcome — called only by whoever won the atomic removal. */
    private fun notifyExpired(request: TpaRequest) {
        Bukkit.getPlayer(request.targetUUID)?.let { target ->
            sendMessage(target, messageManager.getTeleportExpiredReceiver(getPlayerName(request.requesterUUID)))
        }
        Bukkit.getPlayer(request.requesterUUID)?.let { requester ->
            sendMessage(requester, messageManager.getTeleportExpiredSender(getPlayerName(request.targetUUID)))
        }
        bStats.incrementRequestExpired()
    }

    private fun cleanupCaches() {
        // playerNameCache: entries are removed individually in cleanupPlayerOnQuit on every disconnect.
        // Calling Bukkit.getPlayer() here from an executor/global-region thread is not thread-safe,
        // so this scan is intentionally omitted — the cache is already self-cleaning.
        val now = System.nanoTime()
        cooldowns.entries.removeIf { cooldownRemainingSeconds(it.value, now, requestCooldown) == 0L }
        backCooldowns.entries.removeIf { cooldownRemainingSeconds(it.value, now, backCooldown) == 0L }
    }

    // ─── Internal helpers ─────────────────────────────────────────────────────

    private fun registerCommands() {
        arrayOf("tpa", "tpaccept", "tpadeny", "tpahere", "tpareload", "tpastats", "tpainfo", "back").forEach { cmd ->
            getCommand(cmd)?.setExecutor(this)
        }
    }

    private fun clearAllData() {
        ops.clear()   // any late teleport callback now finds itself stale
        requests.clear()
        cooldowns.clear()
        playerNameCache.clear()
        history.clear()
        backCooldowns.clear()
    }

    private fun validateTeleportRequest(requester: Player, target: Player): Boolean {
        if (target.uniqueId == requester.uniqueId) {
            sendMessage(requester, messageManager.getTpaSelfTeleport())
            return false
        }

        if (!requester.hasPermission("yotpa.bypass.cooldown")) {
            // One map read decides both "blocked?" and the shown wait — no check-then-read race,
            // and the ceiling means a blocked request always shows at least 1 second.
            val remaining = cooldownRemainingSeconds(cooldowns[requester.uniqueId], System.nanoTime(), requestCooldown)
            if (remaining > 0) {
                sendMessage(requester, messageManager.getCooldown(remaining))
                return false
            }
        }

        return true
    }

    // Exact (case-insensitive) name only — Bukkit.getPlayer(String) prefix-matches "Ste" to "Steve"
    private fun getPlayerByName(name: String): Player? = Bukkit.getPlayerExact(name)

    private fun getPlayerName(uuid: UUID): String {
        playerNameCache[uuid]?.let { return it }
        // Never cache a failed lookup: the player is offline, so cleanupPlayerOnQuit
        // will never remove the entry — a cached "Unknown" would be both wrong and a leak.
        val name = Bukkit.getPlayer(uuid)?.name ?: return "Unknown"
        if (settings.enablePlayerCache) playerNameCache[uuid] = name
        return name
    }

    // Single-request model: a newer request silently replaces the target's pending one (identity-safe:
    // the replaced request can no longer be accepted, denied or expired).
    private fun storeRequest(requester: Player, target: Player, isHereRequest: Boolean) {
        requests.put(
            TpaRequest(
                requesterUUID = requester.uniqueId,
                targetUUID = target.uniqueId,
                createdNanos = System.nanoTime(),
                isHereRequest = isHereRequest,
                bypassTimeout = requester.hasPermission("yotpa.bypass.timeout")
            )
        )
    }

    private fun updateCooldown(player: Player) {
        if (!player.hasPermission("yotpa.bypass.cooldown")) {
            cooldowns[player.uniqueId] = System.nanoTime()
        }
    }

    // ─── Config loading ───────────────────────────────────────────────────────
    // config.yml is read into a fresh YamlConfiguration (never the shared, mutable JavaPlugin
    // config) and checked by parseConfig(), shared by startup and /tpareload. The admin's file
    // is never rewritten.

    /** Reads and validates config.yml without publishing anything; throws on unreadable/invalid YAML. */
    private fun stageConfig(): ConfigCheck {
        val yaml = YamlConfiguration().apply { load(File(dataFolder, "config.yml")) }
        val check = parseConfig { key -> if (yaml.contains(key, true)) yaml.get(key) else null }
        val soundWarnings = with(check.config) {
            listOf("countdown" to countdownSound, "success" to successSound, "cancel" to cancelSound, "request" to requestSound)
        }.mapNotNull { (key, name) -> soundWarning(key, name) }
        return ConfigCheck(check.config, check.errors, check.warnings + soundWarnings)
    }

    /**
     * Startup: same validation as /tpareload. Invalid values fall back to their documented
     * defaults (logged as SEVERE) so the server still starts predictably.
     */
    private fun loadStartupConfig() {
        val check = try {
            stageConfig()
        } catch (e: Exception) {
            logger.log(Level.SEVERE, "config.yml could not be read — using built-in defaults until it is fixed (file not modified)", e)
            ConfigCheck(PluginConfig(), emptyList(), emptyList())
        }
        check.errors.forEach { logger.severe("config.yml: $it — using the default for this value") }
        check.warnings.forEach { logger.warning("config.yml: $it") }
        publishConfig(check.config)
    }

    /** Resolves sounds once and swaps in the complete snapshot in one volatile write. */
    private fun publishConfig(cfg: PluginConfig) {
        val d = PluginConfig()
        live = Live(
            cfg,
            resolveSound(cfg.countdownSound, d.countdownSound),
            resolveSound(cfg.successSound, d.successSound),
            resolveSound(cfg.cancelSound, d.cancelSound),
            resolveSound(cfg.requestSound, d.requestSound),
        )
    }

    // Accepts dotted ("block.note_block.pling") and enum-ish ("BLOCK_NOTE_BLOCK_PLING") names
    private fun soundKey(name: String): NamespacedKey? = runCatching {
        NamespacedKey.minecraft(if ('.' in name) name.lowercase() else name.lowercase().replace('_', '.'))
    }.getOrNull()

    /** Unknown or malformed names fall back to the default sound. */
    private fun resolveSound(name: String, default: String): Sound? =
        soundKey(name)?.let { Registry.SOUNDS.get(it) } ?: soundKey(default)?.let { Registry.SOUNDS.get(it) }

    private fun soundWarning(key: String, name: String): String? {
        val parsed = soundKey(name) ?: return "Sound '$key' ($name) has invalid format, will use default"
        return if (Registry.SOUNDS.get(parsed) == null) "Sound '$key' ($name) not found in registry, will use default" else null
    }

    // ─── Sound & messaging ────────────────────────────────────────────────────

    private fun sendMessage(sender: CommandSender, message: Component) = sender.sendMessage(message)

    /** Null-safe: sound is null when not found in registry or sounds are disabled — silently skipped. */
    private fun playSound(player: Player, sound: Sound?) {
        if (!soundsEnabled) return
        sound ?: return
        runCatching {
            // Entity-emitter overload — avoids reading player.location, which is a
            // region-guarded accessor on Folia when the player is owned by another region
            player.playSound(player, sound, 1.0f, 1.0f)
        }.onFailure { e ->
            logger.log(Level.WARNING, "Failed to play sound", e)
        }
    }

    // ─── Utility ─────────────────────────────────────────────────────────────

    private fun getMaxMemoryMB(): Long = Runtime.getRuntime().maxMemory() / 1024 / 1024

    // freeMemory() alone only measures free space inside the currently committed heap;
    // true headroom is max minus what is actually used
    private fun getAvailableMemoryMB(): Long {
        val rt = Runtime.getRuntime()
        return (rt.maxMemory() - (rt.totalMemory() - rt.freeMemory())) / 1024 / 1024
    }

    private fun getOptimizationLevel(): String = when (detectedMode) {
        PerformanceMode.ULTRA_LIGHT -> "Maximum (max heap <= 768 MB)"
        PerformanceMode.LIGHT -> "High (max heap <= 1.5 GB)"
        PerformanceMode.BALANCED -> "Moderate (max heap <= 3 GB)"
        PerformanceMode.HIGH_PERFORMANCE -> "Minimal (max heap > 3 GB)"
        else -> "Auto"
    }
}
