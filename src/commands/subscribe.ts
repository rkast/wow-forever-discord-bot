import { EmbedBuilder, MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction } from "discord.js";
import { q, type CharacterRow } from "../db.js";
import { fetchSnapshot } from "../blizzard.js";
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
  );
  const ilvlNote = snap.itemLevel != null ? `, item level ${snap.itemLevel}` : "";
  await i.editReply(`Subscribed **${name}** (currently level ${snap.level}${ilvlNote}).`);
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

export async function handleLevels(i: ChatInputCommandInteraction) {
  const rows = q.listGuild.all(i.guildId!);
  if (rows.length === 0) {
    await i.reply("No characters are subscribed yet.");
    return;
  }

  const lines = rows.map((r: CharacterRow) => {
    const bits = [`level ${r.level}`];
    if (r.race && r.class) bits.push(`${r.race} ${r.class}`);
    if (r.item_level != null) bits.push(`iLvl ${r.item_level}`);
    return `**${r.name}** — ${bits.join(" · ")} (<@${r.owner_id}>)`;
  });
  const embed = new EmbedBuilder()
    .setTitle("Tracked characters")
    .setDescription(lines.join("\n").slice(0, 4000));
  await i.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}