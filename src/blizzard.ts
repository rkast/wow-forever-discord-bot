import { createClient } from "@pinta365/blizzard_api";
import { CLIENT_ID, CLIENT_SECRET, REGION } from "./config.js";
import { isNotFound, splitName, flattenKills, flattenEquipped } from "./util.js";
import type { EquippedMap, KillMap } from "./db.js";

// ---------------------------------------------------------------------------
// DATA SOURCE: WoW: Forever via @pinta365/blizzard_api
//
// Forever characters are realmless: a first name plus a surname, unique per region.
// A character only appears in the API from level 10, and only after logging out.
// Everything is a snapshot taken at the last logout.
// ---------------------------------------------------------------------------
export const blizzardClient = createClient({
  region: REGION,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
});

/** Encounters are best-effort: a 404 there shouldn't sink the whole snapshot. */
export async function optionally<T>(p: Promise<T>): Promise<T | undefined> {
  return p.catch((err: unknown) => {
    if (isNotFound(err)) return undefined;
    throw err;
  });
}

/** Boss-kill progress + gear + vitals snapshot for one character. */
export interface Snapshot {
  level: number;
  race: string;
  class: string;
  itemLevel: number | null;
  kills: KillMap;
  equipped: EquippedMap | null;
}

export type SnapshotResult =
  | { status: "ok"; snapshot: Snapshot }
  | { status: "not_found" } // 404: typo, or not yet visible (see notes)
  | { status: "error" };

/**
 * Fetch a character's profile plus its dungeon, raid, and equipped gear in one go.
 * A 404 on the profile means "not found"; other failures are transient.
 */
export async function fetchSnapshot(fullName: string): Promise<SnapshotResult> {
  const [name, surname] = splitName(fullName);
  try {
    const [profile, dungeons, raids, achStats, equipment] = await Promise.all([
      blizzardClient.wowForever.characterProfile(name, surname),
      optionally(blizzardClient.wowForever.characterEncounterDungeons(name, surname)),
      optionally(blizzardClient.wowForever.characterEncounterRaids(name, surname)),
      optionally(blizzardClient.wowForever.characterAchievementStatistics(name, surname)),
      optionally(blizzardClient.wowForever.characterEquipments(name, surname)),
    ]);
    return {
      status: "ok",
      snapshot: {
        level: Number(profile.level),
        race: profile.race?.name ?? "",
        class: profile.character_class?.name ?? "",
        // Both item levels can be missing on some characters; keep whichever exists.
        itemLevel: profile.average_item_level ?? profile.equipped_item_level ?? null,
        kills: flattenKills(dungeons, raids, achStats),
        equipped: flattenEquipped(equipment),
      },
    };
  } catch (err) {
    if (isNotFound(err)) return { status: "not_found" };
    console.warn(`fetchSnapshot(${fullName}) failed:`, err);
    return { status: "error" };
  }
}

// --- Endgame dungeon detection (level 55+) ---------------------------------
// The Forever journal indexes are empty for now, so the instance lookup may fail;
// fall back to a name list of the Classic dungeons with a 55+ level requirement.

const instanceMinLevel = new Map<number, number | undefined>();

async function minLevelOf(instanceId: number): Promise<number | undefined> {
  if (instanceMinLevel.has(instanceId)) return instanceMinLevel.get(instanceId);
  let level: number | undefined;
  try {
    const instance = await blizzardClient.wowForever.journalInstance(instanceId);
    if (typeof instance.minimum_level === "number") level = instance.minimum_level;
  } catch {
    // Journal unavailable — the name fallback below covers us.
  }
  instanceMinLevel.set(instanceId, level);
  return level;
}

const ENDGAME_DUNGEON_NAMES = new Set([
  "blackrock spire",
  "upper blackrock spire",
  "blackrock depths",
  "dire maul",
  "stratholme",
  "scholomance",
]);

export async function isEndgameDungeon(instance: {
  id: number;
  name: string | null;
}): Promise<boolean> {
  if (instance.id > 0) {
    const level = await minLevelOf(instance.id);
    if (level !== undefined) return level >= 55;
  }
  return ENDGAME_DUNGEON_NAMES.has((instance.name ?? "").toLowerCase());
}