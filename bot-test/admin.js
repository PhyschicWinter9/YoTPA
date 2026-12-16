/**
 * admin.js — Admin bot helper
 *
 * TestBot_Adminz must be OP on the server.
 * Provides commands to teleport bots to specific positions/worlds
 * so that distance and cross-world TPA scenarios can be tested.
 *
 * Dimension IDs used in /execute in <dim> run spreadplayers|tp:
 *   minecraft:overworld   minecraft:the_nether   minecraft:the_end
 *
 * All functions accept the admin bot instance and a target bot name.
 */

import { ADMIN } from "./config.js";
import { sleep } from "./bot-factory.js";
import {
  safePlaceCommand, placementProblem, detectPlatform, placementMethod, unsupportedCommands, HARNESS_COMMANDS,
  tpCommand, findStandY, probeColumns, placementOutcome, confirmsFor,
} from "./runner.js";

// name → live bot, registered by index.js, so every placement can be verified on the moved bot
let resolveBot = () => undefined;
export function setBotResolver(fn) { resolveBot = fn; }

const short = (d) => String(d).replace(/^minecraft:/, "");
// Spectator height for the surface probe, and the scan range (below the Nether roof)
const PROBE = { overworld: { y: 300, top: 300, bottom: -60 }, the_nether: { y: 200, top: 120, bottom: 5 }, the_end: { y: 200, top: 200, bottom: 5 } };
const REFUSE = /could not spread|unknown or incomplete|unknown command|incorrect argument|no (player|entity) was found/i;

let platform;
/** "paper" or "folia" for this server (brand, or --platform=); logs the commands this platform disables. */
export function harnessPlatform(adminBot) {
  if (!platform) {
    platform = detectPlatform(adminBot.game?.serverBrand, process.argv.slice(2));
    const off = unsupportedCommands(platform, HARNESS_COMMANDS);
    console.log(`  Platform: ${platform} (brand: ${adminBot.game?.serverBrand ?? "none"}), placement: ${placementMethod(platform)}` +
      (off.length ? `, unsupported here: /${off.join(", /")}` : ""));
  }
  return platform;
}

/** Send one admin command; settle on ITS success reply (naming `name`), a refusal, or a timeout. */
function command(adminBot, cmd, name, ms = 5000) {
  return new Promise((resolve) => {
    const on = (m) => {
      const t = m.toString();
      if (confirmsFor(t, name)) done({ confirmed: true });
      else if (REFUSE.test(t)) done({ refusal: t });
    };
    const timer = setTimeout(() => done({ confirmed: false }), ms);
    function done(r) { clearTimeout(timer); adminBot.removeListener("message", on); resolve(r); }
    adminBot.on("message", on);
    adminBot.chat(cmd);
  });
}

/** Where the bot is now: dimension, position, block under its feet, health; y again 1 s later. */
async function readState(bot, healthBefore) {
  const position = bot.entity.position.clone();
  const b = bot.blockAt(position.offset(0, -0.01, 0));
  const state = { dimension: bot.game?.dimension, position, healthBefore, health: bot.health, below: b && { name: b.name, boundingBox: b.boundingBox } };
  await sleep(1000);
  state.yLater = bot.entity.position.y;
  return state;
}

/**
 * Folia (no /spreadplayers): as a spectator above the target, scan the loaded columns for a safe floor,
 * /tp there, then restore the game mode. Terrain is only read, never changed.
 */
async function probeAndTp(adminBot, bot, pos) {
  const name = bot.username, key = short(pos.dim), p = PROBE[key];
  if (!p) return { outcome: "unsupported", detail: `no probe range for ${pos.dim}` };
  const mode = bot.game.gameMode;
  const gm = await command(adminBot, `/gamemode spectator ${name}`, name);
  if (!gm.confirmed) return placementOutcome(gm);
  bot.physicsEnabled = false; // a spectator must not "fall" client-side while the column loads
  try {
    const up = await command(adminBot, tpCommand(name, pos.dim, pos.x, p.y, pos.z), name);
    if (!up.confirmed) return placementOutcome(up);
    for (const deadline = Date.now() + 15000; Date.now() < deadline; await sleep(500)) {
      if (short(bot.game.dimension) !== key) continue;
      let unloaded = false;
      for (const c of probeColumns(pos.x, pos.z)) {
        const r = findStandY((y) => bot.blockAt(bot.entity.position.clone().set(c.x, y, c.z)), p.top, p.bottom);
        if (r.unloaded) { unloaded = true; break; }
        if (r.y != null) return await command(adminBot, tpCommand(name, pos.dim, c.x, r.y, c.z), name);
      }
      if (!unloaded) return { outcome: "unsafe", detail: `no standing surface within 16 blocks; set a verified { x, y, z, fixture: true } for it in config.js ADMIN.positions` };
    }
    return { outcome: "timeout", detail: "the target's chunks never loaded" };
  } finally {
    // vanilla sends no reply when the mode is unchanged, so only ask when it differs
    const back = bot.game.gameMode === mode ? { confirmed: true } : await command(adminBot, `/gamemode ${mode} ${name}`, name);
    bot.physicsEnabled = true;
    if (!back.confirmed) throw new Error(`ENVIRONMENT: could not restore ${name} to ${mode} mode`);
  }
}

/**
 * Place a player on a verified safe spot near pos (x, z) in pos.dim. Paper: /spreadplayers. Folia, which
 * disables it: surface probe + /tp. A pos with fixture: true is a pre-checked exact spot: plain /tp to it.
 * Success needs the server's success reply AND a verified result; a bot already verified in place is left alone.
 * @param {import("mineflayer").Bot} adminBot
 * @param {string} playerName
 * @param {{ dim: string, x: number, y: number, z: number, fixture?: boolean }} pos
 */
export async function tpToPos(adminBot, playerName, pos) {
  const bot = resolveBot(playerName);
  if (!bot) throw new Error(`ENVIRONMENT: cannot verify placement of ${playerName} (not a tracked bot)`);
  const fail = (v) => { throw new Error(`ENVIRONMENT: placement of ${playerName} near ${pos.dim} (${pos.x}, ${pos.z}): ${v.outcome}${v.detail ? ` (${v.detail})` : ""}`); };
  const healthBefore = bot.health;
  if (!placementProblem(pos, await readState(bot, healthBefore))) return placementOutcome({ already: true });
  const res = pos.fixture ? await command(adminBot, tpCommand(playerName, pos.dim, pos.x, pos.y, pos.z), playerName)
    : harnessPlatform(adminBot) === "folia" ? await probeAndTp(adminBot, bot, pos)
    : await command(adminBot, safePlaceCommand(playerName, pos), null); // its reply names no player
  if (res.outcome) fail(res);
  if (!res.confirmed) fail(placementOutcome(res));
  await sleep(1500); // cross-world: let the client receive the new dimension and chunks
  const v = placementOutcome({ confirmed: true, problem: placementProblem(pos, await readState(bot, healthBefore)) });
  if (!v.ok) fail(v);
  return v;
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
