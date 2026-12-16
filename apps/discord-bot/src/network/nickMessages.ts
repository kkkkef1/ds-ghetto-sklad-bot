// ===================== СООБЩЕНИЯ О НИКАХ В КАНАЛЕ ПРОВЕРКИ =====================
//
// Карточка (эмбед) и кнопки по одному игроку, отправка, правка и закрытие случая. Кнопки идут через панель
// /network (customId `pn:nw:nick:<случай>:<этап>:<действие>`), поэтому работают и после перезапуска бота,
// а нажимать их могут только создатель и модераторы (проверка в panel/core.ts).
//
// Цвет карточки: синяя — первое предупреждение, красная — второе, зелёная — случай решён,
// серая — старое предупреждение, вместо которого отправлено второе. У зелёных и серых кнопок нет.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, type Client } from "discord.js";
import { persistCases, type NickCase, type NickCaseMessage, type NickActionKind } from "./nickCases.js";

/** customId: pn:nw:nick:<id случая>:<этап 1|2>:<w предупредить | f сменить принудительно | s пропустить | r снять роль | k кикнуть>. */
export const NICK_BUTTON_PREFIX = "pn:nw:nick:";

export const COLOR_FIRST = 0x3498db;
export const COLOR_SECOND = 0xe74c3c;
export const COLOR_DONE = 0x2ecc71;
export const COLOR_OLD = 0x95a5a6;

const unix = (ms: number): number => Math.floor(ms / 1000);
/** Время суток вида 12:10 (Discord показывает его в часовом поясе того, кто смотрит). */
const clock = (ms: number): string => `<t:${unix(ms)}:t>`;
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const capital = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

const ACTION_TEXT: Record<NickActionKind, string> = {
  warn: "Предупреждён",
  role: "Роль Capture снята",
  kick: "Кикнут с сервера",
  skip: "Пропущено",
  rename: "Ник изменён принудительно",
};

export const serverName = (client: Client, guildId: string): string => client.guilds.cache.get(guildId)?.name ?? guildId;

export interface RenderedCase {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

export function renderNickCase(c: NickCase, msg: NickCaseMessage, guildName: string): RenderedCase {
  const second = msg.stage === 2;
  const superseded = !!msg.superseded;
  const done = !!c.closed && !superseded;
  const color = superseded ? COLOR_OLD : done ? COLOR_DONE : second ? COLOR_SECOND : COLOR_FIRST;
  const title = msg.soft ? (second ? "Приписка в нике осталась" : "Приписка в нике") : second ? "Ник всё ещё не по форме" : "Ник не по форме";

  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor(c.avatarUrl && /^https?:\/\//.test(c.avatarUrl) ? { name: c.username, iconURL: c.avatarUrl } : { name: c.username })
    .setTitle(title)
    .setDescription(`Игрок: <@${c.userId}>`)
    .addFields(
      { name: "Сервер", value: cut(escapeMarkdown(guildName), 200), inline: true },
      { name: "Ник", value: msg.nickname ? `«${cut(escapeMarkdown(msg.nickname), 200)}»` : "не задан", inline: true }
    );
  if (msg.stage === 1 && c.recheckAt && !c.closed && !superseded) embed.addFields({ name: "Повторная проверка", value: clock(c.recheckAt), inline: true });
  embed.addFields({ name: "Причина", value: cut(msg.text, 500) });
  if (msg.actions.length) {
    embed.addFields({ name: "Действия", value: cut(msg.actions.map((a) => `${ACTION_TEXT[a.kind]}: <@${a.by}> · ${clock(a.at)}`).join("\n"), 1000) });
  }
  if (superseded) embed.addFields({ name: "Статус", value: "Отправлено предупреждение 2 из 2" });
  else if (done) embed.addFields({ name: "Статус", value: `✅ ${cut(capital(c.closed ?? ""), 300)}` });
  embed.setFooter({ text: second ? "Предупреждение 2 из 2 · дальше автоматических проверок нет" : "Предупреждение 1 из 2" }).setTimestamp(msg.sentAt);

  // У решённых и замещённых карточек кнопок нет.
  if (done || superseded) return { embeds: [embed], components: [] };

  const button = (act: string, kind: NickActionKind, label: string, style: ButtonStyle) => {
    const used = msg.actions.some((a) => a.kind === kind);
    return new ButtonBuilder()
      .setCustomId(`${NICK_BUTTON_PREFIX}${c.id}:${msg.stage}:${act}`)
      .setLabel(used ? `✅ ${label}` : label)
      .setStyle(style)
      .setDisabled(used);
  };
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        button("w", "warn", "Предупредить", ButtonStyle.Primary),
        button("f", "rename", "Сменить принудительно", ButtonStyle.Secondary),
        button("s", "skip", "Пропустить", ButtonStyle.Secondary)
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        button("r", "role", "Снять роль", ButtonStyle.Secondary),
        button("k", "kick", "Кикнуть", ButtonStyle.Danger)
      ),
    ],
  };
}

type Sendable = { send: (options: any) => Promise<{ id: string }>; messages: { edit: (id: string, options: any) => Promise<unknown> } };

async function fetchChannel(client: Client, channelId: string): Promise<Sendable | null> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased() || !channel.isSendable()) return null;
  return channel as unknown as Sendable;
}

/** Отправляет карточку по игроку в канал проверки и запоминает id сообщения. Без пингов: роли пингуются в шапке отчёта. */
export async function sendCaseMessage(client: Client, c: NickCase, msg: NickCaseMessage): Promise<void> {
  const channel = await fetchChannel(client, msg.channelId);
  if (!channel) throw new Error("канал проверки ников недоступен");
  const sent = await channel.send({ ...renderNickCase(c, msg, serverName(client, c.serverGuildId)), allowedMentions: { parse: [] } });
  msg.messageId = sent.id;
}

/** Перерисовывает карточку случая (новое действие, закрытие). Старый текстовый вид заменяется эмбедом. Ошибки не пробрасывает: сообщение могли удалить. */
export async function editCaseMessage(client: Client, c: NickCase, msg: NickCaseMessage): Promise<void> {
  if (!msg.messageId) return;
  try {
    const channel = await fetchChannel(client, msg.channelId);
    if (!channel) return;
    await channel.messages.edit(msg.messageId, { ...renderNickCase(c, msg, serverName(client, c.serverGuildId)), content: null, allowedMentions: { parse: [] } });
  } catch (err) {
    console.warn(`[network] Не удалось обновить сообщение случая ${c.id}:`, err instanceof Error ? err.message : err);
  }
}

/** Закрывает случай (ник исправлен, игрок вышел, кикнут…): карточка становится зелёной, кнопки убираются, повторной проверки не будет. */
export async function closeCase(client: Client, c: NickCase, reason: string): Promise<void> {
  if (c.closed) return;
  c.closed = reason;
  c.closedAt = Date.now();
  c.recheckAt = null;
  persistCases();
  for (const msg of c.messages) await editCaseMessage(client, c, msg);
}
