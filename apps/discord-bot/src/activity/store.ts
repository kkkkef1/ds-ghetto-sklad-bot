// ===================== ХРАНИЛИЩЕ МП И СОБРАНИЙ =====================
//
// Отдельный JSON-файл (ACTIVITY_DATA_FILE, по умолчанию ./data/activity-store.json),
// не связанный с capt-store.json. Тот же принцип: загрузили в память, меняем
// на месте, сохраняем отложенно. Бот работает одним процессом.

import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

export interface GuildSettings {
  guildId: string;
  /** N1 «Активити МП»: анонсы, напоминания и итоги. */
  announceChannelId: string | null;
  /** N2: отметки админов и проверка присутствия для старшего. */
  reportChannelId: string | null;
  /** Роли «админов» — те, кто отмечается и может регистрировать собрания. */
  adminRoleIds: string[];
  /** Роль старшего админа — подтверждает «был / не был». */
  seniorRoleId: string | null;
}

export interface ActivityEvent {
  id: string;
  guildId: string;
  name: string;
  /** 0 = вс ... 6 = сб */
  weekdays: number[];
  /** «ЧЧ:ММ» по МСК */
  startTime: string;
  /** За сколько минут до начала нужно быть в игре. */
  prepMinutes: number;
  /** Во сколько в день МП писать анонс, «ЧЧ:ММ» по МСК. */
  postTime: string;
  pingRoleId: string | null;
  enabled: boolean;
  /** Даты «ГГГГ-ММ-ДД», когда регулярного МП не будет. */
  skipDates: string[];
  /** Разовые даты (переносы): МП в эту дату и это время. */
  extraDates: { date: string; startTime: string }[];
}

export interface Mark {
  status: "yes" | "no";
  changedAt: number;
  /** Устарело: раньше у каждой отметки было своё сообщение в N2, теперь одно общее (boardMessages). */
  messageId: string | null;
}

export interface MessageRef {
  channelId: string;
  messageId: string;
}

export interface Occurrence {
  id: string;
  kind: "event" | "meeting";
  guildId: string;
  eventId: string | null;
  /** Название МП или название роли-фракции для собрания. */
  title: string;
  pingRoleId: string | null;
  startAt: number;
  prepMinutes: number;
  createdAt: number;
  announce: (MessageRef & { postedAt: number }) | null;
  /** Версия вида анонса, в котором сообщение нарисовано в последний раз (у старых записей поля нет = 1). */
  announceLayout?: number;
  /** Личные напоминания в ЛС («Буду», за 15 минут до начала) уже обработаны. */
  dmRemindDone?: boolean;
  reminderDone: boolean;
  /** Сообщение-напоминание в N1: после начала МП оно редактируется в итоги (у старых записей поля нет). */
  reminderMessage?: MessageRef | null;
  closed: boolean;
  canceled: boolean;
  /** userId -> отметка «буду / не буду». */
  marks: Record<string, Mark>;
  /** userId -> серверный ник на момент последней отметки/проверки. */
  names: Record<string, string>;
  /** Список админов для проверки присутствия (null — ещё не составлен). */
  adminIds: string[] | null;
  /** userId -> решение старшего. */
  confirm: Record<string, "present" | "absent">;
  /**
   * Одно сообщение на МП в N2 (отметки «буду / не буду»; после итогов оно же становится итоговым).
   * У старых записей поля нет — читать через `?? []`.
   */
  boardMessages?: MessageRef[];
  reportMessages: MessageRef[];
  reportDone: boolean;
  summaryMessages: MessageRef[];
  summaryDone: boolean;
  /** Через час после начала итоги получают окончательный вид (неотмеченные — поимённо). */
  summaryFinalized?: boolean;
  /** Когда старший подтвердил присутствие всех (сбрасывается, если он снял чьё-то решение). */
  confirmedAllAt?: number | null;
  /** Кнопки «был / не был» у сообщения старшего отключены. */
  buttonsLocked?: boolean;
  /** userId -> сколько времени (мс) человек провёл в голосовом канале собрания по замерам бота и когда его видели в последний раз. */
  voice?: Record<string, { ms: number; lastSeenAt: number }>;
  /** Когда был последний замер голосового канала (есть только если канал собрания настроен). */
  voiceSampledAt?: number;
  /** Кого бот уже сам пометил «был» по голосовому каналу: повторно не помечает, даже если старший снял отметку. */
  voiceApplied?: Record<string, true>;
  /** Бот поставил «был» по голосовому каналу, но сообщение старшему и итоги ещё не перерисованы. */
  voiceDirty?: boolean;
  /** Счётчик неудачных попыток по этапам, чтобы не долбить Discord бесконечно. */
  failures: Record<string, number>;
}

/** Настройки личных напоминаний человека: off — отключил; noticed — уже получал первое сообщение с подсказкой про команду. */
export interface ReminderPref {
  off?: boolean;
  noticed?: boolean;
}

