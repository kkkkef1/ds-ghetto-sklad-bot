// ===================== РЕЖИМ «LIVE»: ПОЧАСОВАЯ СВОДКА ИЗ ОБЩЕГО ЛОГА =====================
//
// Раз в час (в HH:02 МСК) бот докачивает общий лог в файл суток (rawlog.ts) и обновляет ОДНО сообщение за идущие сутки:
//   • в 00:02 закрывается прошлый день: финальная докачка, итоговая сводка «День закончен», итоги идут в историю
//     (для недельной сводки) и сутки засчитываются;
//   • с 01:02 создаётся (а дальше каждый час редактируется) сообщение за новый день;
//   • после обновления бота или переключения на этот режим сообщение создаётся сразу, а сутки докачиваются с 00:00.
// Сбой (капча, сайт, канал) — сообщение не меняется, повтор через 10 минут; после 3 неудач подряд владельцу в личку
// уходит одно сообщение (больше никуда). Файлы хранятся 30 суток.

import type { Client, TextBasedChannel } from "discord.js";
import { addDaysToKey, formatDateKey, mskDateKey } from "../activity/time.js";
import { loadSiteConfig } from "../warehouse/config.js";
import { ClientIO } from "../warehouse/discordIO.js";
import { ownerId } from "../warehouse/scheduler.js";
import { SiteSession } from "../warehouse/siteSession.js";
import { withSiteLock } from "../warehouse/siteLock.js";
import { getSettings as getWarehouseSettings } from "../warehouse/store.js";
import { updateAlliances } from "./allianceRun.js";
import { buildDayFromFile } from "./dayBuild.js";
import { cleanupRaw, resetDayFile, syncDay, SyncGapError, type SyncResult } from "./rawlog.js";
import { buildSummary, formatMskHm, type SummaryView } from "./report.js";
import { summarize, windowForDate } from "./runner.js";
import { getLiveMessage, getSettings, isDayDone, markDayDone, recordDayStats, setLastRunSummary, setLiveMessage } from "./store.js";

const HOUR_MS = 3_600_000;
const MSK_OFFSET_MS = 3 * HOUR_MS;
/** Запуск в HH:02: последние секунды часа успевают попасть в лог. */
const RUN_AFTER_MIN = 2;
const RETRY_AFTER_MIN = 10;
const NOTIFY_AFTER_FAILURES = 3;
const DISCORD_UNKNOWN_MESSAGE = 10008;

// ---------------- публикация: одно сообщение, которое редактируется ----------------

async function publish(client: Client, dateKey: string, messages: string[]): Promise<void> {
  const { channelId } = getSettings();
  if (!channelId) throw new Error("канал сводок не задан (/lcheck → «Канал и время»)");
  const channel = (await client.channels.fetch(channelId).catch(() => null)) as TextBasedChannel | null;
  if (!channel || !("send" in channel)) throw new Error("канал сводок недоступен");

  const prev = getLiveMessage(dateKey);
  const ids = prev && prev.channelId === channelId ? [...prev.ids] : [];
  for (let i = 0; i < messages.length; i++) {
    const content = messages[i];
    if (ids[i]) {
      try {
        const msg = await channel.messages.fetch(ids[i]);
        if (msg.content !== content) await msg.edit({ content, allowedMentions: { parse: [] } });
        continue;
      } catch (err) {
        // Сообщение удалили вручную — отправим новое. Любая другая ошибка (сеть, права) — сбой часа, дублей не плодим.
        if ((err as { code?: number }).code !== DISCORD_UNKNOWN_MESSAGE) throw err;
      }
    }
    const sent = await channel.send({ content, allowedMentions: { parse: [] } });
    ids[i] = sent.id;
    setLiveMessage(dateKey, { channelId, ids: ids.slice(0, i + 1) }); // ID сохраняем сразу: сбой дальше не породит дубль
  }
  for (let i = messages.length; i < ids.length; i++) await channel.messages.delete(ids[i]).catch(() => undefined);
  setLiveMessage(dateKey, { channelId, ids: ids.slice(0, messages.length) });
}

// ---------------- один прогон ----------------

async function syncWithRepair(page: Parameters<typeof syncDay>[0], baseUrl: string, serverId: string, dateKey: string): Promise<SyncResult> {
  try {
    return await syncDay(page, { baseUrl, serverId, dateKey });
  } catch (err) {
    if (!(err instanceof SyncGapError)) throw err;
    console.error(`[logcheck/live] Докачка ${dateKey} дала пропуск (${err.message}) — качаю сутки заново.`);
    resetDayFile(dateKey);
    return await syncDay(page, { baseUrl, serverId, dateKey });
  }
}

