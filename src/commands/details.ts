import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type {
  ForeverCharacterAchievementStatistics,
  ForeverCharacterEquipment,
  ForeverCharacterMedia,
  ForeverCharacterProfile,
  ForeverCharacterSpecializations,
  ForeverCharacterStatistics,
} from "@pinta365/blizzard_api/wow-forever";
import { q } from "../db.js";
import { blizzardClient, optionally, isEndgameDungeon } from "../blizzard.js";
import {
  avatarUrlFrom,
  classColor,
  difficultyLabel,
  dungeonsEnteredCount,
  extractBossKillStats,
  isNotFound,
  isRaidInstance,
  round1,
  splitName,
  truncate,
  type EncounterData,
} from "../util.js";

const EPHEMERAL = MessageFlags.Ephemeral;
const DETAILS_BTN_PREFIX = "details:";

type ProgressionMode = "dungeons" | "endgame" | "raids" | "everything";
type TabKey = "0" | "s" | "t" | "g" | "d" | "e" | "r";

interface SectionDef {
  key: Exclude<TabKey, "0">;
  label: string;
  row: 0 | 1;
}

const SECTIONS: readonly SectionDef[] = [
  { key: "s", label: "Combat stats", row: 0 },
  { key: "t", label: "Talents", row: 0 },
  { key: "g", label: "Gear", row: 0 },
  { key: "d", label: "Dungeons", row: 1 },
  { key: "e", label: "55+ Dungeons", row: 1 },
  { key: "r", label: "Raids", row: 1 },
];

const VALID_TABS = new Set<TabKey>(["0", "s", "t", "g", "d", "e", "r"]);

function tabFromOptions(detail: string, progression?: ProgressionMode): TabKey {
  if (progression === "dungeons" || progression === "everything") return "d";
  if (progression === "endgame") return "e";
  if (progression === "raids") return "r";
  if (detail === "combat" || detail === "full") return "s";
  return "0";
}

function nextTabFor(current: TabKey, clicked: TabKey): TabKey {
  if (clicked === "0" || clicked === current) return "0";
  return clicked;
}

function buildToggleRows(name: string, activeTab: TabKey): ActionRowBuilder<ButtonBuilder>[] {
  const summaryBtn = new ButtonBuilder()
    .setCustomId(`${DETAILS_BTN_PREFIX}${activeTab}:0:${name}`)
    .setLabel("Summary")
    .setStyle(activeTab === "0" ? ButtonStyle.Primary : ButtonStyle.Secondary)
    .setDisabled(activeTab === "0");

  const rows: [ActionRowBuilder<ButtonBuilder>, ActionRowBuilder<ButtonBuilder>] = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(summaryBtn),
    new ActionRowBuilder<ButtonBuilder>(),
  ];
  for (const sec of SECTIONS) {
    const active = activeTab === sec.key;
    const btn = new ButtonBuilder()
      .setCustomId(`${DETAILS_BTN_PREFIX}${activeTab}:${sec.key}:${name}`)
      .setLabel(`${sec.label} ${active ? "▾" : "▸"}`)
      .setStyle(active ? ButtonStyle.Primary : ButtonStyle.Secondary);
    rows[sec.row].addComponents(btn);
  }
  return rows;
}

function parseButtonCustomId(
  customId: string,
): { activeTab: TabKey; clicked: TabKey; name: string } | null {
  if (!customId.startsWith(DETAILS_BTN_PREFIX)) return null;
  const rest = customId.slice(DETAILS_BTN_PREFIX.length);
  const firstColon = rest.indexOf(":");
  const secondColon = rest.indexOf(":", firstColon + 1);
  if (firstColon <= 0 || secondColon <= firstColon + 1) return null;
  const activeTab = rest.slice(0, firstColon) as TabKey;
  const clicked = rest.slice(firstColon + 1, secondColon) as TabKey;
  const name = rest.slice(secondColon + 1);
  if (!VALID_TABS.has(activeTab) || !VALID_TABS.has(clicked) || !name) return null;
  return { activeTab, clicked, name };
}

