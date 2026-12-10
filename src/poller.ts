import type { Client } from "discord.js";
import { q, type CharacterRow } from "./db.js";
import { fetchSnapshot, type Snapshot } from "./blizzard.js";
import { parseProgress, newKillNames, totalKills } from "./util.js";

let polling = false;

/** What changed between the stored row and a fresh snapshot — one line per kind of change. */
function diffSnapshot(row: CharacterRow, snap: Snapshot): string[] {
  const changes: string[] = [];
  if (snap.level > row.level) changes.push(`leveled up: **${row.level} → ${snap.level}**`);
  // A null stored value means "never scanned since this feature shipped" — backfill silently.
  if (snap.itemLevel != null && row.item_level != null && snap.itemLevel > row.item_level) {
    changes.push(`item level **${row.item_level} → ${snap.itemLevel}**`);
  }
  if (row.progress != null) {
    const names = newKillNames(parseProgress(row.progress), snap.kills);
    if (names.length > 0) {
      const shown = names.slice(0, 5).join(", ");
      const more = names.length > 5 ? ` (+${names.length - 5} more)` : "";
      changes.push(`new boss kill${names.length > 1 ? "s" : ""}: **${shown}**${more}`);
    }
  }
  return changes;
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
          const changes = diffSnapshot(row, snap);
          q.updateChar.run(
            snap.level,
            snap.race || row.race,
            snap.class || row.class,
            snap.itemLevel ?? row.item_level,
            totalKills(snap.kills),
            JSON.stringify(snap.kills),
            row.guild_id,
            row.name,
          );
          if (changes.length > 0) await announce(client, row, changes);
        }),
      );
    }
  } catch (err) {
    console.error("Poll error:", err);
  } finally {
    polling = false;
  }
}

/** All of a character's changes from one scan, combined into a single message. */
async function announce(client: Client, row: CharacterRow, changes: string[]) {
  const cfg = q.getChannel.get(row.guild_id);
  if (!cfg) return;
  try {
    const channel = await client.channels.fetch(cfg.channel_id);
    if (!channel?.isSendable()) return;
    const content =
      changes.length === 1
        ? `🎉 **${row.name}** (<@${row.owner_id}>) — ${changes[0]}`
        : `🎉 **${row.name}** (<@${row.owner_id}>) — progress update:\n${changes
            .map((c) => `• ${c}`)
            .join("\n")}`;
    await channel.send({ content });
  } catch (err) {
    console.warn(`Failed to announce in guild ${row.guild_id}:`, err);
  }
}