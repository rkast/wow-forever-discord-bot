import "dotenv/config";
import {
  AutocompleteInteraction,
  ChannelType,
  ChatInputCommandInteraction,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createClient } from "@pinta365/blizzard_api";

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) throw new Error("DISCORD_TOKEN is not set");

const DB_PATH = process.env.DB_PATH ?? "./data/levelbot.db";
const POLL_MINUTES = Number(process.env.POLL_MINUTES ?? 5);

const CLIENT_ID = process.env.BLIZZARD_CLIENT_ID;
const CLIENT_SECRET = process.env.BLIZZARD_CLIENT_SECRET;
if (!CLIENT_ID || !CLIENT_SECRET) {
  throw new Error("BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET are not set (create them at develop.battle.net)");
}
type Region = "us" | "eu" | "kr" | "tw";
const REGION = (process.env.BLIZZARD_REGION ?? "eu") as Region;

// ---------------------------------------------------------------------------
// DATA SOURCE: WoW: Forever via @pinta365/blizzard_api
// ---------------------------------------------------------------------------
const blizzardClient = createClient({
  region: REGION,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
});

type LevelResult =
  | { status: "ok"; level: number }
  | { status: "not_found" } // 404: typo, or not yet visible (see notes)
  | { status: "error" };

/**
 * Forever characters are realmless: a first name plus a surname, unique per region.
 * A character only appears in the API from level 10, and only after logging out.
 * The level is a snapshot taken at the last logout.
 */
async function fetchLevel(fullName: string): Promise<LevelResult> {
  const [name, surname] = fullName.split(" ");
  try {
    const profile = await blizzardClient.wowForever.characterProfile(name!, surname!);
    const level = Number(profile.level);
    return Number.isInteger(level) && level > 0 ? { status: "ok", level } : { status: "error" };
  } catch (err) {
    if ((err as { statusCode?: number })?.statusCode === 404) return { status: "not_found" };
    console.warn(`fetchLevel(${fullName}) failed:`, err);
    return { status: "error" };
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

// ---------------------------------------------------------------------------
// DATABASE
// ---------------------------------------------------------------------------
mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS characters (
    guild_id TEXT NOT NULL,
    name     TEXT NOT NULL COLLATE NOCASE,
    owner_id TEXT NOT NULL,
    level    INTEGER NOT NULL,
    PRIMARY KEY (guild_id, name)
  );
  CREATE TABLE IF NOT EXISTS config (
    guild_id   TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL
  );
`);

interface CharacterRow {
  guild_id: string;
  name: string;
  owner_id: string;
  level: number;
}

const q = {
  getChar: db.prepare<[string, string], CharacterRow>(
    "SELECT * FROM characters WHERE guild_id = ? AND name = ?",
  ),
  insertChar: db.prepare(
    "INSERT INTO characters (guild_id, name, owner_id, level) VALUES (?, ?, ?, ?)",
  ),
  deleteChar: db.prepare("DELETE FROM characters WHERE guild_id = ? AND name = ?"),
  updateLevel: db.prepare("UPDATE characters SET level = ? WHERE guild_id = ? AND name = ?"),
  listGuild: db.prepare<[string], CharacterRow>(
    "SELECT * FROM characters WHERE guild_id = ? ORDER BY level DESC, name",
  ),
  listAll: db.prepare<[], CharacterRow>("SELECT * FROM characters"),
  ownedLike: db.prepare<[string, string, string], { name: string }>(
    "SELECT name FROM characters WHERE guild_id = ? AND owner_id = ? AND name LIKE ? LIMIT 25",
  ),
  setChannel: db.prepare(
    `INSERT INTO config (guild_id, channel_id) VALUES (?, ?)
     ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id`,
  ),
  getChannel: db.prepare<[string], { channel_id: string }>(
    "SELECT channel_id FROM config WHERE guild_id = ?",
  ),
};

// ---------------------------------------------------------------------------
// COMMAND DEFINITIONS
// ---------------------------------------------------------------------------
const commands = [
  new SlashCommandBuilder()
    .setName("setchannel")
    .setDescription("Set the channel for level-up announcements")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addChannelOption((o) =>
      o
        .setName("channel")
        .setDescription("Channel to post announcements in")
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("subscribe")
    .setDescription("Subscribe a character to level-up announcements")
    .setDMPermission(false)
    .addStringOption((o) => o.setName("name").setDescription("First name").setRequired(true))
    .addStringOption((o) => o.setName("surname").setDescription("Surname").setRequired(true)),
  new SlashCommandBuilder()
    .setName("unsubscribe")
    .setDescription("Remove a character from level-up announcements")
    .setDMPermission(false)
    .addStringOption((o) =>
      o.setName("character").setDescription("Character name").setRequired(true).setAutocomplete(true),
    ),
  new SlashCommandBuilder()
    .setName("levels")
    .setDescription("List all subscribed characters and their levels")
    .setDMPermission(false),
].map((c) => c.toJSON());

// ---------------------------------------------------------------------------
// HANDLERS
// ---------------------------------------------------------------------------
const EPHEMERAL = MessageFlags.Ephemeral;

async function handleSetChannel(i: ChatInputCommandInteraction) {
  const channel = i.options.getChannel("channel", true);
  q.setChannel.run(i.guildId!, channel.id);
  await i.reply({
    content: `Level-up announcements will be posted in <#${channel.id}>.`,
    flags: EPHEMERAL,
  });
}

