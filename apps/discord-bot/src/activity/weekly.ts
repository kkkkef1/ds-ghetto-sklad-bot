// ===================== НЕДЕЛЬНОЕ НАПОМИНАНИЕ «НАЗНАЧЬТЕ СОБРАНИЯ»: DISCORD =====================
//
// Логика (кто назначен, текст) — в weeklyLogic.ts. Здесь: публикация и правка сообщения в канале «Активити МП»,
// кнопки фракций, окно «дата и время». Когда назначено всё, сообщение остаётся: фракции и время собраний, без кнопок. Раз в минуту бот сверяет сообщение с
// реальными собраниями, поэтому /snew, панель /meeting, перенос и отмена подхватываются сами.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, type ButtonInteraction, type ChatInputCommandInteraction, type Client, type ModalSubmitInteraction, type TextChannel } from "discord.js";
import { canManageServer } from "../access.js";
import { listHubs } from "../network/store.js";
import { buildModal } from "../panel/ui.js";
import { createMeeting } from "./service.js";
import { getGuildSettings } from "./store.js";
import { MINUTE_MS, formatDateKey, formatDateTime, mskDateKey, mskToUtcMs, parseDateInput, parseTime } from "./time.js";
import { getState, setState, type ReminderState } from "./weeklyState.js";
import { factionRows, renderReminder, reminderTime, todoRows, weekInfo } from "./weeklyLogic.js";

export const WEEKLY_BUTTON_PREFIX = "wk:a:";
export const WEEKLY_MODAL_PREFIX = "wk:m:";
const TICK_MS = MINUTE_MS;

let client: Client | null = null;
const lastLog = new Map<string, number>();

function logOnce(key: string, ...args: unknown[]): void {
  const now = Date.now();
  if ((lastLog.get(key) ?? 0) + 10 * MINUTE_MS > now) return;
  lastLog.set(key, now);
  console.error("[meeting-reminder]", ...args);
}

async function textChannel(channelId: string | null): Promise<TextChannel | null> {
  if (!client || !channelId) return null;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  return ch && ch.isTextBased() && "send" in ch ? (ch as TextChannel) : null;
}

const isUnknownMessage = (err: unknown): boolean => (err as { code?: number })?.code === 10008;

/** Сообщение остаётся как есть, но больше не отслеживается и без кнопок (неделя закончилась). */
async function releaseMessage(hubGuildId: string, st: ReminderState): Promise<void> {
  if (st.messageId) {
    const ch = await textChannel(st.channelId);
    await ch?.messages.edit(st.messageId, { components: [], allowedMentions: { parse: [] } }).catch(() => {});
  }
  setState(hubGuildId, { ...st, messageId: null, signature: "" });
}

function buttons(todo: ReturnType<typeof todoRows>): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < Math.min(todo.length, 25); i += 5) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        todo.slice(i, i + 5).map((r) => new ButtonBuilder().setCustomId(`${WEEKLY_BUTTON_PREFIX}${r.code}`).setLabel(r.name.slice(0, 80)).setStyle(ButtonStyle.Primary))
      )
    );
  }
  return rows;
}

/** Приводит сообщение к нужному виду: публикует, правит или удаляет. Идемпотентно. */
export async function syncHub(hubGuildId: string, now: number = Date.now()): Promise<void> {
  const w = weekInfo(now);
  let st = getState(hubGuildId);

  // Неделя сменилась: прошлое напоминание остаётся в канале без кнопок.
  if (st && st.week !== w.monday) {
    await releaseMessage(hubGuildId, st);
    st = undefined;
  }
  if (!reminderTime(now)) return;

  const settings = getGuildSettings(hubGuildId);
  if (!settings.announceChannelId) return;
  const rows = factionRows(hubGuildId, now);
  if (!rows.some((r) => r.kind !== "norole")) return;
  const todo = todoRows(rows);
  const complete = todo.length === 0;
  // Всё уже назначено, а напоминания не было: напоминать не о чем.
  if (complete && !st?.messageId) return;

  const content = renderReminder(rows, settings.adminRoleIds, complete);
  const components = buttons(todo);
  const signature = `${settings.announceChannelId}|${content}|${todo.map((r) => r.code).join(",")}`;
  if (st?.messageId && st.signature === signature) return;

  // Канал «Активити МП» сменили: старое сообщение остаётся там без кнопок, новое публикуем в новом канале.
  if (st?.messageId && st.channelId !== settings.announceChannelId) {
    await releaseMessage(hubGuildId, st);
    st = getState(hubGuildId);
    if (complete) return;
  }

  const channel = await textChannel(settings.announceChannelId);
  if (!channel) return void logOnce(`ch:${hubGuildId}`, "канал «Активити МП» недоступен боту");

  if (st?.messageId) {
    try {
      await channel.messages.edit(st.messageId, { content, components, allowedMentions: { parse: [] } });
      setState(hubGuildId, { ...st, signature });
      return;
    } catch (err) {
      if (!isUnknownMessage(err)) return void logOnce(`edit:${hubGuildId}`, "не удалось поправить напоминание:", err);
      // Сообщение удалили вручную: публикуем заново ниже.
    }
  }
  try {
    const msg = await channel.send({ content, components, allowedMentions: { roles: settings.adminRoleIds } });
    setState(hubGuildId, { week: w.monday, channelId: settings.announceChannelId, messageId: msg.id, signature });
  } catch (err) {
    logOnce(`send:${hubGuildId}`, "не удалось отправить напоминание:", err);
  }
}

