// Общие для панелей проверки: канал, числа, выпадающий список каналов.

import { ActionRowBuilder, ChannelSelectMenuBuilder, ChannelType, PermissionFlagsBits, type Client } from "discord.js";

export type ChannelCheck = { ok: false; text: string } | { ok: true; id: string; guildId: string; guildName: string };

/** Текстовый канал существует и в нём у бота есть права писать (канал может быть на любом сервере, где есть бот). */
export async function checkTextChannel(client: Client, channelId: string): Promise<ChannelCheck> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased()) {
    return { ok: false, text: `Текстовый канал с ID ${channelId} не найден. Бот должен быть на сервере, где этот канал находится.` };
  }
  const me = await channel.guild.members.fetchMe();
  const perms = channel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    return { ok: false, text: `У бота нет прав «Просмотр канала» и «Отправка сообщений» в <#${channel.id}> (сервер «${channel.guild.name}»).` };
  }
  return { ok: true, id: channel.id, guildId: channel.guild.id, guildName: channel.guild.name };
}

export function channelSelectRow(customId: string, placeholder: string): ActionRowBuilder<ChannelSelectMenuBuilder> {
  return new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setMinValues(1)
      .setMaxValues(1)
  );
}

export const toInt = (raw: string | undefined, min: number, max: number): number | null => {
  const t = (raw ?? "").trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
};
