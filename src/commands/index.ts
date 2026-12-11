import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type Interaction,
} from "discord.js";
import { q } from "../db.js";
import { handleSetChannel, handleSubscribe, handleUnsubscribe } from "./subscribe.js";
import { handleLevels, handleLevelsButton, handleLevelsSelect } from "./levels.js";
import { handleDetails, handleDetailsButton } from "./details.js";

const EPHEMERAL = MessageFlags.Ephemeral;

// ---------------------------------------------------------------------------
// COMMAND DEFINITIONS
// ---------------------------------------------------------------------------
export const commands = [
  new SlashCommandBuilder()
    .setName("setchannel")
    .setDescription("Set the channel for level-up announcements")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addChannelOption((o) =>
      o
        .setName("channel")
        .setDescription("Channel to post announcements in")
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("subscribe")
    .setDescription("Subscribe a character to level-up announcements")
    .setDMPermission(false)
    .addStringOption((o) => o.setName("name").setDescription("First name").setRequired(true))
    .addStringOption((o) => o.setName("surname").setDescription("Surname").setRequired(true)),
  new SlashCommandBuilder()
    .setName("unsubscribe")
    .setDescription("Remove a character from level-up announcements")
    .setDMPermission(false)
    .addStringOption((o) =>
      o.setName("character").setDescription("Character name").setRequired(true).setAutocomplete(true),
    ),
  new SlashCommandBuilder()
    .setName("details")
    .setDescription("Show details of a subscribed character")
    .setDMPermission(false)
    .addStringOption((o) =>
      o.setName("character").setDescription("Character name").setRequired(true).setAutocomplete(true),
    )
    .addStringOption((o) =>
      o
        .setName("detail")
        .setDescription("How much detail to show")
        .addChoices(
          { name: "Summary", value: "summary" },
          { name: "+ Combat stats", value: "combat" },
          { name: "+ Combat stats & talents", value: "full" },
        ),
    )
    .addStringOption((o) =>
      o
        .setName("progression")
        .setDescription("Boss kill progression to include")
        .addChoices(
          { name: "All dungeons", value: "dungeons" },
          { name: "Endgame dungeons (55+)", value: "endgame" },
          { name: "Raids", value: "raids" },
          { name: "All dungeons & raids", value: "everything" },
        ),
    ),
  new SlashCommandBuilder()
    .setName("levels")
    .setDescription("List all subscribed characters and their levels")
    .setDMPermission(false),
].map((c) => c.toJSON());

async function handleAutocomplete(i: AutocompleteInteraction) {
  if ((i.commandName !== "unsubscribe" && i.commandName !== "details") || !i.guildId) return;
  const focused = i.options.getFocused();
  const rows = q.ownedLike.all(i.guildId, i.user.id, `${focused}%`);
  await i.respond(rows.map((r: { name: string }) => ({ name: r.name, value: r.name })));
}

export async function handleInteraction(interaction: Interaction) {
  try {
    if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction);
      return;
    }
    if (interaction.isButton()) {
      if (await handleDetailsButton(interaction)) return;
      await handleLevelsButton(interaction);
      return;
    }
    if (interaction.isStringSelectMenu()) {
      await handleLevelsSelect(interaction);
      return;
    }
    if (!interaction.isChatInputCommand()) return;

    switch (interaction.commandName) {
      case "setchannel":
        return await handleSetChannel(interaction);
      case "subscribe":
        return await handleSubscribe(interaction);
      case "unsubscribe":
        return await handleUnsubscribe(interaction);
      case "details":
        return await handleDetails(interaction);
      case "levels":
        return await handleLevels(interaction);
    }
  } catch (err) {
    console.error("Interaction error:", err);
    if (interaction.isRepliable()) {
      const msg = { content: "Something went wrong.", flags: EPHEMERAL } as const;
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply(msg).catch(() => {});
    }
  }
}