/** Какие сутки нужно закрыть: прошлые сутки с сообщением или вчера, если они так и не были засчитаны. */
function daysToClose(today: string): string[] {
  const yesterday = addDaysToKey(today, -1);
  const keys = new Set<string>();
  const stored = getSettings().liveMessages;
  for (const k of Object.keys(stored)) if (k < today && !isDayDone(k)) keys.add(k);
  if (!isDayDone(yesterday)) keys.add(yesterday);
  return [...keys].sort();
}

/** Что сделал прогон по одним суткам (для ответа на ручное обновление). */
export interface LiveDayReport {
  day: string;
  closed: boolean;
  /** Строк в файле суток после докачки. */
  rows: number;
  /** Сколько новых строк докачано в этот раз. */
  added: number;
  pages: number;
}

async function runLive(client: Client, io: ClientIO, now: number, opts: { forceToday?: boolean } = {}): Promise<LiveDayReport[]> {
  const today = mskDateKey(now);
  const hour = Math.floor(((now + MSK_OFFSET_MS) % (24 * HOUR_MS)) / HOUR_MS);
  const closing = daysToClose(today);
  // Сообщение за новый день появляется в 01:02; после обновления бота или переключения режима — сразу.
  // Ручное обновление создаёт/обновляет сообщение за текущие сутки в любое время, в том числе до 01:02.
  const updateToday = opts.forceToday || hour >= 1 || !!getLiveMessage(today);
  const days = [...closing, ...(updateToday ? [today] : [])];
  if (!days.length) return [];

  const warehouse = getWarehouseSettings();
  const cfg = loadSiteConfig();
  const synced = new Map<string, SyncResult>();
  await withSiteLock("логи", async () => {
    const session = await SiteSession.open(cfg, io);
    try {
      for (const day of days) {
        const page = await session.ensureLogsPage();
        synced.set(day, await syncWithRepair(page, cfg.baseUrl, warehouse.siteServerId, day));
      }
    } finally {
      await session.close();
    }
  });

  const reports: LiveDayReport[] = [];
  for (const day of days) {
    const built = await buildDayFromFile(day);
    const closed = day < today;
    const view: SummaryView = closed ? { kind: "closed" } : { kind: "live", updatedMs: now };
    const messages = buildSummary(day, built.results, built.vzh, view);
    await publish(client, day, messages);
    const sync = synced.get(day)!;
    reports.push({ day, closed, rows: built.rows, added: sync.added, pages: sync.pages });
    console.log(`[logcheck/live] ${day}: ${closed ? "сутки закрыты" : "обновлено"}, строк в файле ${built.rows} (+${sync.added}, страниц ${sync.pages}).`);
    if (closed) {
      recordDayStats(day, built.results, built.vzh);
      markDayDone(day);
      setLastRunSummary({
        at: Date.now(),
        day,
        ok: true,
        text: summarize({ day: windowForDate(day), results: built.results, vzh: built.vzh, messages, ok: true, notices: [] }),
      });
    }
  }
  // Союзы фракций: из свежедокачанного общего лога. Сбой здесь не должен ломать сводку, поэтому ошибка только в журнал.
  const al = await updateAlliances(client, days);
  if (al.status === "error") console.error(`[alliances] Не удалось обновить сообщение о союзах: ${al.error}`);
  else if (al.status === "created" || al.status === "updated") console.log(`[alliances] Сообщение о союзах ${al.status === "created" ? "создано" : "обновлено"} (новых событий: ${al.newEvents}).`);
  const removed = cleanupRaw(now);
  if (removed) console.log(`[logcheck/live] Удалено файлов старше срока хранения: ${removed}.`);
  return reports;
}

// ---------------- расписание ----------------

let running = false;
let doneSlot = -1;
const failure = { count: 0, nextAt: 0, notified: false };

/** Просит выполнить почасовое обновление при ближайшем тике (после переключения режима). */
export function kickLive(): void {
  doneSlot = -1;
  failure.nextAt = 0;
}

export const isLiveRunning = (): boolean => running;

export type LiveUpdateResult = { ok: true; text: string } | { ok: false; reason: string };

