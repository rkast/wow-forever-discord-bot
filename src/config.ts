import "dotenv/config";

const token = process.env.DISCORD_TOKEN;
if (!token) throw new Error("DISCORD_TOKEN is not set");
export const TOKEN = token;

export const DB_PATH = process.env.DB_PATH ?? "./data/levelbot.db";
export const POLL_MINUTES = Number(process.env.POLL_MINUTES ?? 5);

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