interface StoreData {
  guilds: Record<string, GuildSettings>;
  events: Record<string, ActivityEvent>;
  occurrences: Record<string, Occurrence>;
  reminderPrefs: Record<string, ReminderPref>;
}

const DATA_FILE = process.env.ACTIVITY_DATA_FILE || `${process.cwd()}/data/activity-store.json`;
registerStoreFile(DATA_FILE);

function load(): StoreData {
  try {
    if (hasStoreFile(DATA_FILE)) {
      const parsed = JSON.parse(readStoreFile(DATA_FILE));
      return {
        guilds: parsed.guilds ?? {},
        events: parsed.events ?? {},
        occurrences: parsed.occurrences ?? {},
        reminderPrefs: parsed.reminderPrefs ?? {},
      };
    }
  } catch (err) {
    console.error("[activity] Не удалось прочитать файл данных, начинаю с чистого состояния:", err);
  }
  return { guilds: {}, events: {}, occurrences: {}, reminderPrefs: {} };
}

const data: StoreData = load();
let saveScheduled = false;

export function persist(): void {
  if (saveScheduled) return;
  saveScheduled = true;
  queueMicrotask(() => {
    saveScheduled = false;
    try {
      mkdirSync(dirname(DATA_FILE), { recursive: true });
      writeStoreFile(DATA_FILE, JSON.stringify(data, null, 2));
    } catch (err) {
      console.error("[activity] Не удалось сохранить файл данных:", err);
    }
  });
}

function newId(): string {
  return randomBytes(4).toString("hex");
}

// ---- настройки серверов ----

export function getGuildSettings(guildId: string): GuildSettings {
  return (
    data.guilds[guildId] ?? {
      guildId,
      announceChannelId: null,
      reportChannelId: null,
      adminRoleIds: [],
      seniorRoleId: null,
    }
  );
}

export function updateGuildSettings(guildId: string, patch: Partial<Omit<GuildSettings, "guildId">>): GuildSettings {
  const next = { ...getGuildSettings(guildId), ...patch, guildId };
  data.guilds[guildId] = next;
  persist();
  return next;
}

// ---- МП ----

export function listEvents(guildId?: string): ActivityEvent[] {
  return Object.values(data.events).filter((e) => !guildId || e.guildId === guildId);
}

export function getEvent(id: string): ActivityEvent | undefined {
  return data.events[id];
}

export function addEvent(event: Omit<ActivityEvent, "id" | "enabled" | "skipDates" | "extraDates">): ActivityEvent {
  const created: ActivityEvent = { ...event, id: newId(), enabled: true, skipDates: [], extraDates: [] };
  data.events[created.id] = created;
  persist();
  return created;
}

export function removeEvent(id: string): boolean {
  if (!data.events[id]) return false;
  delete data.events[id];
  persist();
  return true;
}

// ---- проведения (конкретные МП/собрания с датой) ----

export function listOccurrences(): Occurrence[] {
  return Object.values(data.occurrences);
}

export function getOccurrence(id: string): Occurrence | undefined {
  return data.occurrences[id];
}

export function findEventOccurrence(eventId: string, startAt: number): Occurrence | undefined {
  return Object.values(data.occurrences).find((o) => o.eventId === eventId && o.startAt === startAt);
}

export function createOccurrence(
  base: Pick<Occurrence, "kind" | "guildId" | "eventId" | "title" | "pingRoleId" | "startAt" | "prepMinutes">
): Occurrence {
  const occ: Occurrence = {
    ...base,
    id: newId(),
    createdAt: Date.now(),
    announce: null,
    reminderDone: false,
    closed: false,
    canceled: false,
    marks: {},
    names: {},
    adminIds: null,
    confirm: {},
    boardMessages: [],
    reportMessages: [],
    reportDone: false,
    summaryMessages: [],
    summaryDone: false,
    failures: {},
  };
  data.occurrences[occ.id] = occ;
  persist();
  return occ;
}

export function removeOccurrence(id: string): void {
  delete data.occurrences[id];
  persist();
}

/** Удаляет проведения, с начала которых прошло больше keepDays дней. */
export function pruneOccurrences(now: number, keepDays = 14): void {
  const limit = now - keepDays * 24 * 60 * 60_000;
  let changed = false;
  for (const [id, occ] of Object.entries(data.occurrences)) {
    if (occ.startAt < limit) {
      delete data.occurrences[id];
      changed = true;
    }
  }
  if (changed) persist();
}

// ---- личные напоминания в ЛС ----

export const isReminderOff = (userId: string): boolean => data.reminderPrefs[userId]?.off === true;
export const wasReminderNoticed = (userId: string): boolean => data.reminderPrefs[userId]?.noticed === true;

export function setReminderOff(userId: string, off: boolean): void {
  data.reminderPrefs[userId] = { ...data.reminderPrefs[userId], off };
  persist();
}

export function markReminderNoticed(userId: string): void {
  data.reminderPrefs[userId] = { ...data.reminderPrefs[userId], noticed: true };
  persist();
}
