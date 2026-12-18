// ===================== НАСТРОЙКИ ПРОВЕРКИ ЛОГОВ =====================
//
// Канал, время запуска, список слов и журнал «за какие сутки уже отправлено» — один JSON-файл
// (LC_STORE_FILE, по умолчанию ./data/logcheck-store.json). Итоги по суткам (только счётчики, для недельной
// сводки и запроса за период) лежат отдельным компактным файлом (LC_HISTORY_FILE, по умолчанию
// ./data/logcheck-history.json). Сами логи нигде не сохраняются: они живут в памяти только на время проверки.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { mskDateKey } from "../activity/time.js";
import { defaultWords, type WordEntry, type WordLevel } from "./words.js";
import { SUPPLY_KINDS, type SupplyKind } from "./parse.js";
import type { FactionResult } from "./report.js";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

interface StoreData {
  guildId: string | null;
  channelId: string | null;
  enabled: boolean;
  /** Во сколько запускать проверку за вчера: минуты от 00:00 МСК (по умолчанию 10 = 00:10). */
  startMinute: number;
  words: WordEntry[];
  /** «2026-11-20» (проверенные сутки) → когда отправлена сводка. Хранятся последние 60. */
  lastRuns: Record<string, number>;
  lastRunSummary: { at: number; day: string; ok: boolean; text: string } | null;
  /** Недельная сводка по понедельникам в 00:30 включена. */
  weeklyEnabled: boolean;
  /** «2026-11-16» (понедельник отчётной недели) → когда отправлена недельная сводка. Хранятся последние 30. */
  weeklyRuns: Record<string, number>;
  /**
   * Итоги ПВП по суткам для недельной сводки: «2026-11-20» → фракция (код) → название и число уникальных игроков
   * по каждому мероприятию. Это только счётчики, самих логов здесь нет. Хранятся последние 120 суток.
   */
  history: Record<string, DayStats>;
  /** С какого дня бот начал записывать ган-шоп, GW и ограбления («2026-12-12»): день первого запуска этой версии. */
  extSince: string;
  /** Оповещение о новых показателях и команде /lcheck → «Активность за период» уже отправлено в канал. */
  extAnnounced: boolean;
  /** С какого дня бот начал записывать оборону поезда и поставки («2026-12-12»): день первого запуска этой версии. */
  trainSince: string;
  /** Оповещение об обороне поезда и поставках уже отправлено в канал (или отправляется прямо сейчас): больше не повторяется. */
  trainAnnounced: boolean;
  /**
   * Как строится сводка: «legacy» — раз в сутки в 00:10 бот читает логи по каждой фракции;
   * «live» — раз в час докачивает общий лог в файлы и обновляет одно сообщение за идущие сутки.
   */
  mode: LogCheckMode;
  /** Сообщения почасовой сводки: «2026-12-13» → канал и ID сообщений (сводка может занимать несколько). Хранятся последние 40 суток. */
  liveMessages: Record<string, LiveMessage>;
}

export type LogCheckMode = "legacy" | "live";
export interface LiveMessage {
  channelId: string;
  ids: string[];
}

/** Итоги суток по одной фракции: только счётчики. */
export interface FactionDay {
  name: string;
  /** ПВП-войны: мероприятие → число уникальных игроков. */
  events: Record<string, number>;
  hummers?: number;
  market?: number;
  /** АирДроп: уникальных игроков, участвовавших в захвате груза. */
  airdrop?: number;
  gunshop?: number;
  gunshopMats?: number;
  gw?: number;
  gwGraffiti?: number;
  gwMoney?: number;
  robbery?: number;
  /** Оборона поезда: p — уникальных игроков, d — доставок груза, c — ящиков в этих доставках. */
  train?: { p: number; d: number; c: number };
  /** Поставки по видам: p — уникальных игроков (участвовали или разгружали), u — разгрузок, q — штук в разгрузках. */
  sup?: Partial<Record<SupplyKind, { p: number; u: number; q: number }>>;
  incomplete?: boolean;
  vzh?: boolean;
  /** Ган-шоп, GW и ограбления в этих итогах записаны. */
  ext?: boolean;
  /** Оборона поезда и поставки в этих итогах записаны: по флагу отличаем «0» от «не записывалось». */
  ext2?: boolean;
}

