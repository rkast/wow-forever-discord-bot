import { EmbedBuilder, type Client } from "discord.js";
import { q, type CharacterRow, type KillMap } from "./db.js";
import { blizzardClient, fetchSnapshot, optionally, type Snapshot } from "./blizzard.js";
import {
  avatarUrlFrom,
  classColor,
  newKillNames,
  newNotableLoot,
  parseEquipped,
  parseProgress,
  splitName,
  totalKills,
} from "./util.js";

let polling = false;

const LEVEL_MILESTONES: readonly { level: number; text: string }[] = [
  { level: 10, text: "Officially on the radar — talent trees unlocked and the real journey begins!" },
  { level: 20, text: "Hitting stride at level 20 — class quests and early dungeons await!" },
  { level: 40, text: "Level 40 — mount time! No more walking across Azeroth on foot." },
  { level: 58, text: "Level 58 — knocking on the doors of Blackrock Mountain and endgame raids!" },
  { level: 60, text: "DING 60! Max level reached — welcome to the endgame!" },
];

const INSTANCE_MILESTONES: readonly { match: string; key: string; text: string }[] = [
  {
    match: "molten core",
    key: "mc",
    text: "First expedition into **Molten Core**! Watch out for Ragnaros.",
  },
  {
    match: "onyxia",
    key: "onyxia",
    text: "First taste of **Onyxia's Lair**! More dots, and watch for deep breaths.",
  },
  {
    match: "blackrock spire",
    key: "brs",
    text: "First foray into **Blackrock Spire** — endgame dungeon grinding begins!",
  },
];

export function levelMilestoneText(level: number): string | null {
  return LEVEL_MILESTONES.find((m) => m.level === level)?.text ?? null;
}

function collectMilestones(row: CharacterRow, snap: Snapshot, prevKills: KillMap): string[] {
  const flavor: string[] = [];

  // Pick the highest level milestone crossed since the previous poll.
  const crossed = [...LEVEL_MILESTONES]
    .reverse()
    .find((m) => row.level < m.level && snap.level >= m.level);
  if (crossed) flavor.push(crossed.text);

  if (row.progress != null) {
    const hasStatBaseline = Object.keys(prevKills).some((k) => k.startsWith("stat:"));
    const prevInstances = new Set(Object.values(prevKills).map((k) => k.instance.toLowerCase()));
    const seenMilestoneKeys = new Set<string>();
    for (const [key, entry] of Object.entries(snap.kills)) {
      if (key.startsWith("stat:") && !hasStatBaseline) continue;
      if (entry.count <= (prevKills[key]?.count ?? 0)) continue;
      const instLower = entry.instance.toLowerCase();
      const milestone = INSTANCE_MILESTONES.find((m) => instLower.includes(m.match));
      if (!milestone || seenMilestoneKeys.has(milestone.key)) continue;
      const hadBefore = [...prevInstances].some((name) => name.includes(milestone.match));
      if (!hadBefore) {
        seenMilestoneKeys.add(milestone.key);
        flavor.push(milestone.text);
      }
    }
  }

  return flavor;
}

interface DiffSummary {
  changes: string[];
  flavor: string[];
}

/** What changed between the stored row and a fresh snapshot — one line per kind of change. */
function diffSnapshot(row: CharacterRow, snap: Snapshot): DiffSummary {
  const changes: string[] = [];
  if (snap.level > row.level) changes.push(`leveled up: **${row.level} → ${snap.level}**`);
  // A null stored value means "never scanned since this feature shipped" — backfill silently.
  if (snap.itemLevel != null && row.item_level != null && snap.itemLevel > row.item_level) {
    changes.push(`item level **${row.item_level} → ${snap.itemLevel}**`);
  }
  if (row.equipped != null && snap.equipped != null) {
    const drops = newNotableLoot(parseEquipped(row.equipped), snap.equipped);
    if (drops.length > 0) {
      const formatted = drops.slice(0, 5).map((d) => {
        const tag = d.quality === "LEGENDARY" ? "🟧 **LEGENDARY**" : "🟪 **Epic**";
        return `${tag} ${d.name}`;
      });
      const more = drops.length > 5 ? ` (+${drops.length - 5} more)` : "";
      changes.push(`new loot equipped: ${formatted.join(", ")}${more}`);
    }
  }
  const prevKills = parseProgress(row.progress);
  if (row.progress != null) {
    const names = newKillNames(prevKills, snap.kills);
    if (names.length > 0) {
      const shown = names.slice(0, 5).join(", ");
      const more = names.length > 5 ? ` (+${names.length - 5} more)` : "";
      changes.push(`new boss kill${names.length > 1 ? "s" : ""}: **${shown}**${more}`);
    }
  }
  const flavor = collectMilestones(row, snap, prevKills);
  return { changes, flavor };
}

export async function pollCharacters(client: Client) {
  if (polling) return; // don't overlap runs
  polling = true;
  try {
    const rows = q.listAll.all();
    const BATCH = 5; // be polite to the data source

    for (let n = 0; n < rows.length; n += BATCH) {
      await Promise.all(
        rows.slice(n, n + BATCH).map(async (row: CharacterRow) => {
          const result = await fetchSnapshot(row.name);
          if (result.status !== "ok") return;
          const snap = result.snapshot;
          const { changes, flavor } = diffSnapshot(row, snap);
          const equippedJson = snap.equipped != null ? JSON.stringify(snap.equipped) : row.equipped;
          q.updateChar.run(
            snap.level,
            snap.race || row.race,
            snap.class || row.class,
            snap.itemLevel ?? row.item_level,
            totalKills(snap.kills),
            JSON.stringify(snap.kills),
            equippedJson,
            row.guild_id,
            row.name,
          );
          if (changes.length > 0) await announce(client, row, snap, changes, flavor);
        }),
      );
    }
  } catch (err) {
    console.error("Poll error:", err);
  } finally {
    polling = false;
  }
}

/** All of a character's changes from one scan, combined into a single embed announcement. */
async function announce(
  client: Client,
  row: CharacterRow,
  snap: Snapshot,
  changes: string[],
  flavor: string[],
) {
  const cfg = q.getChannel.get(row.guild_id);
  if (!cfg) return;
  try {
    const channel = await client.channels.fetch(cfg.channel_id);
    if (!channel?.isSendable()) return;

    const [firstName, surname] = splitName(row.name);
    const media = await optionally(blizzardClient.wowForever.characterMedia(firstName, surname));
    const avatarUrl = avatarUrlFrom(media);

    const lines = changes.map((c) => `• ${c}`);
    if (flavor.length > 0) {
      lines.push("", ...flavor.map((f) => `> ✨ *${f}*`));
    }

    const title = snap.level > row.level ? `${row.name} — Level ${snap.level}!` : `${row.name} — Progress Update`;
    const footerParts = [
      [snap.race || row.race, snap.class || row.class].filter(Boolean).join(" "),
      snap.itemLevel != null ? `iLvl ${snap.itemLevel}` : "",
    ].filter(Boolean);

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(classColor(snap.class || row.class))
      .setDescription(lines.join("\n"));
    if (avatarUrl) embed.setThumbnail(avatarUrl);
    if (footerParts.length > 0) embed.setFooter({ text: footerParts.join(" · ") });

    await channel.send({
      content: `🎉 **${row.name}** (<@${row.owner_id}>)`,
      embeds: [embed],
    });
  } catch (err) {
    console.warn(`Failed to announce in guild ${row.guild_id}:`, err);
  }
}