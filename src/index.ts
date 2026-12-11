import { createInterface } from "node:readline";
import { Client, EmbedBuilder, GatewayIntentBits, type Interaction } from "discord.js";
import {
  DB_PATH,
  LOCAL_GUILD_ID,
  LOCAL_MODE,
  LOCAL_USER_ID,
  POLL_MINUTES,
  TOKEN,
} from "./config.js";
import { commands, handleInteraction } from "./commands/index.js";
import { pollCharacters } from "./poller.js";

// ---------------------------------------------------------------------------
// LOCAL MODE
//
// A terminal REPL that drives the real command handlers with fake
// interactions, so every command (and the poller) can be exercised without
// Discord. Enable with LOCAL_MODE=true in .env; type /help once you're in.
// ---------------------------------------------------------------------------

type Options = Record<string, string>;

/** A command reply, narrowed to the parts worth printing in a terminal. */
interface LocalPayload {
  content?: string;
  embeds?: EmbedBuilder[];
  components?: Array<{
    toJSON(): { components?: Array<{ label?: string; placeholder?: string; custom_id?: string }> };
  }>;
}

interface RenderableEmbed {
  title?: string;
  description?: string;
  fields?: Array<{ name: string; value: string }>;
  footer?: { text?: string };
}

/** Render an embed roughly the way Discord would, as plain text. */
function renderEmbed(embed: EmbedBuilder): string {
  const j = embed.toJSON() as unknown as RenderableEmbed;
  const lines: string[] = [];
  if (j.title) lines.push(`── ${j.title} ──`);
  if (j.description) lines.push(j.description);
  for (const field of j.fields ?? []) lines.push(`${field.name}: ${field.value}`);
  if (j.footer?.text) lines.push(`(${j.footer.text})`);
  return lines.join("\n");
}

function printPayload(payload: string | LocalPayload): void {
  if (typeof payload === "string") {
    console.log(payload);
    return;
  }
  if (payload.content) console.log(payload.content);
  for (const embed of payload.embeds ?? []) console.log(renderEmbed(embed));
  for (const row of payload.components ?? []) {
    const labels = (row.toJSON().components ?? [])
      .map((c) => `[${c.label ?? c.placeholder ?? "?"}]`)
      .join(" ");
    if (labels) console.log(labels);
  }
}

/** Stand-in for ChatInputCommandInteraction, backed by parsed `key=value` args. */
function makeChatInteraction(commandName: string, opts: Options): Interaction {
  const i = {
    commandName,
    guildId: LOCAL_GUILD_ID,
    user: { id: LOCAL_USER_ID },
    memberPermissions: undefined,
    deferred: false,
    replied: false,
    options: {
      getString: (name: string): string | null => opts[name] ?? null,
      getChannel: (name: string): { id: string } => ({ id: opts[name] ?? "" }),
    },
    isChatInputCommand: (): boolean => true,
    isAutocomplete: (): boolean => false,
    isButton: (): boolean => false,
    isStringSelectMenu: (): boolean => false,
    isRepliable: (): boolean => true,
    deferReply: async (): Promise<void> => {
      i.deferred = true;
    },
    reply: async (payload: string | LocalPayload): Promise<void> => {
      i.replied = true;
      printPayload(payload);
    },
    editReply: async (payload: string | LocalPayload): Promise<void> => {
      printPayload(payload);
    },
    followUp: async (payload: string | LocalPayload): Promise<void> => {
      printPayload(payload);
    },
  };
  return i as unknown as Interaction;
}

/** Stand-in for AutocompleteInteraction. */
function makeAutocompleteInteraction(commandName: string, focused: string): Interaction {
  const i = {
    commandName,
    guildId: LOCAL_GUILD_ID,
    user: { id: LOCAL_USER_ID },
    options: {
      getFocused: (): string => focused,
    },
    isChatInputCommand: (): boolean => false,
    isAutocomplete: (): boolean => true,
    isButton: (): boolean => false,
    isStringSelectMenu: (): boolean => false,
    isRepliable: (): boolean => false,
    respond: async (rows: Array<{ name: string; value: string }>): Promise<void> => {
      if (rows.length === 0) {
        console.log("(no matches)");
        return;
      }
      for (const row of rows) console.log(`  ${row.name}`);
    },
  };
  return i as unknown as Interaction;
}

