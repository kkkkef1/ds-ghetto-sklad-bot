// Проверки каналов и ролей сети серверов (используются панелью и функциями).

import { ChannelType, PermissionFlagsBits, type Client } from "discord.js";

/** Видит ли канал любой участник сервера (@everyone). null — канал не найден. */
export async function everyoneSees(client: Client, channelId: string): Promise<boolean | null> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !("permissionsFor" in channel)) return null;
  return channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) ?? null;
}

export type Checked = { ok: true; id: string; name: string } | { ok: false; text: string };

/** Текстовый канал на нужном сервере; бот может в нём писать. */
export async function checkTextChannelIn(client: Client, guildId: string, channelId: string): Promise<Checked> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased() || channel.type === ChannelType.GuildVoice) {
    return { ok: false, text: `Текстовый канал ${channelId} не найден. Бот должен быть на сервере с этим каналом.` };
  }
  if (channel.guild.id !== guildId) return { ok: false, text: `Канал «${channel.name}» находится на другом сервере («${channel.guild.name}»).` };
  const me = await channel.guild.members.fetchMe();
  if (!channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    return { ok: false, text: `У бота нет прав «Просмотр канала» и «Отправка сообщений» в «${channel.name}».` };
  }
  return { ok: true, id: channel.id, name: channel.name };
}

/** Голосовой (или трибуна) канал на нужном сервере. */
export async function checkVoiceChannelIn(client: Client, guildId: string, channelId: string): Promise<Checked> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) {
    return { ok: false, text: `Голосовой канал ${channelId} не найден.` };
  }
  if (channel.guild.id !== guildId) return { ok: false, text: `Канал «${channel.name}» находится на другом сервере («${channel.guild.name}»).` };
  return { ok: true, id: channel.id, name: channel.name };
}

/** Роль на нужном сервере. */
export async function checkRoleIn(client: Client, guildId: string, roleId: string): Promise<Checked> {
  const guild = await client.guilds.fetch(guildId).catch(() => null);
  const role = guild ? await guild.roles.fetch(roleId).catch(() => null) : null;
  if (!role) return { ok: false, text: `Роль ${roleId} не найдена на сервере «${guild?.name ?? guildId}».` };
  return { ok: true, id: role.id, name: role.name };
}

/** Короткие подписи по кэшу бота (без запросов): для экранов панели. */
export const guildLabel = (client: Client, id: string): string => client.guilds.cache.get(id)?.name ?? id;
export const channelLabel = (client: Client, id: string | null | undefined): string => {
  if (!id) return "**не задан**";
  const c = client.channels.cache.get(id);
  return c && !c.isDMBased() ? `#${c.name}` : `ID ${id}`;
};
export const roleLabel = (client: Client, guildId: string, id: string | null | undefined): string => {
  if (!id) return "**не задана**";
  const r = client.guilds.cache.get(guildId)?.roles.cache.get(id);
  return r ? `@${r.name}` : `ID ${id}`;
};
