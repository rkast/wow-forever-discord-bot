import "dotenv/config";

/** Local testing mode: skip Discord entirely and drive the same handlers from a terminal REPL. */
export const LOCAL_MODE = ["1", "true", "yes"].includes((process.env.LOCAL_MODE ?? "").toLowerCase());

const token = process.env.DISCORD_TOKEN;
if (!token && !LOCAL_MODE) throw new Error("DISCORD_TOKEN is not set");
export const TOKEN = token ?? "";

export const DB_PATH = process.env.DB_PATH ?? "./data/levelbot.db";
export const POLL_MINUTES = Number(process.env.POLL_MINUTES ?? 5);

/** Identity used by local mode (character rows are keyed by guild + owner). */
export const LOCAL_GUILD_ID = process.env.LOCAL_GUILD_ID ?? "local";
export const LOCAL_USER_ID = process.env.LOCAL_USER_ID ?? "local-user";

const clientId = process.env.BLIZZARD_CLIENT_ID;
const clientSecret = process.env.BLIZZARD_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  throw new Error(
    "BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET are not set (create them at develop.battle.net)",
  );
}
export const CLIENT_ID = clientId;
export const CLIENT_SECRET = clientSecret;

export type Region = "us" | "eu" | "kr" | "tw";
export const REGION = (process.env.BLIZZARD_REGION ?? "eu") as Region;