import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { q, type CharacterRow } from "../db.js";
import { truncate } from "../util.js";
import { openDetails } from "./details.js";

const LEVELS_BTN_PREFIX = "levels:";
const LEVELS_INSPECT_ID = "levels:inspect";

type SortMode = "level" | "ilvl";

function sortCharacters(rows: CharacterRow[], sortMode: SortMode): CharacterRow[] {
  return [...rows].sort((a, b) => {
    if (sortMode === "ilvl") {
      return (b.item_level ?? -1) - (a.item_level ?? -1) || b.level - a.level || a.name.localeCompare(b.name);
    }
    return b.level - a.level || (b.item_level ?? -1) - (a.item_level ?? -1) || a.name.localeCompare(b.name);
  });
}

function buildLevelsComponents(
  sorted: CharacterRow[],
  sortMode: SortMode,
): ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] {
  const nextSort: SortMode = sortMode === "ilvl" ? "level" : "ilvl";
  const buttonRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${LEVELS_BTN_PREFIX}refresh:${sortMode}`)
      .setLabel("Refresh")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${LEVELS_BTN_PREFIX}sort:${nextSort}`)
      .setLabel(sortMode === "ilvl" ? "Sort by Level" : "Sort by iLvl")
      .setEmoji("📊")
      .setStyle(sortMode === "ilvl" ? ButtonStyle.Primary : ButtonStyle.Secondary),
  );

  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId(LEVELS_INSPECT_ID)
    .setPlaceholder("Inspect a character…")
    .addOptions(
      sorted.slice(0, 25).map((r) => {
        const desc = [
          `Lv ${r.level}`,
          r.race,
          r.class,
          r.item_level != null ? `iLvl ${r.item_level}` : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          label: truncate(r.name, 100),
          value: r.name,
          description: truncate(desc, 100),
        };
      }),
    );

  const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu);
  return [buttonRow, selectRow];
}

function buildLevelsPayload(guildId: string, sortMode: SortMode) {
  const rows = q.listGuild.all(guildId);
  if (rows.length === 0) {
    return {
      content: "No characters are subscribed yet.",
      embeds: [],
      components: [],
      allowedMentions: { parse: [] as never[] },
    };
  }

  const sorted = sortCharacters(rows, sortMode);
  const lines = sorted.map((r) => {
    const bits = [`level ${r.level}`];
    if (r.race && r.class) bits.push(`${r.race} ${r.class}`);
    if (r.item_level != null) bits.push(`iLvl ${r.item_level}`);
    return `**${r.name}** — ${bits.join(" · ")} (<@${r.owner_id}>)`;
  });

  const ts = Math.floor(Date.now() / 1000);
  const stamp = `\n\nUpdated <t:${ts}:R>`;
  const body = truncate(lines.join("\n"), 4096 - stamp.length) + stamp;
  const title = sortMode === "ilvl" ? "Tracked characters (by iLvl)" : "Tracked characters";

  const embed = new EmbedBuilder().setTitle(title).setColor(0x2b6cb0).setDescription(body);
  return {
    embeds: [embed],
    components: buildLevelsComponents(sorted, sortMode),
    allowedMentions: { parse: [] as never[] },
  };
}

export async function handleLevels(i: ChatInputCommandInteraction) {
  await i.reply(buildLevelsPayload(i.guildId!, "level"));
}

export async function handleLevelsButton(i: ButtonInteraction): Promise<boolean> {
  if (!i.customId.startsWith(LEVELS_BTN_PREFIX) || !i.guildId) return false;
  const parts = i.customId.slice(LEVELS_BTN_PREFIX.length).split(":");
  const action = parts[0];
  const sortMode: SortMode = parts[1] === "ilvl" ? "ilvl" : "level";
  if (action !== "refresh" && action !== "sort") return false;

  await i.update(buildLevelsPayload(i.guildId, sortMode));
  return true;
}

export async function handleLevelsSelect(i: StringSelectMenuInteraction): Promise<boolean> {
  if (i.customId !== LEVELS_INSPECT_ID || !i.guildId) return false;
  const selected = i.values[0];
  if (!selected) return true;
  // Open ephemerally so inspecting someone from /levels doesn't clutter the channel with new messages.
  await openDetails(i, selected, "0", true);
  return true;
}