/** Итоги суток: код фракции → итоги. */
export type DayStats = Record<string, FactionDay>;

export const DEFAULT_START_MINUTE = 10;

function emptyStore(): StoreData {
  return { guildId: null, channelId: null, enabled: true, startMinute: DEFAULT_START_MINUTE, words: defaultWords(), lastRuns: {}, lastRunSummary: null, weeklyEnabled: true, weeklyRuns: {}, history: {}, extSince: mskDateKey(Date.now()), extAnnounced: false, trainSince: mskDateKey(Date.now()), trainAnnounced: false, mode: "live", liveMessages: {} };
}

const DATA_FILE = process.env.LC_STORE_FILE || `${process.cwd()}/data/logcheck-store.json`;
registerStoreFile(DATA_FILE);
const HISTORY_FILE = process.env.LC_HISTORY_FILE || `${process.cwd()}/data/logcheck-history.json`;
registerStoreFile(HISTORY_FILE);
/** Сколько суток итогов хранится (около трёх лет: это примерно 1,4 МБ на 5 фракций). */
const HISTORY_KEEP_DAYS = 1100;

function loadHistory(fallback: unknown): Record<string, DayStats> {
  try {
    if (hasStoreFile(HISTORY_FILE)) {
      const parsed = JSON.parse(readStoreFile(HISTORY_FILE)) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, DayStats>;
    }
  } catch (err) {
    console.error("[logcheck] Не удалось прочитать файл истории:", err);
  }
  // Файла истории ещё нет: старые версии хранили итоги прямо в основном файле — переносим.
  return fallback && typeof fallback === "object" ? (fallback as Record<string, DayStats>) : {};
}

function load(): StoreData {
  const base = emptyStore();
  try {
    if (hasStoreFile(DATA_FILE)) {
      const raw = JSON.parse(readStoreFile(DATA_FILE)) as Partial<StoreData>;
      const words = Array.isArray(raw.words)
        ? raw.words.filter((w): w is WordEntry => !!w && typeof w.word === "string" && (w.level === "hard" || w.level === "soft"))
        : [];
      return {
        guildId: typeof raw.guildId === "string" ? raw.guildId : base.guildId,
        channelId: typeof raw.channelId === "string" ? raw.channelId : base.channelId,
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
        startMinute: typeof raw.startMinute === "number" && raw.startMinute >= 0 && raw.startMinute < 1440 ? raw.startMinute : base.startMinute,
        words: words.length || Array.isArray(raw.words) ? words : base.words,
        lastRuns: raw.lastRuns && typeof raw.lastRuns === "object" ? raw.lastRuns : base.lastRuns,
        lastRunSummary: raw.lastRunSummary ?? base.lastRunSummary,
        weeklyEnabled: typeof raw.weeklyEnabled === "boolean" ? raw.weeklyEnabled : base.weeklyEnabled,
        weeklyRuns: raw.weeklyRuns && typeof raw.weeklyRuns === "object" ? raw.weeklyRuns : base.weeklyRuns,
        history: loadHistory(raw.history),
        extSince: typeof raw.extSince === "string" ? raw.extSince : base.extSince,
        // Новая установка с нуля не получает «оповещение об обновлении»: сообщать не о чем.
        extAnnounced: typeof raw.extAnnounced === "boolean" ? raw.extAnnounced : false,
        // Файл настроек уже был, а этих полей нет — это обновление: оповещение уйдёт один раз.
        trainSince: typeof raw.trainSince === "string" ? raw.trainSince : base.trainSince,
        trainAnnounced: typeof raw.trainAnnounced === "boolean" ? raw.trainAnnounced : false,
        // После обновления сразу включается новый режим (поля в файле ещё нет); явный выбор владельца сохраняется.
        mode: raw.mode === "legacy" ? "legacy" : "live",
        liveMessages: raw.liveMessages && typeof raw.liveMessages === "object" ? raw.liveMessages : base.liveMessages,
      };
    }
  } catch (err) {
    console.error("[logcheck] Не удалось прочитать файл настроек, начинаю с настроек по умолчанию:", err);
  }
  base.history = loadHistory(null);
  base.extAnnounced = true;
  base.trainAnnounced = true;
  return base;
}