function profileHeaderLine(p: ForeverCharacterProfile): string {
  const identity = [`Level ${p.level}`, p.race?.name, p.character_class?.name].filter(Boolean).join(" ");
  const ilvl =
    p.equipped_item_level != null
      ? `iLvl ${p.equipped_item_level}`
      : p.average_item_level != null
        ? `avg iLvl ${p.average_item_level}`
        : null;
  const guild = p.guild?.name ? `<${p.guild.name}>` : null;
  return [identity, p.faction?.name, ilvl, guild].filter(Boolean).join(" · ");
}

function baseCharacterEmbed(
  displayName: string,
  sectionTitle: string | null,
  p: ForeverCharacterProfile,
  color: number,
  avatarUrl: string | null,
): EmbedBuilder {
  const title = sectionTitle ? `${displayName} — ${sectionTitle}` : displayName;
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setFooter({ text: "Click a tab below to switch sections, or click again to collapse." });
  if (avatarUrl) embed.setThumbnail(avatarUrl);
  return embed;
}

function summaryEmbed(
  displayName: string,
  p: ForeverCharacterProfile,
  color: number,
  avatarUrl: string | null,
): EmbedBuilder {
  const ilvl =
    p.average_item_level != null || p.equipped_item_level != null
      ? `avg ${p.average_item_level ?? "?"} · equipped ${p.equipped_item_level ?? "?"}`
      : "—";
  return baseCharacterEmbed(displayName, null, p, color, avatarUrl).addFields(
    { name: "Level", value: String(p.level), inline: true },
    { name: "Race", value: p.race?.name ?? "—", inline: true },
    { name: "Class", value: p.character_class?.name ?? "—", inline: true },
    { name: "Faction", value: p.faction?.name ?? "—", inline: true },
    { name: "Item level", value: ilvl, inline: true },
    { name: "Ruleset", value: p.ruleset?.name ?? "—", inline: true },
    { name: "Guild", value: p.guild?.name ?? "None", inline: true },
    { name: "Achievement points", value: String(p.achievement_points), inline: true },
  );
}

