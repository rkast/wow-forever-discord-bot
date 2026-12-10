import type { KillMap } from "./db.js";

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

export function flattenKills(dungeons?: EncounterData, raids?: EncounterData): KillMap {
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
  return map;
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
  const names: string[] = [];
  for (const [key, entry] of Object.entries(current)) {
    if (entry.count > (previous[key]?.count ?? 0)) names.push(entry.name);
  }
  return names;
}