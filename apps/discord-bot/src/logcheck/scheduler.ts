// ===================== РАСПИСАНИЕ: ОДНА ПРОВЕРКА В СУТКИ =====================
//
// Раз в минуту смотрим на часы. Начиная с настроенного времени (по умолчанию 00:10 МСК)
// бот проверяет ВЧЕРАШНИЕ сутки (00:00–23:59). Если бот был выключен в нужный момент, он
// наверстает вчерашние сутки, как только поднимется (в течение того же дня). Сутки считаются
// обработанными только после того, как сводка дошла до канала; логи не хранятся нигде.
// При сбое — повтор через 20 минут, до 3 попыток, потом сообщение владельцу.

import type { Client, TextBasedChannel } from "discord.js";
import { addDaysToKey, mskDateKey, mskToUtcMs } from "../activity/time.js";
import { ClientIO } from "../warehouse/discordIO.js";
import { ownerId } from "../warehouse/scheduler.js";
import { getFactions } from "../warehouse/store.js";
import { isLogCheckRunning, runLogCheck, summarize, windowForDate, type LogCheckResult } from "./runner.js";
import { buildAnnouncement, buildPeriod } from "./period.js";
import { getHistory, getSettings, hasDayStats, historyRange, isDayDone, isWeekDone, markDayDone, markExtAnnounced, markWeekDone, recordDayStats, revertExtAnnounced, setLastRunSummary, setTrainAnnounced } from "./store.js";
import { buildWeekly, mondayOf, type WeeklyResult } from "./weekly.js";
import { liveTick } from "./live.js";

const TICK_MS = 60_000;
const RETRY_AFTER_MIN = 20;
const MAX_ATTEMPTS = 3;

const attempts = new Map<string, { count: number; nextAt: number }>();
/** Сколько сообщений сводки уже ушло в канал по суткам: при повторе после сбоя не дублируем отправленное. */
const sentParts = new Map<string, number>();

function startTimeToday(now: number): number {
  const minute = getSettings().startMinute;
  const hh = String(Math.floor(minute / 60)).padStart(2, "0");
  const mm = String(minute % 60).padStart(2, "0");
  return mskToUtcMs(mskDateKey(now), `${hh}:${mm}`);
}

/** Отправляет сообщения в канал сводок. false — канал не настроен или недоступен. */
async function postSummary(client: Client, dateKey: string, messages: string[]): Promise<boolean> {
  const { channelId } = getSettings();
  if (!channelId) return false;
  const channel = (await client.channels.fetch(channelId).catch(() => null)) as TextBasedChannel | null;
  if (!channel || !("send" in channel)) return false;
  for (let i = sentParts.get(dateKey) ?? 0; i < messages.length; i++) {
    await channel.send({ content: messages[i], allowedMentions: { parse: [] } });
    sentParts.set(dateKey, i + 1);
  }
  sentParts.delete(dateKey);
  return true;
}

export interface DayRunOutcome {
  result: LogCheckResult;
  /** null — отправка в канал не требовалась. */
  delivered: boolean | null;
}

/**
 * Проверка суток целиком: чтение, при post — отправка сводки и отметка «сутки обработаны».
 * Вызывается и расписанием, и командой /lcheck → «Проверить сейчас».
 */
export async function runDay(client: Client, dateKey: string, io: ClientIO, opts: { post: boolean; onlyFactions?: string[] }): Promise<DayRunOutcome> {
  console.log(`[logcheck] Запускаю проверку суток ${dateKey}.`);
  const result = await runLogCheck(windowForDate(dateKey), io, { onlyFactions: opts.onlyFactions });
  // Итоги ПВП за сутки запоминаем (только счётчики) для недельной сводки; сами логи нигде не хранятся.
  recordDayStats(dateKey, result.results, result.vzh);
  console.log(`[logcheck] Сутки ${dateKey} прочитаны: ${summarize(result).replace(/\n/g, " | ")}`);

  // Все фракции дали ошибку (например, сайт ничего не вернул): не закрываем сутки, расписание повторит попытку.
  if (opts.post && result.results.length > 0 && result.results.every((r) => r.error)) throw new Error(summarize(result));

  if (result.notices.length) await io.notify(`Проверка логов, сутки ${dateKey}:\n${result.notices.join("\n")}`);

  let delivered: boolean | null = null;
  if (opts.post) {
    delivered = await postSummary(client, dateKey, result.messages);
    if (!delivered) {
      await io.notify("Сводка готова, но канал для неё не настроен или недоступен (/lcheck → «Канал и время»). Повторю позже.");
      throw new Error("канал сводки недоступен");
    }
    // Сутки считаются обработанными, даже если часть фракций не прочиталась: повтор целиком продублировал бы
    // сводку. Недостающее владелец добирает вручную (/lcheck → «Проверить сейчас»).
    if (!opts.onlyFactions?.length) markDayDone(dateKey);
    setLastRunSummary({ at: Date.now(), day: dateKey, ok: result.ok, text: summarize(result) });
    if (!result.ok) await io.notify(`Проверка логов прошла с ошибками, в сводке эти фракции помечены ⚠️.\n${summarize(result)}`);
  }
  return { result, delivered };
}

