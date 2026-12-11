import type {
  ForeverCharacterAchievementStatistics,
  ForeverCharacterEquipment,
  ForeverCharacterMedia,
} from "@pinta365/blizzard_api/wow-forever";
import type { EquippedMap, KillMap } from "./db.js";

export function isNotFound(err: unknown): boolean {
  return (err as { statusCode?: number })?.statusCode === 404;
}

/**
 * Split a "Name Surname" display name into its parts.
 * WoW Forever is realmless — characters are identified by name + surname only.
 */
export function splitName(fullName: string): [string, string] {
  const [name, surname] = fullName.split(" ");
  return [name ?? "", surname ?? ""];
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
export const truncate = (s: string, max: number): string =>
  s.length <= max ? s : `${s.slice(0, max - 1)}…`;
export const round1 = (n: number): string => String(Math.round(n * 10) / 10);

/** The slice of the encounters responses we read (structural, so the dungeon and raid shapes both fit). */
export interface EncounterData {
  expansions?: {
    instances: {
      instance: { id: number; name: string | null };
      modes: {
        difficulty?: unknown;
        progress: {
          completed_count: number;
          total_count: number;
          encounters: { encounter: { id: number; name: string | null }; completed_count: number }[];
        };
      }[];
    }[];
  }[];
}

/** Forever's difficulty field is typed loosely; normalise whatever shape it arrives in to a label. */
export function difficultyLabel(difficulty: unknown): string {
  if (typeof difficulty === "string") return difficulty;
  if (typeof difficulty === "object" && difficulty !== null) {
    const d = difficulty as { name?: unknown; type?: unknown };
    if (typeof d.name === "string" && d.name) return d.name;
    if (typeof d.type === "string" && d.type) return d.type;
  }
  return "";
}

export function flattenKills(
  dungeons?: EncounterData,
  raids?: EncounterData,
  achStats?: ForeverCharacterAchievementStatistics,
): KillMap {
  const map: KillMap = {};
  for (const data of [dungeons, raids]) {
    for (const expansion of data?.expansions ?? []) {
      for (const { instance, modes } of expansion.instances) {
        const instanceName = instance.name ?? "Unknown";
        for (const mode of modes) {
          const difficulty = difficultyLabel(mode.difficulty);
          for (const entry of mode.progress.encounters) {
            if (entry.completed_count <= 0) continue;
            const key = `${entry.encounter.id}:${difficulty}`;
            const existing = map[key];
            if (existing) existing.count += entry.completed_count;
            else
              map[key] = {
                name: entry.encounter.name ?? "Unknown",
                instance: instanceName,
                count: entry.completed_count,
              };
          }
        }
      }
    }
  }
  if (Object.keys(map).length > 0) return map;

  // WoW Forever currently leaves encounters/dungeons & encounters/raids empty,
  // but populates boss kills under achievement statistics ("Dungeons & Raids" -> "Boss Kills").
  for (const stat of extractBossKillStats(achStats)) {
    map[`stat:${stat.id}`] = {
      name: stat.boss,
      instance: stat.instance,
      count: stat.count,
    };
  }
  return map;
}

const BOSS_STAT_RE = /^(.*?)\s+kills?\s+\(([^)]+)\)\s*$/i;

export interface BossKillStat {
  id: number;
  boss: string;
  instance: string;
  count: number;
}

export function extractBossKillStats(
  achStats: ForeverCharacterAchievementStatistics | undefined,
): BossKillStat[] {
  if (!achStats) return [];
  const cat = achStats.categories.find(
    (c) => c.id === 14807 || c.name.toLowerCase() === "dungeons & raids",
  );
  if (!cat) return [];

  const results: BossKillStat[] = [];
  for (const sub of cat.sub_categories ?? []) {
    if (sub.id !== 14821 && !sub.name.toLowerCase().includes("boss")) continue;
    for (const s of sub.statistics) {
      if (s.quantity <= 0) continue;
      const m = BOSS_STAT_RE.exec(s.name);
      results.push({
        id: s.id,
        boss: m?.[1]?.trim() || s.name,
        instance: m?.[2]?.trim() || sub.name,
        count: s.quantity,
      });
    }
  }
  return results;
}

