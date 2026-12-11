import { MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction } from "discord.js";
import { q } from "../db.js";
import { fetchSnapshot } from "../blizzard.js";
import { levelMilestoneText } from "../poller.js";
import { cap, totalKills } from "../util.js";

const EPHEMERAL = MessageFlags.Ephemeral;

export async function handleSetChannel(i: ChatInputCommandInteraction) {
  const channel = i.options.getChannel("channel", true);
  q.setChannel.run(i.guildId!, channel.id);
  await i.reply({
    content: `Level-up announcements will be posted in <#${channel.id}>.`,
    flags: EPHEMERAL,
  });
}

export async function handleSubscribe(i: ChatInputCommandInteraction) {
  await i.deferReply({ flags: EPHEMERAL });
  const first = i.options.getString("name", true).trim();
  const surname = i.options.getString("surname", true).trim();
  if (!first || !surname || /\s/.test(first + surname)) {
    await i.editReply("Please give a single first name and a single surname.");
    return;
  }
  const name = `${cap(first)} ${cap(surname)}`;

  if (q.getChar.get(i.guildId!, name)) {
    await i.editReply(`**${name}** is already subscribed.`);
    return;
  }

  const result = await fetchSnapshot(name);
  if (result.status === "not_found") {
    await i.editReply(
      `Couldn't find **${name}**. Check the spelling. Characters only show up in the API ` +
        `from level 10, and after they have logged out at least once.`,
    );
    return;
  }
  if (result.status === "error") {
    await i.editReply("The Blizzard API isn't responding right now. Try again in a bit.");
    return;
  }

  const snap = result.snapshot;
  q.insertChar.run(
    i.guildId!,
    name,
    i.user.id,
    snap.level,
    snap.race,
    snap.class,
    snap.itemLevel,
    totalKills(snap.kills),
    JSON.stringify(snap.kills),
    snap.equipped != null ? JSON.stringify(snap.equipped) : null,
  );
  const ilvlNote = snap.itemLevel != null ? `, item level ${snap.itemLevel}` : "";
  const milestone = levelMilestoneText(snap.level);
  const flavorNote = milestone ? `\n✨ *${milestone}*` : "";
  await i.editReply(`Subscribed **${name}** (currently level ${snap.level}${ilvlNote}).${flavorNote}`);
}

export async function handleUnsubscribe(i: ChatInputCommandInteraction) {
  const name = i.options.getString("character", true).trim();
  const row = q.getChar.get(i.guildId!, name);

  if (!row) {
    await i.reply({ content: `**${name}** isn't subscribed.`, flags: EPHEMERAL });
    return;
  }

  const isMod = i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
  if (row.owner_id !== i.user.id && !isMod) {
    await i.reply({
      content: "Only the person who subscribed this character (or a mod) can remove it.",
      flags: EPHEMERAL,
    });
    return;
  }

  q.deleteChar.run(i.guildId!, name);
  await i.reply({ content: `Unsubscribed **${name}**.`, flags: EPHEMERAL });
}