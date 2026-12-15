package com.relaxlikes.yoTPA

import net.kyori.adventure.text.Component
import net.kyori.adventure.text.minimessage.MiniMessage
import org.bukkit.configuration.file.FileConfiguration
import org.bukkit.configuration.file.YamlConfiguration
import org.bukkit.plugin.java.JavaPlugin
import java.io.File
import java.util.logging.Level

private val PLACEHOLDER = Regex("""\{([a-z_]+)}""")

/**
 * Renders an administrator-authored MiniMessage [template]. Placeholder VALUES are untrusted
 * (e.g. a raw /tpa argument): they are tag-escaped and substituted in a single pass, so they can
 * never add markup (click/hover/colours) or be re-substituted. `{name}` syntax is unchanged and
 * still works inside tag arguments, e.g. `<click:open_url:'…/{latest}'>`.
 */
internal fun renderMessage(miniMessage: MiniMessage, template: String, placeholders: Map<String, String>): Component {
    val filled = PLACEHOLDER.replace(template) { m ->
        placeholders[m.groupValues[1]]?.let(miniMessage::escapeTags) ?: m.value
    }
    return try {
        miniMessage.deserialize(filled)
    } catch (e: Exception) {
        // Fallback shows the admin's raw template with plain values — never parsed markup
        Component.text(PLACEHOLDER.replace(template) { m -> placeholders[m.groupValues[1]] ?: m.value })
    }
}

/**
 * Manages all plugin messages with support for customization and internationalization
 */
class MessageManager(private val plugin: JavaPlugin) {

    /** Messages + parsed prefix, published together as one immutable snapshot. */
    class Messages internal constructor(internal val config: FileConfiguration, internal val prefix: Component)

    // @Volatile reference swap: /tpareload publishes a complete new snapshot; readers on executor
    // threads and Folia regions never see a half-loaded file or a prefix from another version.
    @Volatile
    private var current: Messages? = null
    private lateinit var messagesFile: File
    private val miniMessage = MiniMessage.miniMessage()

    private val messagesConfig: FileConfiguration
        get() = current?.config ?: YamlConfiguration()

    /**
     * Initialize the message manager and load messages. A broken messages.yml at startup is
     * logged and the bundled defaults are used instead; the admin's file is never overwritten.
     */
    fun initialize() {
        messagesFile = File(plugin.dataFolder, "messages.yml")

        // Create messages.yml if it doesn't exist
        if (!messagesFile.exists()) {
            plugin.saveResource("messages.yml", false)
        }

        current = try {
            stage()
        } catch (e: Exception) {
            plugin.logger.log(Level.SEVERE, "messages.yml is invalid — using bundled messages until it is fixed", e)
            withDefaults(YamlConfiguration())
        }
        plugin.logger.info("Messages loaded from messages.yml")
    }

    /**
     * Reads messages.yml into a new snapshot without publishing it; throws on invalid YAML.
     * Any key missing from the server's file falls back to the bundled default, so new keys
     * added in plugin updates are always available without manual migration.
     */
    fun stage(): Messages = withDefaults(YamlConfiguration().apply { load(messagesFile) })

    /** Atomically makes a staged snapshot live. */
    fun publish(messages: Messages) {
        current = messages
    }

    private fun withDefaults(config: YamlConfiguration): Messages {
        plugin.getResource("messages.yml")?.bufferedReader()?.use { reader ->
            config.setDefaults(YamlConfiguration.loadConfiguration(reader))
        }
        val prefixString = config.getString("prefix") ?: "<green><bold>[<aqua>YoTPA</aqua>]</bold></green> "
        return Messages(config, parseMessage(prefixString))
    }

    /**
     * Get the prefix component
     */
    fun getPrefix(): Component {
        return current?.prefix ?: Component.text("[YoTPA] ")
    }

    /**
     * Get a message by path and replace placeholders
     *
     * @param path The configuration path (e.g., "commands.tpa.sent")
     * @param placeholders Map of placeholder keys to values
     * @return Parsed Component with replacements applied
     */
    fun getMessage(path: String, placeholders: Map<String, String> = emptyMap()): Component {
        val messageString = messagesConfig.getString(path) ?: ""

        if (messageString.isEmpty()) {
            plugin.logger.warning("Message not found for path: $path")
            return Component.text("Message not configured: $path")
        }

        return renderMessage(miniMessage, messageString, placeholders)
    }