async function tick(): Promise<void> {
  for (const hub of listHubs()) {
    try {
      await syncHub(hub.guildId);
    } catch (err) {
      logOnce(`tick:${hub.guildId}`, "ошибка:", err);
    }
  }
}

export function initWeeklyReminder(c: Client): void {
  client = c;
  c.once(Events.ClientReady, () => {
    setTimeout(() => void tick(), 30_000).unref();
    setInterval(() => void tick(), TICK_MS).unref();
  });
}

// ---------------- кнопки и окно ----------------

const NO_RIGHTS = "Собрания могут назначать только админы сервера, модераторы и создатель.";

/** Подсказка в окне: ближайшая суббота этой недели, а если она уже прошла — воскресенье. */
function suggestedDate(now: number): string {
  const w = weekInfo(now);
  return formatDateKey(mskToUtcMs(w.saturday, "23:59") > now ? w.saturday : w.sunday);
}

export async function handleWeeklyButton(interaction: ButtonInteraction): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return;
  if (!(await canManageServer(interaction as unknown as ChatInputCommandInteraction))) {
    await interaction.reply({ content: NO_RIGHTS, ephemeral: true });
    return;
  }
  const code = interaction.customId.slice(WEEKLY_BUTTON_PREFIX.length);
  const row = todoRows(factionRows(guildId, Date.now())).find((r) => r.code === code);
  if (!row) {
    await interaction.reply({ content: "Для этой фракции собрание уже назначено или у неё нет роли для пинга. Обновляю сообщение.", ephemeral: true });
    void syncHub(guildId).catch(() => {});
    return;
  }
  await interaction.showModal(
    buildModal(`${WEEKLY_MODAL_PREFIX}${code}`, `Собрание: ${row.name}`, [
      { id: "date", label: "Дата ДД.ММ или ДД.ММ.ГГГГ", value: suggestedDate(Date.now()), required: true, maxLength: 10 },
      { id: "time", label: "Время по МСК, например 20:00", required: true, maxLength: 5 },
    ])
  );
}

export async function handleWeeklyModal(interaction: ModalSubmitInteraction): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return;
  if (!(await canManageServer(interaction as unknown as ChatInputCommandInteraction))) {
    await interaction.reply({ content: NO_RIGHTS, ephemeral: true });
    return;
  }
  const dateKey = parseDateInput(interaction.fields.getTextInputValue("date").trim());
  if (!dateKey) return void (await interaction.reply({ content: "Не понял дату. Формат: ДД.ММ или ДД.ММ.ГГГГ. Нажмите кнопку ещё раз.", ephemeral: true }));
  const time = parseTime(interaction.fields.getTextInputValue("time").trim());
  if (!time) return void (await interaction.reply({ content: "Не понял время. Формат: 20:00. Нажмите кнопку ещё раз.", ephemeral: true }));
  const startAt = mskToUtcMs(dateKey, time);
  if (startAt <= Date.now()) return void (await interaction.reply({ content: "Эта дата и время уже прошли. Нажмите кнопку ещё раз.", ephemeral: true }));
  if (!getGuildSettings(guildId).announceChannelId) return void (await interaction.reply({ content: "Для этого сервера не задан канал «Активити МП» (N1). Его настраивают через /mp → «Каналы и роли».", ephemeral: true }));

  const code = interaction.customId.slice(WEEKLY_MODAL_PREFIX.length);
  const row = todoRows(factionRows(guildId, Date.now())).find((r) => r.code === code);
  if (!row) {
    await interaction.reply({ content: "Для этой фракции собрание уже назначено или у неё нет роли для пинга.", ephemeral: true });
    void syncHub(guildId).catch(() => {});
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  try {
    const roleName = interaction.guild?.roles.cache.get(row.roleId)?.name ?? row.name;
    const occ = await createMeeting(guildId, row.roleId, roleName, startAt);
    await interaction.editReply({ content: `Собрание ${row.name} назначено на ${formatDateTime(occ.startAt)} (МСК), анонс отправлен.` });
  } catch (err) {
    console.error("[meeting-reminder] Не удалось назначить собрание:", err);
    await interaction.editReply({ content: "Не удалось отправить анонс в канал «Активити МП». Проверьте права бота; собрание не назначено." });
    return;
  }
  await syncHub(guildId).catch((err) => logOnce(`after:${guildId}`, err));
}
