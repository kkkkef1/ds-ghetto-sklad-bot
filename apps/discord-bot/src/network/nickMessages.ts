// ===================== СООБЩЕНИЯ О НИКАХ В КАНАЛЕ ПРОВЕРКИ =====================
//
// Текст и кнопки сообщения по одному игроку, отправка, правка и закрытие случая. Кнопки идут через панель
// /network (customId `pn:nw:nick:<случай>:<этап>:<действие>`), поэтому работают и после перезапуска бота,
// а нажимать их могут только создатель и модераторы (проверка в panel/core.ts).

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, type Client } from "discord.js";
import { persistCases, type NickCase, type NickCaseMessage, type NickActionKind } from "./nickCases.js";

/** customId: pn:nw:nick:<id случая>:<этап 1|2>:<w предупредить | r снять роль | k кикнуть | s пропустить>. */
export const NICK_BUTTON_PREFIX = "pn:nw:nick:";

const unix = (ms: number): number => Math.floor(ms / 1000);

const ACTION_TEXT: Record<NickActionKind, string> = {
  warn: "✅ Предупреждён",
  role: "✅ Роль Capture снята",
  kick: "✅ Кикнут с сервера",
  skip: "⏭ Пропущено",
};

export const serverName = (client: Client, guildId: string): string => client.guilds.cache.get(guildId)?.name ?? guildId;

export interface RenderedCase {
  content: string;
  components: ActionRowBuilder<ButtonBuilder>[];
}

export function renderNickCase(c: NickCase, msg: NickCaseMessage, guildName: string): RenderedCase {
  const lines = [
    `${msg.soft ? "⚠️ **Приписка в нике (некритично)**" : "❌ **Ник не по форме**"} · предупреждение №${msg.stage} из 2`,
    `Игрок: <@${c.userId}> (${escapeMarkdown(c.username)}) · сервер: **${escapeMarkdown(guildName)}**`,
    `Ник: ${msg.nickname ? `«${escapeMarkdown(msg.nickname)}»` : "не задан"}`,
    msg.text,
  ];
  if (msg.stage === 1 && c.recheckAt && !c.closed && !msg.superseded) {
    lines.push(`🔁 Повторная проверка: <t:${unix(c.recheckAt)}:R> (через 12 часов после этого предупреждения)`);
  }
  if (msg.stage === 2 && !c.closed) lines.push("Это повторная проверка: дальше автоматических проверок по этому игроку нет.");
  for (const a of msg.actions) lines.push(`${ACTION_TEXT[a.kind]}: <@${a.by}> · <t:${unix(a.at)}:R>`);
  if (msg.superseded) lines.push("➡️ Повторная проверка выполнена: ник всё ещё не по форме, отправлено предупреждение №2.");
  if (c.closed) lines.push(`🔒 Закрыто: ${c.closed}.`);

  const locked = !!c.closed || !!msg.superseded;
  const button = (act: string, kind: NickActionKind, label: string, style: ButtonStyle) => {
    const done = msg.actions.some((a) => a.kind === kind);
    return new ButtonBuilder()
      .setCustomId(`${NICK_BUTTON_PREFIX}${c.id}:${msg.stage}:${act}`)
      .setLabel(done ? `✅ ${label}` : label)
      .setStyle(style)
      .setDisabled(locked || done);
  };
  const components = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      button("w", "warn", "Предупредить", ButtonStyle.Primary),
      button("r", "role", "Снять роль", ButtonStyle.Secondary),
      button("k", "kick", "Кикнуть", ButtonStyle.Danger),
      button("s", "skip", "Пропустить", ButtonStyle.Secondary)
    ),
  ];
  return { content: lines.join("\n").slice(0, 1990), components };
}

type Sendable = { send: (options: any) => Promise<{ id: string }>; messages: { edit: (id: string, options: any) => Promise<unknown> } };

async function fetchChannel(client: Client, channelId: string): Promise<Sendable | null> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased() || !channel.isSendable()) return null;
  return channel as unknown as Sendable;
}

/** Отправляет сообщение по игроку в канал проверки и запоминает его id. Без пингов: роли пингуются в шапке отчёта. */
export async function sendCaseMessage(client: Client, c: NickCase, msg: NickCaseMessage): Promise<void> {
  const channel = await fetchChannel(client, msg.channelId);
  if (!channel) throw new Error("канал проверки ников недоступен");
  const sent = await channel.send({ ...renderNickCase(c, msg, serverName(client, c.serverGuildId)), allowedMentions: { parse: [] } });
  msg.messageId = sent.id;
}

/** Перерисовывает сообщение случая (новое действие, закрытие). Ошибки не пробрасывает: сообщение могли удалить. */
export async function editCaseMessage(client: Client, c: NickCase, msg: NickCaseMessage): Promise<void> {
  if (!msg.messageId) return;
  try {
    const channel = await fetchChannel(client, msg.channelId);
    if (!channel) return;
    await channel.messages.edit(msg.messageId, { ...renderNickCase(c, msg, serverName(client, c.serverGuildId)), allowedMentions: { parse: [] } });
  } catch (err) {
    console.warn(`[network] Не удалось обновить сообщение случая ${c.id}:`, err instanceof Error ? err.message : err);
  }
}

/** Закрывает случай (ник исправлен, игрок вышел, кикнут…): кнопки отключаются, повторной проверки не будет. */
export async function closeCase(client: Client, c: NickCase, reason: string): Promise<void> {
  if (c.closed) return;
  c.closed = reason;
  c.closedAt = Date.now();
  c.recheckAt = null;
  persistCases();
  for (const msg of c.messages) await editCaseMessage(client, c, msg);
}
