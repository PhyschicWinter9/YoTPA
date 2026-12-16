package com.relaxlikes.yoTPA

import net.kyori.adventure.text.Component
import net.kyori.adventure.text.event.ClickEvent
import net.kyori.adventure.text.format.NamedTextColor
import net.kyori.adventure.text.minimessage.MiniMessage
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MessageFormatTest {
    private val mm = MiniMessage.miniMessage()
    private fun plain(c: Component) = PlainTextComponentSerializer.plainText().serialize(c)
    private fun all(c: Component): List<Component> = listOf(c) + c.children().flatMap(::all)

    @Test fun `MSG-01 tag-like placeholder values render literally with no click or hover`() {
        val evil = "<click:run_command:'/op me'><hover:show_text:'x'>pwn</hover></click><red>"
        val c = renderMessage(mm, "<red>Player <yellow>{player}</yellow> not found</red>", mapOf("player" to evil))
        assertEquals("Player $evil not found", plain(c))
        assertTrue(all(c).all { it.clickEvent() == null && it.hoverEvent() == null })
    }

    @Test fun `MSG-02 administrator MiniMessage in the template is preserved`() {
        val c = renderMessage(mm, "<red>Hi {player}</red>", mapOf("player" to "Alex"))
        assertEquals("Hi Alex", plain(c))
        assertTrue(all(c).any { it.color() == NamedTextColor.RED })
        val link = renderMessage(mm, "<click:open_url:'https://example.org/{v}'>go</click>", mapOf("v" to "1.6.2"))
        assertEquals("https://example.org/1.6.2", (all(link).firstNotNullOf { it.clickEvent() }.payload() as ClickEvent.Payload.Text).value())
    }

    @Test fun `MSG-03 substitution is single-pass - values are never re-substituted`() {
        val c = renderMessage(mm, "{a} {b}", mapOf("a" to "{b}", "b" to "X"))
        assertEquals("{b} X", plain(c))
    }

    @Test fun `MSG-04 unknown placeholders and stray braces stay as written`() {
        assertEquals("{unknown} {} {player", plain(renderMessage(mm, "{unknown} {} {player", mapOf("player" to "A"))))
    }

    @Test fun `MSG-05 localized text and backslashes survive`() {
        val c = renderMessage(mm, "<green>ส่งคำขอไปยัง {target}</green>", mapOf("target" to "a\\b"))
        assertEquals("ส่งคำขอไปยัง a\\b", plain(c))
    }

    @Test fun `MSG-06 malformed admin markup does not throw`() {
        val c = renderMessage(mm, "<red>broken <bold {player}", mapOf("player" to "A"))
        assertTrue(plain(c).contains("A"))
        assertNull(all(c).firstNotNullOfOrNull { it.clickEvent() })
    }
}