function statsEmbed(
  displayName: string,
  p: ForeverCharacterProfile,
  s: ForeverCharacterStatistics,
  color: number,
  avatarUrl: string | null,
): EmbedBuilder {
  const rating = (r: { value: number; rating_bonus?: number } | null | undefined): string | null =>
    r ? `${round1(r.value)}%${r.rating_bonus ? ` (${r.rating_bonus})` : ""}` : null;
  const labelled = (label: string, value: string | null): string | null =>
    value != null ? `${label} ${value}` : null;
  const pair = (v: { base: number; effective: number } | null | undefined): string | null =>
    v ? `${v.base} → ${v.effective}` : null;

  const sections: string[] = [];
  const section = (title: string, lines: (string | null)[]): void => {
    const kept = lines.filter((line): line is string => line != null);
    if (kept.length > 0) sections.push(`**${title}**\n${kept.join("  ·  ")}`);
  };

  section("Vitals", [
    `Health ${s.health}`,
    s.armor
      ? `Armor ${s.armor.base} → ${s.armor.effective}${s.bonus_armor ? ` (+${s.bonus_armor} bonus)` : ""}`
      : null,
    s.power != null ? `Power ${s.power}${s.power_type?.name ? ` (${s.power_type.name})` : ""}` : null,
    s.movement_speed != null ? `Movement speed ${s.movement_speed}%` : null,
    s.mana_regen != null
      ? `Mana regen ${s.mana_regen}${s.mana_regen_combat != null ? ` (${s.mana_regen_combat} in combat)` : ""}`
      : null,
  ]);
  section("Primary stats (base → effective)", [
    labelled("Str", pair(s.strength)),
    labelled("Agi", pair(s.agility)),
    labelled("Int", pair(s.intellect)),
    labelled("Sta", pair(s.stamina)),
    labelled("Spirit", pair(s.spirit)),
  ]);
  section("Offense", [
    s.attack_power != null ? `Attack power ${s.attack_power}` : null,
    s.spell_power != null ? `Spell power ${s.spell_power}` : null,
    s.spell_healing != null ? `Spell healing ${s.spell_healing}` : null,
    s.main_hand_dps != null
      ? `Main hand ${s.main_hand_damage_min}–${s.main_hand_damage_max} (${s.main_hand_speed}s, ${round1(s.main_hand_dps)} dps)`
      : null,
    s.off_hand_dps != null
      ? `Off hand ${s.off_hand_damage_min}–${s.off_hand_damage_max} (${s.off_hand_speed}s, ${round1(s.off_hand_dps)} dps)`
      : null,
    s.ranged_damage_max != null
      ? `Ranged ${s.ranged_damage_min}–${s.ranged_damage_max}${s.ranged_attack_power ? ` (attack power ${s.ranged_attack_power})` : ""}`
      : null,
  ]);
  section("Ratings", [
    labelled("Melee crit", rating(s.melee_crit)),
    labelled("Spell crit", rating(s.spell_crit)),
    labelled("Ranged crit", rating(s.ranged_crit)),
    labelled("Melee haste", rating(s.melee_haste)),
    labelled("Spell haste", rating(s.spell_haste)),
    labelled("Ranged haste", rating(s.ranged_haste)),
    labelled("Mastery", rating(s.mastery)),
    s.versatility != null ? `Versatility ${s.versatility}` : null,
    labelled("Lifesteal", rating(s.lifesteal)),
    labelled("Melee hit", rating(s.melee_hit)),
    labelled("Off-hand hit", rating(s.off_hand_hit)),
    labelled("Ranged hit", rating(s.ranged_hit)),
    labelled("Spell hit", rating(s.spell_hit)),
    s.expertise != null ? `Expertise ${s.expertise}` : null,
    s.off_hand_expertise != null ? `Off-hand expertise ${s.off_hand_expertise}` : null,
    s.armor_penetration != null ? `Armor penetration ${s.armor_penetration}` : null,
    s.spell_penetration != null ? `Spell penetration ${s.spell_penetration}` : null,
  ]);
  section("Defense", [
    labelled("Dodge", rating(s.dodge)),
    labelled("Parry", rating(s.parry)),
    labelled("Block", rating(s.block)),
    labelled("Avoidance", rating(s.avoidance)),
    labelled("Defense", pair(s.defense)),
    labelled("Arcane res", pair(s.arcane_resistance)),
    labelled("Frost res", pair(s.frost_resistance)),
    labelled("Fire res", pair(s.fire_resistance)),
    labelled("Holy res", pair(s.holy_resistance)),
    labelled("Nature res", pair(s.nature_resistance)),
    labelled("Shadow res", pair(s.shadow_resistance)),
  ]);

  return baseCharacterEmbed(displayName, "Combat stats", p, color, avatarUrl).setDescription(
    truncate(`${profileHeaderLine(p)}\n\n${sections.join("\n\n")}`, 4096),
  );
}

function summarizeSpecGroup(
  group: ForeverCharacterSpecializations["specialization_groups"][number],
): string {
  const specs = group.specializations ?? [];
  if (specs.length === 0) return "0/0/0";
  const split = specs.map((s) => s.spent_points).join("/");
  const top = [...specs].sort((a, b) => b.spent_points - a.spent_points)[0];
  const label = top && top.spent_points > 0 ? ` (${top.specialization_name})` : "";
  return `${split}${label}`;
}