/** Stand-in for the Discord client: "announcing" just prints to the console. */
const localClient = {
  channels: {
    fetch: async (
      _channelId: string,
    ): Promise<{ isSendable(): boolean; send(msg: LocalPayload): Promise<void> }> => ({
      isSendable: () => true,
      send: async (msg: LocalPayload): Promise<void> => {
        console.log("\n[announcement]");
        printPayload(msg);
      },
    }),
  },
} as unknown as Client;

/** Parse `key=value` pairs; values may be single/double-quoted to contain spaces. */
function parseArgs(input: string): Options {
  const args: Options = {};
  const re = /(\w+)=(?:"([^"]*)"|'([^']*)'|(\S*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    args[m[1] ?? ""] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return args;
}

/** Required options (per the real command definitions) that are missing from `args`. */
function missingRequired(commandName: string, args: Options): string[] {
  const def = commands.find((c) => c.name === commandName);
  if (!def) return [];
  return (def.options ?? [])
    .filter((o) => o.required && args[o.name] == null)
    .map((o) => o.name);
}

function printHelp(): void {
  console.log(`
Local commands (same options as in Discord — typed as key=value, quote values with spaces):
  /subscribe name=<first> surname=<last>
  /unsubscribe character=<name>
  /details character=<name> [detail=summary|combat|full] [progression=dungeons|endgame|raids|everything]
  /levels
  /setchannel channel=<any id>
  /poll                          run one poll cycle now; announcements print here
  /autocomplete <command> <query>
  /help
  exit                           leave

Storage uses guild "${LOCAL_GUILD_ID}" / user "${LOCAL_USER_ID}" (override with LOCAL_GUILD_ID / LOCAL_USER_ID).`);
}

async function handleLine(line: string): Promise<void> {
  const m = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(line);
  if (!m) {
    console.log(`Can't parse "${line}". Commands look like /subscribe name=X surname=Y — or /help.`);
    return;
  }
  const name = m[1] ?? "";
  const rest = m[2] ?? "";

  if (name === "help") {
    printHelp();
    return;
  }
  if (name === "poll") {
    console.log("Polling…");
    await pollCharacters(localClient);
    console.log("Done.");
    return;
  }
  if (name === "autocomplete") {
    const [cmd, ...query] = rest.split(/\s+/);
    await handleInteraction(makeAutocompleteInteraction(cmd ?? "", query.join(" ")));
    return;
  }
  if (!commands.some((c) => c.name === name)) {
    console.log(`Unknown command /${name}. Type /help for the list.`);
    return;
  }

  const args = parseArgs(rest);
  const missing = missingRequired(name, args);
  if (missing.length > 0) {
    console.log(`Missing required option(s): ${missing.join(", ")}`);
    return;
  }
  await handleInteraction(makeChatInteraction(name, args));
}

async function startLocal(): Promise<void> {
  console.log("forever-tracker — LOCAL MODE (no Discord)");
  console.log(`DB: ${DB_PATH}`);
  printHelp();

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "> ",
  });

  rl.prompt();
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed === "exit" || trimmed === "quit") {
      rl.close();
      return;
    }
    void handleLine(trimmed).finally(() => rl.prompt());
  });
  rl.on("close", () => {
    console.log("Bye.");
    process.exit(0);
  });
}

// ---------------------------------------------------------------------------
// DISCORD MODE — the normal boot: connect, register commands, poll.
// ---------------------------------------------------------------------------

function startDiscord(): void {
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
}

if (LOCAL_MODE) {
  void startLocal();
} else {
  startDiscord();
}