async function tick(client: Client): Promise<void> {
  const s = getSettings();
  if (s.mode !== "legacy" || !s.enabled || !s.channelId) return; // в режиме live сводку ведёт live.ts
  const now = Date.now();
  if (now < startTimeToday(now)) return;
  const dateKey = addDaysToKey(mskDateKey(now), -1);
  if (isDayDone(dateKey) || isLogCheckRunning()) return;

  const owner = ownerId();
  if (!owner) {
    console.error("[logcheck] WH_OWNER_ID не задан — проверка логов невозможна (нужна связь с владельцем для кода входа).");
    return;
  }

  const state = attempts.get(dateKey) ?? { count: 0, nextAt: 0 };
  if (state.count >= MAX_ATTEMPTS || now < state.nextAt) return;
  state.count += 1;
  state.nextAt = now + RETRY_AFTER_MIN * 60_000;
  attempts.set(dateKey, state);

  const io = new ClientIO(client, owner);
  try {
    await runDay(client, dateKey, io, { post: true });
  } catch (err) {
    console.error(`[logcheck] Проверка суток ${dateKey} не удалась (попытка ${state.count}/${MAX_ATTEMPTS}):`, err);
    const message = err instanceof Error ? err.message : String(err);
    setLastRunSummary({ at: Date.now(), day: dateKey, ok: false, text: `Ошибка: ${message}` });
    if (state.count >= MAX_ATTEMPTS) await io.notify(`Проверка логов за ${dateKey} не удалась ${MAX_ATTEMPTS} раза подряд, больше пробовать не буду. Ручной запуск: /lcheck → «Проверить сейчас».`);
  }
  // Старые записи о попытках не копим.
  for (const key of attempts.keys()) if (key < addDaysToKey(dateKey, -3)) attempts.delete(key);
}

// ---------------- недельная сводка: понедельник 00:30 МСК ----------------

const WEEKLY_AT = "00:30";
/** Если дневная проверка за воскресенье к этому часу понедельника так и не прошла, сводка уходит без неё (с пометкой о пробеле). */
const WEEKLY_WAIT_UNTIL = "06:00";
const weeklyAttempts = new Map<string, { count: number; nextAt: number }>();

/** Недельная сводка за неделю, начинающуюся в понедельник weekStart, из накопленных дневных итогов (на сайт не ходит). */
export function buildWeeklyFor(weekStart: string): WeeklyResult | null {
  const factions = getFactions().map((f) => ({ code: f.code, name: f.name }));
  if (!factions.length) return null;
  return buildWeekly(weekStart, getHistory(), factions);
}

/** Отправляет недельную сводку в канал и засчитывает неделю. Вызывается расписанием и /lcheck → «Недельная сводка» с результатом «в канал». */
export async function runWeek(client: Client, weekStart: string): Promise<WeeklyResult> {
  const weekly = buildWeeklyFor(weekStart);
  if (!weekly) throw new Error("не выбрано ни одной фракции (/sklad → «Фракции»)");
  const delivered = await postSummary(client, `week:${weekStart}`, weekly.messages);
  if (!delivered) throw new Error("канал сводки недоступен (/lcheck → «Канал и время»)");
  markWeekDone(weekStart);
  return weekly;
}