const data: StoreData = load();
let saveScheduled = false;
let historySaveScheduled = false;

function persist(): void {
  if (saveScheduled) return;
  saveScheduled = true;
  queueMicrotask(() => {
    saveScheduled = false;
    try {
      mkdirSync(dirname(DATA_FILE), { recursive: true });
      // История лежит в своём файле (компактно), в основной не пишется.
      writeStoreFile(DATA_FILE, JSON.stringify({ ...data, history: undefined }, null, 2));
    } catch (err) {
      console.error("[logcheck] Не удалось сохранить файл настроек:", err);
    }
  });
}

function persistHistory(): void {
  if (historySaveScheduled) return;
  historySaveScheduled = true;
  queueMicrotask(() => {
    historySaveScheduled = false;
    try {
      mkdirSync(dirname(HISTORY_FILE), { recursive: true });
      writeStoreFile(HISTORY_FILE, JSON.stringify(data.history));
    } catch (err) {
      console.error("[logcheck] Не удалось сохранить файл истории:", err);
    }
  });
}

// Первый запуск после обновления: записываем дату начала записи новых показателей и переносим историю в свой файл.
persist();
persistHistory();

export const getSettings = (): Readonly<StoreData> => data;
export const getWords = (): WordEntry[] => data.words;

export function setChannel(guildId: string, channelId: string): void {
  data.guildId = guildId;
  data.channelId = channelId;
  persist();
}

export function setMode(mode: LogCheckMode): void {
  data.mode = mode;
  persist();
}

export const getLiveMessage = (dateKey: string): LiveMessage | null => data.liveMessages[dateKey] ?? null;

export function setLiveMessage(dateKey: string, msg: LiveMessage): void {
  data.liveMessages[dateKey] = msg;
  const keys = Object.keys(data.liveMessages).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 40))) delete data.liveMessages[k];
  persist();
}

export function setEnabled(value: boolean): void {
  data.enabled = value;
  persist();
}

export function setStartMinute(minute: number): void {
  data.startMinute = minute;
  persist();
}

// ---- слова ----

/** true — добавлено или перенесено на другой уровень; false — уже есть с таким же уровнем. */
export function addWord(word: string, level: WordLevel): boolean {
  const existing = data.words.find((w) => w.word === word);
  if (existing) {
    if (existing.level === level) return false;
    existing.level = level;
  } else data.words.push({ word, level });
  persist();
  return true;
}

export function removeWord(word: string): boolean {
  const before = data.words.length;
  data.words = data.words.filter((w) => w.word !== word);
  if (data.words.length === before) return false;
  persist();
  return true;
}

export function resetWords(): void {
  data.words = defaultWords();
  persist();
}

// ---- журнал запусков ----

export const isDayDone = (dateKey: string): boolean => dateKey in data.lastRuns;

export function markDayDone(dateKey: string): void {
  data.lastRuns[dateKey] = Date.now();
  const keys = Object.keys(data.lastRuns).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete data.lastRuns[k];
  persist();
}

export function setLastRunSummary(summary: NonNullable<StoreData["lastRunSummary"]>): void {
  data.lastRunSummary = summary;
  persist();
}

// ---- история ПВП и недельные сводки ----

export const getHistory = (): Readonly<Record<string, DayStats>> => data.history;
export const hasDayStats = (dateKey: string): boolean => dateKey in data.history;