function talentEmbed(
  displayName: string,
  p: ForeverCharacterProfile,
  specs: ForeverCharacterSpecializations,
  color: number,
  avatarUrl: string | null,
): EmbedBuilder {
  const embed = baseCharacterEmbed(displayName, "Talents", p, color, avatarUrl);
  const groups = [...specs.specialization_groups].sort((a, b) => Number(b.is_active) - Number(a.is_active));
  if (groups.length === 0) {
    return embed.setDescription(`${profileHeaderLine(p)}\n\nNo talent groups found.`);
  }

  const summaries = groups.map((g, idx) => {
    const prefix = g.is_active ? "★ **Active:**" : `**Spec ${idx + 1}:**`;
    return `${prefix} ${summarizeSpecGroup(g)}`;
  });
  embed.setDescription(truncate(`${profileHeaderLine(p)}\n\n${summaries.join("  ·  ")}`, 4096));

  let fields = 0;
  let budget = 3500;
  outer: for (const group of groups) {
    const trees = (group.specializations ?? []).filter((s) => s.spent_points > 0);
    for (const spec of trees) {
      if (budget <= 0 || fields >= 20) break outer;
      const talents = spec.talents
        .filter((t) => t.talent_rank > 0)
        .map((t) => `${t.talent.name} (${t.talent_rank})`)
        .join(", ");
      const value = truncate(talents || "No talents spent", 1024);
      embed.addFields({
        name: truncate(`${spec.specialization_name}${group.is_active ? " ★" : ""} — ${spec.spent_points} pts`, 256),
        value,
      });
      budget -= value.length;
      fields++;
    }
  }
  return embed;
}

const QUALITY_BADGE: Record<string, string> = {
  POOR: "⬜",
  COMMON: "⬜",
  UNCOMMON: "🟩",
  RARE: "🟦",
  EPIC: "🟪",
  LEGENDARY: "🟧",
  HEIRLOOM: "🟨",
};

function formatEquippedLine(item: ForeverCharacterEquipment["equipped_items"][number]): string {
  const badge = QUALITY_BADGE[item.quality.type] ?? "▫️";
  const ilvl = item.level?.value != null ? ` (${item.level.value})` : "";
  const extras: string[] = [];
  if (item.weapon?.dps?.display_string) extras.push(item.weapon.dps.display_string);
  const enchants = (item.enchantments ?? [])
    .map((e) => e.display_string)
    .filter((s): s is string => Boolean(s));
  if (enchants.length > 0) extras.push(`✨ ${enchants.join(", ")}`);
  if (item.sockets?.length) extras.push(`${item.sockets.length} socket${item.sockets.length > 1 ? "s" : ""}`);
  const detail = extras.length > 0 ? ` — *${extras.join(" · ")}*` : "";
  return `${badge} **${item.slot.name}:** ${item.name}${ilvl}${detail}`;
}

function gearEmbed(
  displayName: string,
  eq: ForeverCharacterEquipment,
  color: number,
  profile: ForeverCharacterProfile,
  media: ForeverCharacterMedia | undefined,
): EmbedBuilder {
  const renderUrl =
    media?.assets?.find((a) => a.key === "inset")?.value ??
    avatarUrlFrom(media);
  const embed = baseCharacterEmbed(displayName, "Gear", profile, color, renderUrl);

  if (!eq.equipped_items.length) {
    return embed.setDescription(`${profileHeaderLine(profile)}\n\nNo equipped items found.`);
  }

  const lines = eq.equipped_items.map(formatEquippedLine);

  const activeSets = (eq.equipped_item_sets ?? [])
    .map((set) => {
      const name = set.item_set?.name;
      const active = (set.effects ?? []).filter((e) => e.is_active);
      if (!name || active.length === 0) return null;
      const items = set.items ?? [];
      const equippedCount = items.filter((it) => it.is_equipped).length;
      const countLabel = items.length > 0 ? ` (${equippedCount}/${items.length})` : "";
      return `**${name}${countLabel}** — ${active.map((e) => e.display_string).join(" · ")}`;
    })
    .filter((s): s is string => s !== null);

  let description = `${profileHeaderLine(profile)}\n\n${lines.join("\n")}`;
  if (activeSets.length > 0) {
    description += `\n\n**Active Set Bonuses**\n${activeSets.join("\n")}`;
  }
  return embed.setDescription(truncate(description, 4096));
}

interface ProgressRow {
  instanceId: number;
  instance: string;
  difficulty: string;
  completed: number;
  total: number | null;
  killed: string[];
}