async function weeklyTick(client: Client): Promise<void> {
  const s = getSettings();
  if (!s.weeklyEnabled || !s.channelId) return;
  const now = Date.now();
  const thisMonday = mondayOf(mskDateKey(now));
  if (now < mskToUtcMs(thisMonday, WEEKLY_AT)) return;
  const weekStart = addDaysToKey(thisMonday, -7);
  if (isWeekDone(weekStart)) return;
  // Ждём итогов за воскресенье: их даёт дневная проверка в 00:10 (если она ещё в очереди или идёт).
  if (!hasDayStats(addDaysToKey(weekStart, 6)) && now < mskToUtcMs(thisMonday, WEEKLY_WAIT_UNTIL)) return;

  const state = weeklyAttempts.get(weekStart) ?? { count: 0, nextAt: 0 };
  if (state.count >= MAX_ATTEMPTS || now < state.nextAt) return;
  state.count += 1;
  state.nextAt = now + RETRY_AFTER_MIN * 60_000;
  weeklyAttempts.set(weekStart, state);
  try {
    await runWeek(client, weekStart);
    console.log(`[logcheck] Недельная сводка за неделю с ${weekStart} отправлена.`);
  } catch (err) {
    console.error(`[logcheck] Недельная сводка за ${weekStart} не отправлена (попытка ${state.count}/${MAX_ATTEMPTS}):`, err);
    if (state.count >= MAX_ATTEMPTS) {
      const owner = ownerId();
      if (owner) await new ClientIO(client, owner).notify(`Недельная сводка по ПВП за неделю с ${weekStart} не отправилась ${MAX_ATTEMPTS} раза подряд. Отправить вручную: /lcheck → «Недельная сводка» с результатом «в канал».`);
    }
  }
}

// ---------------- запрос за период и разовое оповещение об обновлении ----------------

/** Активность за период from–to (включительно) из накопленных итогов; faction — только эта фракция. */
export function buildPeriodFor(from: string, to: string, faction?: string | null) {
  const factions = getFactions().filter((f) => !faction || f.code === faction).map((f) => ({ code: f.code, name: f.name }));
  if (!factions.length) return null;
  return buildPeriod(from, to, getHistory(), factions);
}

/** Отправляет сообщения запроса за период в канал сводок. */
export function postPeriod(client: Client, from: string, to: string, messages: string[]): Promise<boolean> {
  return postSummary(client, `period:${from}:${to}:${Date.now()}`, messages);
}

let announcing = false;

/**
 * Один раз после обновления: сообщает в канал об обороне поезда и поставках и с какого дня они пишутся.
 * Если канала пока нет — ждёт. Отметка «отправлено» ставится ДО отправки, чтобы ни перезапуск, ни параллельный тик
 * не отправили оповещение второй раз; если отправка не удалась, отметка снимается и попытка повторится.
 */
async function announceTick(client: Client): Promise<void> {
  const s = getSettings();
  if (s.trainAnnounced || !s.channelId || announcing) return;
  announcing = true;
  const alsoExt = !s.extAnnounced; // прошлое оповещение так и не ушло — идёт в этом же сообщении
  setTrainAnnounced(true);
  if (alsoExt) markExtAnnounced();
  try {
    const text = buildAnnouncement({ trainSince: s.trainSince, startMinute: s.startMinute, includeExt: alsoExt ? { extSince: s.extSince, firstDay: historyRange().first } : undefined });
    const sent = await postSummary(client, "train-announce", [text]);
    if (sent) console.log("[logcheck] Оповещение об обновлении отправлено в канал.");
    else {
      setTrainAnnounced(false);
      if (alsoExt) revertExtAnnounced();
    }
  } catch (err) {
    setTrainAnnounced(false);
    if (alsoExt) revertExtAnnounced();
    console.error("[logcheck] Оповещение об обновлении не отправилось, повторю:", err);
  } finally {
    announcing = false;
  }
}

/** Подключает расписание к уже запущенному клиенту. Вызывать один раз. */
export function initLogCheck(client: Client): void {
  setInterval(() => {
    void tick(client).catch((e) => console.error("[logcheck] tick:", e));
    void liveTick(client).catch((e) => console.error("[logcheck] live tick:", e));
    void weeklyTick(client).catch((e) => console.error("[logcheck] weekly tick:", e));
    void announceTick(client).catch((e) => console.error("[logcheck] announce tick:", e));
  }, TICK_MS).unref();
  // Не ждём минуту после старта: оповещение уходит сразу, как только бот подключился.
  setTimeout(() => void liveTick(client).catch((e) => console.error("[logcheck] live:", e)), 20_000).unref();
  setTimeout(() => void announceTick(client).catch((e) => console.error("[logcheck] announce:", e)), 15_000).unref();
}