/**
 * Обновить сводку за идущие сутки прямо сейчас, вне расписания: докачать общий лог до этого момента и отредактировать
 * сообщение. Плановое обновление в HH:02 потом продолжит с того же места: докачка идёт по номерам строк (водяной знак,
 * rawlog.ts), в файл попадают только новые строки, поэтому дублей нет. Не запускается, пока идёт другое обновление.
 */
export async function updateLiveNow(client: Client): Promise<LiveUpdateResult> {
  const s = getSettings();
  if (s.mode !== "live") return { ok: false, reason: "Режим сводки сейчас не live — обновлять нечего. Переключите режим на live." };
  if (!s.channelId) return { ok: false, reason: "Канал для сводок не задан." };
  if (!client.isReady()) return { ok: false, reason: "Бот ещё запускается, повторите через минуту." };
  const owner = ownerId();
  if (!owner) return { ok: false, reason: "Не задан WH_OWNER_ID в .env — боту некуда присылать запрос кода входа." };
  if (running) return { ok: false, reason: "Обновление уже идёт (плановое или чужое ручное). Подождите, оно закончится само." };

  running = true;
  const io = new ClientIO(client, owner);
  const now = Date.now();
  try {
    const reports = await runLive(client, io, now, { forceToday: true });
    // Получилось: серия сбоев (если была) закончилась.
    if (failure.notified) await io.notify("Почасовая сводка логов снова работает.");
    failure.count = 0;
    failure.notified = false;
    failure.nextAt = 0;

    const nextHour = (Math.floor(now / HOUR_MS) + 1) * HOUR_MS + RUN_AFTER_MIN * 60_000;
    const lines = reports.map((r) =>
      r.closed
        ? `Сутки ${formatDateKey(r.day)} закрыты: итоговая сводка опубликована (+${r.added} строк, всего ${r.rows}).`
        : `Сутки ${formatDateKey(r.day)}: сводка обновлена в ${formatMskHm(now)} МСК. Докачано строк: ${r.added} (всего за сутки ${r.rows}), страниц прочитано: ${r.pages}.`
    );
    lines.push(`Плановое обновление в ${formatMskHm(nextHour)} МСК докачает только то, что появится после этого момента, без повторов.`);
    return { ok: true, text: lines.join("\n") };
  } catch (err) {
    console.error("[logcheck/live] Ручное обновление не удалось:", err);
    return { ok: false, reason: `Не удалось обновить: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    running = false;
  }
}

export async function liveTick(client: Client): Promise<void> {
  const s = getSettings();
  if (s.mode !== "live" || !s.enabled || !s.channelId || running) return;
  // Клиент Discord входит в самом конце запуска: до готовности любой запрос падает («Expected token to be set…»).
  if (!client.isReady()) return;
  const now = Date.now();
  const slot = Math.floor(now / HOUR_MS);
  if (now < slot * HOUR_MS + RUN_AFTER_MIN * 60_000) return; // HH:00–HH:01 ещё рано
  if (slot === doneSlot || now < failure.nextAt) return;

  const owner = ownerId();
  if (!owner) {
    console.error("[logcheck/live] WH_OWNER_ID не задан — почасовая сводка невозможна (нужна связь с владельцем для кода входа).");
    return;
  }
  running = true;
  const io = new ClientIO(client, owner);
  try {
    await runLive(client, io, now);
    doneSlot = slot;
    if (failure.notified) await io.notify("Почасовая сводка логов снова работает.");
    failure.count = 0;
    failure.notified = false;
  } catch (err) {
    failure.count++;
    failure.nextAt = Date.now() + RETRY_AFTER_MIN * 60_000;
    const where = err instanceof Error ? (err.stack?.split("\n").find((l, i) => i > 0 && l.includes("/")) ?? "").trim().slice(0, 160) : "";
    const message = (err instanceof Error ? err.message : String(err)) + (where ? ` [${where}]` : "");
    console.error(`[logcheck/live] Сбой обновления (подряд: ${failure.count}):`, err);
    setLastRunSummary({ at: Date.now(), day: mskDateKey(now), ok: false, text: `Ошибка почасовой сводки: ${message}` });
    // Только владельцу в личку, один раз за серию сбоев.
    if (failure.count >= NOTIFY_AFTER_FAILURES && !failure.notified) {
      failure.notified = true;
      await io.notify(`Почасовая сводка логов не обновляется уже ${failure.count} попытки подряд (${formatDateKey(mskDateKey(now))}).\nПричина: ${message}\nПовторяю каждые ${RETRY_AFTER_MIN} минут; сообщение в канале остаётся прежним.`);
    }
  } finally {
    running = false;
  }
}