async function handleSubscribe(i: ChatInputCommandInteraction) {
  await i.deferReply({ flags: EPHEMERAL });
  const first = i.options.getString("name", true).trim();
  const surname = i.options.getString("surname", true).trim();
  if (!first || !surname || /\s/.test(first + surname)) {
    await i.editReply("Please give a single first name and a single surname.");
    return;
  }
  const name = `${cap(first)} ${cap(surname)}`;

  if (q.getChar.get(i.guildId!, name)) {
    await i.editReply(`**${name}** is already subscribed.`);
    return;
  }

  const result = await fetchLevel(name);
  if (result.status === "not_found") {
    await i.editReply(
      `Couldn't find **${name}**. Check the spelling. Characters only show up in the API ` +
        `from level 10, and after they have logged out at least once.`,
    );
    return;
  }
  if (result.status === "error") {
    await i.editReply("The Blizzard API isn't responding right now. Try again in a bit.");
    return;
  }

  q.insertChar.run(i.guildId!, name, i.user.id, result.level);
  await i.editReply(`Subscribed **${name}** (currently level ${result.level}).`);
}

async function handleUnsubscribe(i: ChatInputCommandInteraction) {
  const name = i.options.getString("character", true).trim();
  const row = q.getChar.get(i.guildId!, name);

  if (!row) {
    await i.reply({ content: `**${name}** isn't subscribed.`, flags: EPHEMERAL });
    return;
  }

  const isMod = i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
  if (row.owner_id !== i.user.id && !isMod) {
    await i.reply({
      content: "Only the person who subscribed this character (or a mod) can remove it.",
      flags: EPHEMERAL,
    });
    return;
  }

  q.deleteChar.run(i.guildId!, name);
  await i.reply({ content: `Unsubscribed **${name}**.`, flags: EPHEMERAL });
}

async function handleLevels(i: ChatInputCommandInteraction) {
  const rows = q.listGuild.all(i.guildId!);
  if (rows.length === 0) {
    await i.reply("No characters are subscribed yet.");
    return;
  }

  const lines = rows.map((r: CharacterRow) => `**${r.name}** — level ${r.level} (<@${r.owner_id}>)`);
  const embed = new EmbedBuilder()
    .setTitle("Tracked characters")
    .setDescription(lines.join("\n").slice(0, 4000));
  await i.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handleAutocomplete(i: AutocompleteInteraction) {
  if (i.commandName !== "unsubscribe" || !i.guildId) return;
  const focused = i.options.getFocused();
  const rows = q.ownedLike.all(i.guildId, i.user.id, `${focused}%`);
  await i.respond(rows.map((r: { name: string }) => ({ name: r.name, value: r.name })));
}

// ---------------------------------------------------------------------------
// CLIENT
// ---------------------------------------------------------------------------
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once("clientReady", async (c) => {
  await c.application.commands.set(commands);
  console.log(`Logged in as ${c.user.tag}`);
  void pollLevels();
  setInterval(() => void pollLevels(), POLL_MINUTES * 60_000);
});

client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction);
      return;
    }
    if (!interaction.isChatInputCommand()) return;

    switch (interaction.commandName) {
      case "setchannel":
        return await handleSetChannel(interaction);
      case "subscribe":
        return await handleSubscribe(interaction);
      case "unsubscribe":
        return await handleUnsubscribe(interaction);
      case "levels":
        return await handleLevels(interaction);
    }
  } catch (err) {
    console.error("Interaction error:", err);
    if (interaction.isRepliable()) {
      const msg = { content: "Something went wrong.", flags: EPHEMERAL } as const;
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply(msg).catch(() => {});
    }
  }
});

// ---------------------------------------------------------------------------
// POLLING
// ---------------------------------------------------------------------------
let polling = false;

async function pollLevels() {
  if (polling) return; // don't overlap runs
  polling = true;
  try {
    const rows = q.listAll.all();
    const BATCH = 5; // be polite to the data source

    for (let n = 0; n < rows.length; n += BATCH) {
      await Promise.all(
        rows.slice(n, n + BATCH).map(async (row: CharacterRow) => {
          const result = await fetchLevel(row.name);
          if (result.status !== "ok" || result.level <= row.level) return;
          q.updateLevel.run(result.level, row.guild_id, row.name);
          await announce(row, result.level);
        }),
      );
    }
  } catch (err) {
    console.error("Poll error:", err);
  } finally {
    polling = false;
  }
}

async function announce(row: CharacterRow, level: number) {
  const cfg = q.getChannel.get(row.guild_id);
  if (!cfg) return;
  try {
    const channel = await client.channels.fetch(cfg.channel_id);
    if (channel?.isSendable()) {
      await channel.send({
        content: `🎉 **${row.name}** (<@${row.owner_id}>) just reached **level ${level}**!`,
      });
    }
  } catch (err) {
    console.warn(`Failed to announce in guild ${row.guild_id}:`, err);
  }
}

void client.login(TOKEN);
