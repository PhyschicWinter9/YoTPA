/**
 * admin.js — Admin bot helper
 *
 * TestBot_Adminz must be OP on the server.
 * Provides commands to teleport bots to specific positions/worlds
 * so that distance and cross-world TPA scenarios can be tested.
 *
 * Dimension IDs used in /execute in <dim> run tp:
 *   minecraft:overworld   minecraft:the_nether   minecraft:the_end
 *
 * All functions accept the admin bot instance and a target bot name.
 */

import { ADMIN } from "./config.js";
import { sleep } from "./bot-factory.js";
import { safePlaceCommand, placementProblem } from "./runner.js";

// name → live bot, registered by index.js, so every placement can be verified on the moved bot
let resolveBot = () => undefined;
export function setBotResolver(fn) { resolveBot = fn; }

/**
 * Place a player on a safe surface spot near a coordinate in a dimension (pos.y is unused).
 * Uses /execute in <dimension-id> run spreadplayers to handle cross-world.
 * @param {import("mineflayer").Bot} adminBot
 * @param {string} playerName
 * @param {{ dim: string, x: number, y: number, z: number }} pos
 */
export async function tpToPos(adminBot, playerName, pos) {
  const bot = resolveBot(playerName);
  if (!bot) throw new Error(`ENVIRONMENT: cannot verify placement of ${playerName} (not a tracked bot)`);
  const healthBefore = bot.health;
  const refusals = [];
  const onAdmin = (msg) => {
    const t = msg.toString();
    if (/could not spread|unknown or incomplete|incorrect argument|no (player|entity) was found/i.test(t)) refusals.push(t);
  };
  adminBot.on("message", onAdmin);
  try {
    adminBot.chat(safePlaceCommand(playerName, pos));
    // Cross-world teleport takes longer — allow 2.5s for chunk loading, then 1s more to see it stand still
    await sleep(2500);
    const position = { ...bot.entity.position };
    const state = { dimension: bot.game?.dimension, position, healthBefore, health: bot.health };
    await sleep(1000);
    state.yLater = bot.entity.position.y;
    const problem = refusals.length ? `server refused: "${refusals[0]}"` : placementProblem(pos, state);
    if (problem) throw new Error(`ENVIRONMENT: unsafe placement of ${playerName} near ${pos.dim} (${pos.x}, ${pos.z}): ${problem}`);
  } finally {
    adminBot.removeListener("message", onAdmin);
  }
}

/**
 * Teleport a player to another player using /tp.
 */
export async function tpToPlayer(adminBot, fromName, toName) {
  adminBot.chat(`/tp ${fromName} ${toName}`);
  await sleep(1500);
}

/**
 * Place a player near the overworld spawn position.
 */
export async function tpToSpawn(adminBot, playerName) {
  return tpToPos(adminBot, playerName, ADMIN.positions.spawn);
}

/**
 * Teleport a player 1000 blocks away in the overworld.
 */
export async function tpFarAway(adminBot, playerName) {
  return tpToPos(adminBot, playerName, ADMIN.positions.farAway);
}

/**
 * Teleport a player into the Nether.
 */
export async function tpToNether(adminBot, playerName) {
  return tpToPos(adminBot, playerName, ADMIN.positions.nether);
}

/**
 * Teleport a player into The End.
 */
export async function tpToEnd(adminBot, playerName) {
  return tpToPos(adminBot, playerName, ADMIN.positions.end);
}

/**
 * Freeze a bot in place (slowness 255, hidden particles).
 */
export async function freeze(adminBot, playerName) {
  adminBot.chat(`/effect give ${playerName} slowness 999 255 true`);
  await sleep(500);
}

/**
 * Remove all effects (unfreeze).
 */
export async function unfreeze(adminBot, playerName) {
  adminBot.chat(`/effect clear ${playerName}`);
  await sleep(500);
}

/**
 * Reset all test bots back to spawn so each scenario starts clean.
 */
export async function resetAllToSpawn(adminBot, bots) {
  for (const bot of bots) {
    await tpToSpawn(adminBot, bot.username);
    await sleep(300);
  }
  await sleep(1000);
}

/**
 * Announce a scenario label in server chat (visible in console logs).
 */
export function announce(adminBot, label) {
  adminBot.chat(`/say [TEST] ${label}`);
}