function collectRows(data: EncounterData | undefined): ProgressRow[] {
  const rows: ProgressRow[] = [];
  for (const expansion of data?.expansions ?? []) {
    for (const { instance, modes } of expansion.instances) {
      for (const mode of modes) {
        const killed = mode.progress.encounters
          .filter((e) => e.completed_count > 0)
          .map((e) => e.encounter.name ?? "Unknown");
        if (killed.length === 0) continue;
        rows.push({
          instanceId: instance.id,
          instance: instance.name ?? "Unknown",
          difficulty: difficultyLabel(mode.difficulty),
          completed: killed.length,
          total: mode.progress.total_count,
          killed,
        });
      }
    }
  }
  return rows;
}

function collectStatRows(
  achStats: ForeverCharacterAchievementStatistics | undefined,
  wantRaids: boolean,
): ProgressRow[] {
  const byInstance = new Map<string, string[]>();
  for (const stat of extractBossKillStats(achStats)) {
    if (isRaidInstance(stat.instance) !== wantRaids) continue;
    const list = byInstance.get(stat.instance) ?? [];
    list.push(`${stat.boss} (×${stat.count})`);
    byInstance.set(stat.instance, list);
  }
  return [...byInstance.entries()].map(([instance, killed]) => ({
    instanceId: 0,
    instance,
    difficulty: "",
    completed: killed.length,
    total: null,
    killed,
  }));
}

async function buildProgressEmbed(
  displayName: string,
  sectionTitle: string,
  p: ForeverCharacterProfile,
  rows: ProgressRow[],
  endgameOnly: boolean,
  color: number,
  avatarUrl: string | null,
  extraHeader?: string | null,
): Promise<EmbedBuilder> {
  let kept = rows;
  if (endgameOnly) {
    const flags = await Promise.all(rows.map((r) => isEndgameDungeon({ id: r.instanceId, name: r.instance })));
    kept = rows.filter((_, idx) => flags[idx]);
  }
  const header = extraHeader ? `${profileHeaderLine(p)}\n${extraHeader}` : profileHeaderLine(p);
  const embed = baseCharacterEmbed(displayName, sectionTitle, p, color, avatarUrl).setDescription(header);
  if (kept.length === 0) {
    return embed.setDescription(`${header}\n\nNo kills recorded yet.`);
  }
  let budget = 3800;
  for (const row of kept.slice(0, 25)) {
    if (budget <= 0) {
      embed.setDescription(`${header}\n\n…and more — see the character in-game for the full list.`);
      break;
    }
    const suffix = row.difficulty ? ` (${row.difficulty})` : "";
    const body =
      row.total != null
        ? `${row.completed}/${row.total} bosses\n${row.killed.join(", ")}`
        : row.killed.join(", ");
    const value = truncate(body, 1024);
    embed.addFields({ name: truncate(`${row.instance}${suffix}`, 256), value });
    budget -= value.length;
  }
  return embed;
}

type BuildResult =
  | { ok: true; embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }
  | { ok: false; message: string };

