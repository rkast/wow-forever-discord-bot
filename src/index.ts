import { Client, GatewayIntentBits } from "discord.js";
import { TOKEN, POLL_MINUTES } from "./config.js";
import { commands, handleInteraction } from "./commands/index.js";
import { pollCharacters } from "./poller.js";

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once("clientReady", async (c) => {
  await c.application.commands.set(commands);
  console.log(`Logged in as ${c.user.tag}`);
  void pollCharacters(c);
  setInterval(() => void pollCharacters(c), POLL_MINUTES * 60_000);
});

client.on("interactionCreate", (interaction) => {
  void handleInteraction(interaction);
});

void client.login(TOKEN);