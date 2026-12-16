// ===================== ЗАПРОС МАТЕРИАЛОВ: DISCORD =====================
//
// На фракционном сервере в канале запросов лежит сообщение с текстом и кнопкой «Сделать запрос». Игрок заполняет окно,
// бот публикует цветную карточку (жёлтая → зелёная при одобрении / красная при отказе) с пингом ролей администрации,
// под ней создаёт публичную ветку. «Одобрить» и «Отказать» нажимают только роли администрации сервера.
// Данные запросов — materialStore.ts, расчёт и тексты — materialLogic.ts.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type ButtonInteraction, type Client, type Message, type ModalSubmitInteraction, type ThreadChannel } from "discord.js";
import { buildModal } from "../panel/ui.js";
import { COLORS, DEFAULT_MATERIAL_TEXT, SELF_PERCENT, approvedText, deniedText, parseTotal, shareOf, threadIntro, threadTitle, type MaterialRequest } from "./materialLogic.js";
import { createRequest, getRequest, persist, removeRequest } from "./materialStore.js";
import { featureOn, getMaterialText, getServer, listServers, updateServer } from "./store.js";

export const MATERIAL_PREFIX = "mr:";
const NEW_ID = "mr:new";
const MODAL_NEW = "mr:m:new";
const clip = (s: string, n = 1000): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const isUnknown = (err: unknown): boolean => (err as { code?: number })?.code === 10008;

// ---------------- сообщение «Запрос материалов» ----------------

function panelPayload() {
  return {
    content: "",
    embeds: [new EmbedBuilder().setColor(0x5865f2).setDescription(getMaterialText() ?? DEFAULT_MATERIAL_TEXT)],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(NEW_ID).setLabel("Сделать запрос").setStyle(ButtonStyle.Success))],
    allowedMentions: { parse: [] as never[] },
  };
}

type TextLike = { send: (o: any) => Promise<{ id: string }>; messages: { edit: (id: string, o: any) => Promise<unknown> } };

async function requestChannel(client: Client, guildId: string, channelId: string | null): Promise<TextLike | null> {
  if (!channelId) return null;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch || ch.isDMBased() || ch.isThread() || !ch.isTextBased() || ch.guildId !== guildId) return null;
  return ch as unknown as TextLike;
}

/** Публикует сообщение с текстом и кнопкой в канал запросов или обновляет уже опубликованное. */
export async function publishPanel(client: Client, guildId: string): Promise<{ ok: true; action: "отправлено" | "обновлено" } | { ok: false; text: string }> {
  const s = getServer(guildId);
  if (!s) return { ok: false, text: "Фракционный сервер не найден." };
  if (!s.requestChannelId) return { ok: false, text: "Не задан канал запросов материалов." };
  const ch = await requestChannel(client, guildId, s.requestChannelId);
  if (!ch) return { ok: false, text: "Канал запросов недоступен боту (нет доступа или канал удалён)." };
  try {
    if (s.requestPanelMessageId) {
      try {
        await ch.messages.edit(s.requestPanelMessageId, panelPayload());
        return { ok: true, action: "обновлено" };
      } catch (err) {
        if (!isUnknown(err)) throw err; // сообщение удалили вручную: отправим новое
      }
    }
    const msg = await ch.send(panelPayload());
    updateServer(guildId, { requestPanelMessageId: msg.id });
    return { ok: true, action: "отправлено" };
  } catch (err) {
    console.error("[material] Не удалось отправить сообщение запросов:", err);
    return { ok: false, text: "Не удалось отправить сообщение. Проверьте права бота в канале (писать, ссылки на встраивания)." };
  }
}

/** После смены общего текста правит сообщения на всех серверах, где оно уже есть. */
export async function refreshAllPanels(client: Client): Promise<{ updated: number; failed: string[] }> {
  let updated = 0;
  const failed: string[] = [];
  for (const s of listServers()) {
    if (!s.requestPanelMessageId || !s.requestChannelId) continue;
    const res = await publishPanel(client, s.guildId);
    if (res.ok) updated++;
    else failed.push(client.guilds.cache.get(s.guildId)?.name ?? s.guildId);
  }
  return { updated, failed };
}

// ---------------- карточка запроса ----------------