async function buildDetailsPayload(name: string, activeTab: TabKey): Promise<BuildResult> {
  const [firstName, surname] = splitName(name);

  let profile: ForeverCharacterProfile;
  let media: ForeverCharacterMedia | undefined;
  try {
    [profile, media] = await Promise.all([
      blizzardClient.wowForever.characterProfile(firstName, surname),
      optionally(blizzardClient.wowForever.characterMedia(firstName, surname)),
    ]);
  } catch (err) {
    if (isNotFound(err)) {
      return {
        ok: false,
        message: `Couldn't find **${name}** in the API. Characters only show up from level 10, after they log out.`,
      };
    }
    console.error("details: profile fetch failed:", err);
    return {
      ok: false,
      message: "The Blizzard API isn't responding right now. Try again in a bit.",
    };
  }

  const color = classColor(profile.character_class?.name);
  const avatarUrl = avatarUrlFrom(media);

  let embed: EmbedBuilder;
  try {
    switch (activeTab) {
      case "s": {
        const stats = await blizzardClient.wowForever.characterStatistics(firstName, surname);
        embed = statsEmbed(name, profile, stats, color, avatarUrl);
        break;
      }
      case "t": {
        const specs = await blizzardClient.wowForever.characterSpecializations(firstName, surname);
        embed = talentEmbed(name, profile, specs, color, avatarUrl);
        break;
      }
      case "g": {
        const eq = await blizzardClient.wowForever.characterEquipments(firstName, surname);
        embed = gearEmbed(name, eq, color, profile, media);
        break;
      }
      case "d":
      case "e": {
        const [dungeons, achStats] = await Promise.all([
          optionally(blizzardClient.wowForever.characterEncounterDungeons(firstName, surname)),
          optionally(blizzardClient.wowForever.characterAchievementStatistics(firstName, surname)),
        ]);
        const encounterRows = collectRows(dungeons);
        const rows = encounterRows.length > 0 ? encounterRows : collectStatRows(achStats, false);
        const entered = dungeonsEnteredCount(achStats);
        const extra = entered != null ? `Total 5-player dungeons entered: **${entered}**` : null;
        const endgame = activeTab === "e";
        const title = endgame ? "55+ Dungeons" : "Dungeons";
        embed = await buildProgressEmbed(name, title, profile, rows, endgame, color, avatarUrl, extra);
        break;
      }
      case "r": {
        const [raids, achStats] = await Promise.all([
          optionally(blizzardClient.wowForever.characterEncounterRaids(firstName, surname)),
          optionally(blizzardClient.wowForever.characterAchievementStatistics(firstName, surname)),
        ]);
        const encounterRows = collectRows(raids);
        const rows = encounterRows.length > 0 ? encounterRows : collectStatRows(achStats, true);
        embed = await buildProgressEmbed(name, "Raids", profile, rows, false, color, avatarUrl);
        break;
      }
      default:
        embed = summaryEmbed(name, profile, color, avatarUrl);
    }
  } catch (err) {
    console.error(`details: tab "${activeTab}" failed:`, err);
    embed = baseCharacterEmbed(name, "Error", profile, color, avatarUrl).setDescription(
      `${profileHeaderLine(profile)}\n\n⚠️ Could not load this section right now.`,
    );
  }

  return {
    ok: true,
    embeds: [embed],
    components: buildToggleRows(name, activeTab),
  };
}

export async function openDetails(
  i: ChatInputCommandInteraction | StringSelectMenuInteraction,
  rawName: string,
  initialTab: TabKey = "0",
  ephemeral = false,
): Promise<void> {
  const name = rawName.trim();
  const row = q.getChar.get(i.guildId!, name);
  if (!row) {
    await i.reply({ content: `**${name}** isn't subscribed. Use /subscribe first.`, flags: EPHEMERAL });
    return;
  }

  await i.deferReply(ephemeral ? { flags: EPHEMERAL } : undefined);
  const result = await buildDetailsPayload(row.name, initialTab);
  if (!result.ok) {
    await i.editReply(result.message);
    return;
  }
  await i.editReply({ embeds: result.embeds, components: result.components });
}

export async function handleDetails(i: ChatInputCommandInteraction) {
  const name = i.options.getString("character", true);
  const depth = i.options.getString("detail") ?? "summary";
  const progression = (i.options.getString("progression") ?? undefined) as ProgressionMode | undefined;
  await openDetails(i, name, tabFromOptions(depth, progression), false);
}

export async function handleDetailsButton(i: ButtonInteraction): Promise<boolean> {
  const parsed = parseButtonCustomId(i.customId);
  if (!parsed || !i.guildId) return false;

  const row = q.getChar.get(i.guildId, parsed.name);
  if (!row) {
    await i.reply({ content: `**${parsed.name}** is no longer subscribed.`, flags: EPHEMERAL });
    return true;
  }

  await i.deferUpdate();
  const nextTab = nextTabFor(parsed.activeTab, parsed.clicked);
  const result = await buildDetailsPayload(row.name, nextTab);
  if (!result.ok) {
    await i.followUp({ content: result.message, flags: EPHEMERAL });
    return true;
  }
  await i.editReply({ embeds: result.embeds, components: result.components });
  return true;
}