    /**
     * Get a message with prefix
     *
     * @param path The configuration path
     * @param placeholders Map of placeholder keys to values
     * @return Component with prefix prepended
     */
    fun getMessageWithPrefix(path: String, placeholders: Map<String, String> = emptyMap()): Component {
        return getPrefix().append(getMessage(path, placeholders))
    }

    /**
     * Parse a message string using MiniMessage format
     */
    private fun parseMessage(message: String): Component {
        return try {
            miniMessage.deserialize(message)
        } catch (e: Exception) {
            plugin.logger.log(Level.WARNING, "Failed to parse message: $message", e)
            Component.text(message)
        }
    }

    /**
     * Get a raw message string without parsing
     */
    fun getRawMessage(path: String): String {
        return messagesConfig.getString(path) ?: ""
    }

    // ═══════════════════════════════════════════════════════════════
    //                    CONVENIENCE MESSAGE METHODS
    // ═══════════════════════════════════════════════════════════════

    // TPA Command Messages
    fun getTpaUsage() = getMessageWithPrefix("commands.tpa.usage")
    fun getTpaSent(target: String) = getMessageWithPrefix("commands.tpa.sent", mapOf("target" to target))
    fun getTpaReceived(requester: String) = getMessageWithPrefix("commands.tpa.received", mapOf("requester" to requester))
    fun getTpaSelfTeleport() = getMessageWithPrefix("commands.tpa.self-teleport")

    // TPAHere Command Messages
    fun getTpaHereUsage() = getMessageWithPrefix("commands.tpahere.usage")
    fun getTpaHereSent(target: String) = getMessageWithPrefix("commands.tpahere.sent", mapOf("target" to target))
    fun getTpaHereReceived(requester: String) = getMessageWithPrefix("commands.tpahere.received", mapOf("requester" to requester))

    // TPAccept Command Messages
    fun getTpAcceptNoRequest() = getMessageWithPrefix("commands.tpaccept.no-request")
    fun getTpAcceptRequesterOffline() = getMessageWithPrefix("commands.tpaccept.requester-offline")
    fun getTpAcceptAcceptedSender(requester: String) = getMessageWithPrefix("commands.tpaccept.accepted-sender", mapOf("requester" to requester))
    fun getTpAcceptAcceptedTarget(player: String) = getMessageWithPrefix("commands.tpaccept.accepted-target", mapOf("player" to player))

    // TPDeny Command Messages
    fun getTpDenyNoRequest() = getMessageWithPrefix("commands.tpadeny.no-request")
    fun getTpDenyDeniedSender(requester: String) = getMessageWithPrefix("commands.tpadeny.denied-sender", mapOf("requester" to requester))
    fun getTpDenyDeniedTarget(player: String) = getMessageWithPrefix("commands.tpadeny.denied-target", mapOf("player" to player))

    // TPAReload Command Messages
    fun getTpaReloadNoPermission() = getMessageWithPrefix("commands.tpareload.no-permission")
    fun getTpaReloadSuccess() = getMessageWithPrefix("commands.tpareload.success")
    fun getTpaReloadFailed() = getMessageWithPrefix("commands.tpareload.failed")
    fun getTpaReloadError(error: String) = getMessage("commands.tpareload.error", mapOf("error" to error))
    fun getTpaReloadFixSyntax() = getMessage("commands.tpareload.fix-syntax")
    fun getTpaReloadValidationFailed() = getMessageWithPrefix("commands.tpareload.validation-failed")
    fun getTpaReloadWarningsHeader() = getMessageWithPrefix("commands.tpareload.warnings-header")
    fun getTpaReloadWarningItem(warning: String) = getMessage("commands.tpareload.warning-item", mapOf("warning" to warning))
    fun getTpaReloadModeChanged(oldMode: String, newMode: String) = getMessageWithPrefix("commands.tpareload.mode-changed", mapOf("old_mode" to oldMode, "new_mode" to newMode))
    fun getTpaReloadRestartRecommended() = getMessageWithPrefix("commands.tpareload.restart-recommended")
    fun getTpaReloadErrorsHeader() = getMessageWithPrefix("commands.tpareload.errors-header")
    fun getTpaReloadErrorItem(error: String) = getMessage("commands.tpareload.error-item", mapOf("error" to error))
    fun getTpaReloadNotApplied() = getMessageWithPrefix("commands.tpareload.not-applied")
    fun getTpaReloadUsingPrevious() = getMessageWithPrefix("commands.tpareload.using-previous")