function requestEmbed(r: MaterialRequest): EmbedBuilder {
  const e = new EmbedBuilder()
    .setColor(COLORS[r.status])
    .setTitle("Запрос материалов")
    .setDescription(`Автор запроса: <@${r.authorId}>`)
    .addFields(
      { name: "Никнейм игрок(а/ов) [которые будут перегружать]", value: clip(r.nick) },
      { name: "Организация | Номер", value: clip(r.org) },
      { name: "Предмет", value: clip(r.item) },
      { name: "Общий выигрыш на мероприятии", value: String(r.total) },
      { name: `Итоговое количество предметов на семью [${SELF_PERCENT}%]`, value: String(r.share) }
    );
  if (r.status === "approved") e.addFields({ name: "Статус", value: `✅ Одобрено: <@${r.decidedBy}>` });
  else if (r.status === "denied") e.addFields({ name: "Статус", value: `❌ Отказано: <@${r.decidedBy}>\nПричина: ${clip(r.reason ?? "", 800)}` });
  else e.setFooter({ text: "Ожидает решения администрации" });
  return e;
}

const decisionRow = (id: string) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`mr:ok:${id}`).setLabel("Одобрить").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`mr:no:${id}`).setLabel("Отказать").setStyle(ButtonStyle.Danger)
  );

async function threadOf(client: Client, r: MaterialRequest): Promise<ThreadChannel | null> {
  if (!r.threadId) return null;
  const t = await client.channels.fetch(r.threadId).catch(() => null);
  return t && t.isThread() ? t : null;
}

// ---------------- нажатия ----------------

const reply = (i: ButtonInteraction | ModalSubmitInteraction, content: string) => i.reply({ content, ephemeral: true });

/** Может ли этот человек решать запрос: нужна роль администрации сервера (автору с такой ролью тоже можно). Возвращает текст отказа или null. */
async function denyReason(i: ButtonInteraction | ModalSubmitInteraction, r: MaterialRequest): Promise<string | null> {
  const s = getServer(r.guildId);
  if (!s || i.guildId !== r.guildId) return "Запрос относится к другому серверу.";
  const member = await i.guild?.members.fetch(i.user.id).catch(() => null);
  if (!member || !s.adminRoleIds.some((id) => member.roles.cache.has(id))) return "Решать запросы могут только роли администрации, указанные для этого сервера.";
  return null;
}

export async function handleMaterialButton(i: ButtonInteraction): Promise<void> {
  const [, kind, id] = i.customId.split(":");
  if (kind === "new") {
    const s = i.guildId ? getServer(i.guildId) : null;
    if (!s || !featureOn("materialRequests", s.guildId)) return void (await reply(i, "Запросы материалов на этом сервере сейчас выключены."));
    if (!s.adminRoleIds.length) return void (await reply(i, "Запрос пока нельзя отправить: для сервера не заданы роли администрации. Сообщите администрации."));
    return void (await i.showModal(
      buildModal(MODAL_NEW, "Запрос материалов", [
        { id: "nick", label: "Никнейм игрок(а/ов)", placeholder: "Кто будет перегружать", required: true, maxLength: 200 },
        { id: "org", label: "Организация | Номер", required: true, maxLength: 100 },
        { id: "item", label: "Предмет", required: true, maxLength: 100 },
        { id: "total", label: "Общий выигрыш на мероприятии", placeholder: "Только число, например 12500", required: true, maxLength: 12 },
      ])
    ));
  }

  const r = getRequest(id);
  if (!r || r.status !== "pending") {
    await reply(i, "Этот запрос уже обработан.");
    return;
  }
  const denied = await denyReason(i, r);
  if (denied) return void (await reply(i, denied));

  if (kind === "no") {
    return void (await i.showModal(buildModal(`mr:m:no:${r.id}`, "Отказ в запросе", [{ id: "reason", label: "Причина отказа", required: true, long: true, maxLength: 500 }])));
  }
  if (kind !== "ok") return;

  // Занимаем запрос до любых ожиданий, чтобы два админа не решили его одновременно.
  if (r.status !== "pending") return void (await reply(i, "Этот запрос уже обработан."));
  r.status = "approved";
  r.decidedBy = i.user.id;
  persist();
  await i.update({ embeds: [requestEmbed(r)], components: [] });
  await finish(i.client, r, i.message, `${approvedText(r.authorId)}`, "✅");
}