/** Запоминает итоги суток по прочитанным фракциям (фракции с ошибкой не трогаем). Повторная проверка суток обновляет данные. */
export function recordDayStats(dateKey: string, factions: Pick<FactionResult, "code" | "name" | "error" | "incomplete" | "hummers" | "market" | "airdrop" | "gunshop" | "gw" | "robbery" | "pvp" | "train" | "supply">[], vzh: "yes" | "no" | "unknown"): void {
  const day: DayStats = { ...(data.history[dateKey] ?? {}) };
  let any = false;
  for (const f of factions) {
    if (f.error) continue;
    // Если на этот раз проверить ВЗХ не удалось, прежнюю отметку не теряем.
    const hadVzh = vzh === "yes" || (vzh === "unknown" && day[f.code]?.vzh === true);
    const sup: NonNullable<FactionDay["sup"]> = {};
    for (const kind of SUPPLY_KINDS) {
      const s = f.supply[kind];
      if (s.players.size || s.unloads) sup[kind] = { p: s.players.size, u: s.unloads, q: s.qty };
    }
    day[f.code] = {
      ...(hadVzh ? { vzh: true } : {}),
      name: f.name,
      events: Object.fromEntries([...f.pvp.entries()].map(([event, ids]) => [event, ids.size])),
      ...(f.hummers ? { hummers: f.hummers } : {}),
      ...(f.market.size ? { market: f.market.size } : {}),
      ...(f.airdrop.size ? { airdrop: f.airdrop.size } : {}),
      ...(f.gunshop.unloads ? { gunshop: f.gunshop.unloads, gunshopMats: f.gunshop.materials } : {}),
      ...(f.gw.wins || f.gw.graffiti ? { gw: f.gw.wins, gwGraffiti: f.gw.graffiti, gwMoney: f.gw.money } : {}),
      ...(f.robbery.count ? { robbery: f.robbery.count } : {}),
      ...(f.train.players.size || f.train.deliveries ? { train: { p: f.train.players.size, d: f.train.deliveries, c: f.train.crates } } : {}),
      ...(Object.keys(sup).length ? { sup } : {}),
      ...(f.incomplete ? { incomplete: true } : {}),
      // Метки «ган-шоп/GW/ограбления» и «поезд/поставки» в этих итогах записаны: по ним отличаем «0» от «не записывалось».
      ext: true,
      ext2: true,
    };
    any = true;
  }
  if (!any) return;
  data.history[dateKey] = day;
  const keys = Object.keys(data.history).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - HISTORY_KEEP_DAYS))) delete data.history[k];
  persistHistory();
}

/** Самые ранние и самые поздние сутки в истории и первые сутки с новыми показателями (ган-шоп, GW, ограбления). */
export function historyRange(): { first: string | null; last: string | null; firstExt: string | null; firstExt2: string | null; days: number; keepDays: number } {
  const keys = Object.keys(data.history).sort();
  const firstExt = keys.find((k) => Object.values(data.history[k]).some((f) => f.ext)) ?? null;
  const firstExt2 = keys.find((k) => Object.values(data.history[k]).some((f) => f.ext2)) ?? null;
  return { first: keys[0] ?? null, last: keys.at(-1) ?? null, firstExt, firstExt2, days: keys.length, keepDays: HISTORY_KEEP_DAYS };
}

export function markExtAnnounced(): void {
  data.extAnnounced = true;
  persist();
}

/** Откат отметки старого оповещения, если его не удалось отправить вместе с новым. */
export function revertExtAnnounced(): void {
  data.extAnnounced = false;
  persist();
}

/** Ставит/снимает отметку «оповещение об обороне поезда и поставках отправлено». */
export function setTrainAnnounced(value: boolean): void {
  data.trainAnnounced = value;
  persist();
}

export const setWeeklyEnabled = (value: boolean): void => {
  data.weeklyEnabled = value;
  persist();
};

export const isWeekDone = (weekStart: string): boolean => weekStart in data.weeklyRuns;

export function markWeekDone(weekStart: string): void {
  data.weeklyRuns[weekStart] = Date.now();
  const keys = Object.keys(data.weeklyRuns).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 30))) delete data.weeklyRuns[k];
  persist();
}