export function dungeonsEnteredCount(
  achStats: ForeverCharacterAchievementStatistics | undefined,
): number | null {
  const cat = achStats?.categories.find(
    (c) => c.id === 14807 || c.name.toLowerCase() === "dungeons & raids",
  );
  const stat = cat?.statistics?.find(
    (s) => s.id === 932 || s.name.toLowerCase().includes("dungeons entered"),
  );
  return stat ? stat.quantity : null;
}

export const RAID_INSTANCE_NAMES = new Set([
  "molten core",
  "onyxia's lair",
  "blackwing lair",
  "zul'gurub",
  "ruins of ahn'qiraj",
  "temple of ahn'qiraj",
  "ahn'qiraj",
  "naxxramas",
]);

export function isRaidInstance(name: string): boolean {
  return RAID_INSTANCE_NAMES.has(name.toLowerCase());
}

export function totalKills(map: KillMap): number {
  let sum = 0;
  for (const entry of Object.values(map)) sum += entry.count;
  return sum;
}

export function parseProgress(json: string | null): KillMap {
  if (!json) return {};
  try {
    return JSON.parse(json) as KillMap;
  } catch {
    return {};
  }
}

/** Names of encounters whose completed count grew between two snapshots. */
export function newKillNames(previous: KillMap, current: KillMap): string[] {
  const hasStatBaseline = Object.keys(previous).some((k) => k.startsWith("stat:"));
  const names: string[] = [];
  for (const [key, entry] of Object.entries(current)) {
    // Backfill stat:* boss kills silently when migrating from an older empty encounter snapshot.
    if (key.startsWith("stat:") && !hasStatBaseline) continue;
    if (entry.count > (previous[key]?.count ?? 0)) names.push(entry.name);
  }
  return names;
}

export const CLASS_COLORS: Record<string, number> = {
  warrior: 0xc69b6d,
  paladin: 0xf48cba,
  hunter: 0xaad372,
  rogue: 0xfff468,
  priest: 0xffffff,
  shaman: 0x0070dd,
  mage: 0x3fc7eb,
  warlock: 0x8788ee,
  druid: 0xff7c0a,
};

export function classColor(className: string | null | undefined, fallback = 0x2b6cb0): number {
  if (!className) return fallback;
  return CLASS_COLORS[className.toLowerCase()] ?? fallback;
}

export function avatarUrlFrom(media: ForeverCharacterMedia | undefined): string | null {
  const assets = media?.assets;
  if (!assets?.length) return null;
  return (
    assets.find((a) => a.key === "avatar")?.value ??
    assets.find((a) => a.key === "inset")?.value ??
    assets[0]?.value ??
    null
  );
}

export function flattenEquipped(eq: ForeverCharacterEquipment | undefined): EquippedMap | null {
  if (!eq) return null;
  const map: EquippedMap = {};
  for (const item of eq.equipped_items) {
    map[item.slot.type] = {
      id: item.item.id,
      name: item.name,
      quality: item.quality.type,
    };
  }
  return map;
}

export function parseEquipped(json: string | null): EquippedMap {
  if (!json) return {};
  try {
    return JSON.parse(json) as EquippedMap;
  } catch {
    return {};
  }
}

export interface LootDrop {
  name: string;
  quality: "EPIC" | "LEGENDARY";
}

/** Newly equipped epic or legendary items, deduplicated against all previously equipped item IDs. */
export function newNotableLoot(previous: EquippedMap, current: EquippedMap): LootDrop[] {
  const prevIds = new Set(Object.values(previous).map((e) => e.id));
  const seenNewIds = new Set<number>();
  const drops: LootDrop[] = [];
  for (const entry of Object.values(current)) {
    if (prevIds.has(entry.id) || seenNewIds.has(entry.id)) continue;
    if (entry.quality === "EPIC" || entry.quality === "LEGENDARY") {
      seenNewIds.add(entry.id);
      drops.push({ name: entry.name, quality: entry.quality });
    }
  }
  return drops;
}