    // TPAStats Command Messages
    fun getTpaStatsNoPermission() = getMessageWithPrefix("commands.tpastats.no-permission")
    fun getTpaStatsDisabled() = getMessageWithPrefix("commands.tpastats.disabled")
    fun getTpaStatsHeader() = getMessage("commands.tpastats.header")
    fun getTpaStatsAllTime() = getMessage("commands.tpastats.all-time")
    fun getTpaStatsDaily() = getMessage("commands.tpastats.daily")
    fun getTpaStatsSent(sent: String) = getMessage("commands.tpastats.sent", mapOf("sent" to sent))
    fun getTpaStatsAccepted(accepted: String) = getMessage("commands.tpastats.accepted", mapOf("accepted" to accepted))
    fun getTpaStatsDenied(denied: String) = getMessage("commands.tpastats.denied", mapOf("denied" to denied))
    fun getTpaStatsExpired(expired: String) = getMessage("commands.tpastats.expired", mapOf("expired" to expired))
    fun getTpaStatsAcceptanceRate(rate: String) = getMessage("commands.tpastats.acceptance-rate", mapOf("rate" to rate))

    // TPAInfo Command Messages
    fun getTpaInfoNoPermission() = getMessageWithPrefix("commands.tpainfo.no-permission")
    fun getTpaInfoHeader() = getMessage("commands.tpainfo.header")
    fun getTpaInfoVersion(version: String) = getMessage("commands.tpainfo.version", mapOf("version" to version))
    fun getTpaInfoPerformanceMode(mode: String) = getMessage("commands.tpainfo.performance-mode", mapOf("mode" to mode))
    fun getTpaInfoAvailableRam(ram: String) = getMessage("commands.tpainfo.available-ram", mapOf("ram" to ram))
    fun getTpaInfoMaxRam(ram: String) = getMessage("commands.tpainfo.max-ram", mapOf("ram" to ram))
    fun getTpaInfoOptimization(level: String) = getMessage("commands.tpainfo.optimization", mapOf("level" to level))
    fun getTpaInfoActiveRequests(count: String) = getMessage("commands.tpainfo.active-requests", mapOf("count" to count))
    fun getTpaInfoActiveTeleports(count: String) = getMessage("commands.tpainfo.active-teleports", mapOf("count" to count))

    // Teleport Messages
    fun getTeleportTitle() = getMessage("teleport.countdown.title")
    fun getTeleportSubtitle() = getMessage("teleport.countdown.subtitle")
    fun getTeleportCountdownMessage(seconds: Int): Component {
        val plural = if (seconds != 1) "s" else ""
        return getMessageWithPrefix("teleport.countdown.message", mapOf("seconds" to seconds.toString(), "plural" to plural))
    }
    fun getTeleportSuccess(target: String) = getMessageWithPrefix("teleport.success", mapOf("target" to target))
    fun getTeleportCancelledMovement() = getMessageWithPrefix("teleport.cancelled.movement")
    fun getTeleportCancelledDestinationOffline() = getMessageWithPrefix("teleport.cancelled.destination-offline")
    fun getTeleportCancelledGeneral() = getMessageWithPrefix("teleport.cancelled.general")
    fun getTeleportExpiredSender(target: String) = getMessageWithPrefix("teleport.expired.sender", mapOf("target" to target))
    fun getTeleportExpiredReceiver(requester: String) = getMessageWithPrefix("teleport.expired.receiver", mapOf("requester" to requester))

    // Back Command Messages
    fun getBackNoLocation() = getMessageWithPrefix("commands.back.no-location")
    fun getBackTeleporting() = getMessageWithPrefix("commands.back.teleporting")
    fun getBackDeathSaved() = getMessageWithPrefix("commands.back.death-saved")
    fun getBackCooldown(cooldown: Long): Component {
        val plural = if (cooldown != 1L) "s" else ""
        return getMessageWithPrefix("commands.back.cooldown", mapOf("cooldown" to cooldown.toString(), "plural" to plural))
    }

    // Update Notification Messages
    fun getUpdateAvailable(current: String, latest: String) =
        getMessageWithPrefix("update.available", mapOf("current" to current, "latest" to latest))

    // Error Messages
    fun getPlayerNotFound(player: String) = getMessageWithPrefix("errors.player-not-found", mapOf("player" to player))
    fun getPlayerOnly() = getMessageWithPrefix("errors.player-only")
    fun getCooldown(cooldown: Long): Component {
        val plural = if (cooldown != 1L) "s" else ""
        return getMessageWithPrefix("errors.cooldown", mapOf("cooldown" to cooldown.toString(), "plural" to plural))
    }
    fun getNoPermission() = getMessageWithPrefix("errors.no-permission")
}