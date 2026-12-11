import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DB_PATH } from "./config.js";

/** Boss-kill progress, flattened to one entry per encounter (+ difficulty), keyed stably for diffs. */
export type KillMap = Record<string, { name: string; instance: string; count: number }>;

/** Equipped items snapshot keyed by slot type, used to diff newly equipped epic/legendary drops. */
export type EquippedMap = Record<string, { id: number; name: string; quality: string }>;

mkdirSync(dirname(DB_PATH), { recursive: true });
export const db: Database.Database = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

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

// Columns added by the /details and progression-tracking features. Safe to re-run.
const existingColumns = new Set(
  db.prepare<[], { name: string }>("PRAGMA table_info(characters)").all().map((c) => c.name),
);
for (const [column, ddl] of [
  ["race", "race TEXT"],
  ["class", "class TEXT"],
  ["item_level", "item_level INTEGER"],
  ["kills", "kills INTEGER NOT NULL DEFAULT 0"],
  ["progress", "progress TEXT"],
  ["equipped", "equipped TEXT"],
] as const) {
  if (!existingColumns.has(column)) db.exec(`ALTER TABLE characters ADD COLUMN ${ddl}`);
}

export interface CharacterRow {
  guild_id: string;
  name: string;
  owner_id: string;
  level: number;
  race: string | null;
  class: string | null;
  item_level: number | null;
  kills: number;
  /** JSON of the last-seen KillMap; null until the first scan after this feature shipped. */
  progress: string | null;
  /** JSON of the last-seen EquippedMap; null until the first scan after this feature shipped. */
  equipped: string | null;
}

export const q: {
  getChar: Database.Statement<[string, string], CharacterRow>;
  insertChar: Database.Statement;
  updateChar: Database.Statement;
  deleteChar: Database.Statement;
  listGuild: Database.Statement<[string], CharacterRow>;
  listAll: Database.Statement<[], CharacterRow>;
  ownedLike: Database.Statement<[string, string, string], { name: string }>;
  setChannel: Database.Statement;
  getChannel: Database.Statement<[string], { channel_id: string }>;
} = {
  getChar: db.prepare<[string, string], CharacterRow>(
    "SELECT * FROM characters WHERE guild_id = ? AND name = ?",
  ),
  insertChar: db.prepare(
    `INSERT INTO characters (guild_id, name, owner_id, level, race, class, item_level, kills, progress, equipped)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ),
  updateChar: db.prepare(
    `UPDATE characters
        SET level = ?, race = ?, class = ?, item_level = ?, kills = ?, progress = ?, equipped = ?
      WHERE guild_id = ? AND name = ?`,
  ),
  deleteChar: db.prepare("DELETE FROM characters WHERE guild_id = ? AND name = ?"),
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