export async function handleMaterialModal(i: ModalSubmitInteraction): Promise<void> {
  if (i.customId === MODAL_NEW) return newRequest(i);
  const m = /^mr:m:no:(\w+)$/.exec(i.customId);
  if (!m) return;
  const r = getRequest(m[1]);
  if (!r || r.status !== "pending") return void (await reply(i, "Этот запрос уже обработан."));
  const denied = await denyReason(i, r);
  if (denied) return void (await reply(i, denied));
  const reason = i.fields.getTextInputValue("reason").trim();
  if (!reason) return void (await reply(i, "Укажите причину отказа. Нажмите «Отказать» ещё раз."));
  if (r.status !== "pending") return void (await reply(i, "Этот запрос уже обработан."));
  r.status = "denied";
  r.decidedBy = i.user.id;
  r.reason = reason;
  persist();
  if (i.isFromMessage()) await i.update({ embeds: [requestEmbed(r)], components: [] });
  else await i.reply({ content: "Отказ записан.", ephemeral: true });
  const msg = i.isFromMessage() ? i.message : null;
  await finish(i.client, r, msg, deniedText(r.authorId, reason), "❌");
}

/** Реакция на карточке, сообщение в ветке, переименование ветки; у отказа ветка ещё и закрывается. Сбои только в журнал. */
async function finish(client: Client, r: MaterialRequest, message: { react: (e: string) => Promise<unknown> } | null, threadText: string, emoji: "✅" | "❌"): Promise<void> {
  await message?.react(emoji).catch((err) => console.error("[material] Не удалось поставить реакцию:", err));
  const thread = await threadOf(client, r);
  if (!thread) return;
  try {
    await thread.send({ content: threadText, allowedMentions: { users: [r.authorId] } });
    await thread.setName(threadTitle(r, r.status));
    if (r.status === "denied") {
      await thread.setLocked(true);
      await thread.setArchived(true);
    }
  } catch (err) {
    console.error("[material] Не удалось обновить ветку запроса:", err);
  }
}

async function newRequest(i: ModalSubmitInteraction): Promise<void> {
  const s = i.guildId ? getServer(i.guildId) : null;
  if (!s || !featureOn("materialRequests", s.guildId) || !s.adminRoleIds.length) return void (await reply(i, "Запросы материалов на этом сервере сейчас недоступны."));
  const get = (id: string) => i.fields.getTextInputValue(id).trim();
  const nick = get("nick"), org = get("org"), item = get("item");
  const total = parseTotal(get("total"));
  if (!nick || !org || !item) return void (await reply(i, "Заполните все поля. Нажмите «Сделать запрос» ещё раз."));
  if (total === null) return void (await reply(i, "«Общий выигрыш» — только число, например 12500 (без букв и знаков). Нажмите «Сделать запрос» ещё раз."));
  const channel = i.channel;
  if (!channel || channel.isDMBased() || channel.isThread() || !channel.isTextBased()) return void (await reply(i, "Запрос можно отправить только из канала запросов."));

  await i.deferReply({ ephemeral: true });
  const r = createRequest({ guildId: s.guildId, channelId: channel.id, authorId: i.user.id, nick, org, item, total, share: shareOf(total) });
  let msg: Message;
  try {
    msg = await (channel as unknown as { send: (o: unknown) => Promise<Message> }).send({
      content: s.adminRoleIds.map((id) => `<@&${id}>`).join(" "),
      embeds: [requestEmbed(r)],
      components: [decisionRow(r.id)],
      allowedMentions: { roles: s.adminRoleIds },
    });
  } catch (err) {
    console.error("[material] Не удалось отправить запрос:", err);
    removeRequest(r.id);
    return void (await i.editReply({ content: "Не удалось отправить запрос: у бота нет прав писать в этом канале. Сообщите администрации." }));
  }
  r.messageId = msg.id;
  persist();
  let note = "";
  try {
    const thread = await msg.startThread({ name: threadTitle(r, "pending"), autoArchiveDuration: 1440 });
    r.threadId = thread.id;
    persist();
    await thread.send({ content: threadIntro(i.user.id), allowedMentions: { users: [i.user.id] } });
    note = ` Ветка: <#${thread.id}>`;
  } catch (err) {
    console.error("[material] Не удалось создать ветку запроса:", err);
    note = " ⚠️ Ветку создать не удалось (у бота нет права создавать ветки). Сообщите администрации.";
  }
  await i.editReply({ content: `Запрос отправлен.${note}` });
}
