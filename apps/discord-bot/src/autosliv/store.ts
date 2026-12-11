// ===================== ЛИМИТ /autosliv И СПИСОК АКТИВНЫХ ЗАДАНИЙ =====================
//
// Один запрос от пользователя не чаще раза в 6 часов (считается от момента запуска скачивания).
// Если запрос сорвался не по вине пользователя (сайт, капча, перезапуск бота), лимит возвращается.
// Заодно храним, какие задания сейчас выполняются: если бот перезапустился посреди скачивания,
// при старте мы увидим это, сообщим в канал и уберём недокачанные файлы.

import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

export const COOLDOWN_MS = 6 * 60 * 60_000;

interface ActiveJob {
  channelId: string;
  ownerId: string;
  startedAt: number;
}

interface StoreData {
  /** Включён ли /autosliv. Выключенный не принимает новые запросы; уже идущие доделываются. */
  enabled: boolean;
  /** Discord id → когда пользователь последний раз запустил скачивание. */
  lastStartedAt: Record<string, number>;
  /** id задания → кто и где его ждёт. */
  active: Record<string, ActiveJob>;
}

const DATA_FILE = process.env.AS_STORE_FILE || `${process.cwd()}/data/autosliv-store.json`;
registerStoreFile(DATA_FILE);

function load(): StoreData {
  const base: StoreData = { enabled: true, lastStartedAt: {}, active: {} };
  try {
    if (hasStoreFile(DATA_FILE)) {
      const raw = JSON.parse(readStoreFile(DATA_FILE)) as Partial<StoreData>;
      return {
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
        lastStartedAt: raw.lastStartedAt && typeof raw.lastStartedAt === "object" ? raw.lastStartedAt : base.lastStartedAt,
        active: raw.active && typeof raw.active === "object" ? raw.active : base.active,
      };
    }
  } catch (err) {
    console.error("[autosliv] Не удалось прочитать файл лимитов, начинаю с пустого:", err);
  }
  return base;
}

const data = load();

function save(): void {
  try {
    writeStoreFile(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("[autosliv] Не удалось сохранить файл лимитов:", err);
  }
}

export function isEnabled(): boolean {
  return data.enabled;
}

export function setEnabled(value: boolean): void {
  data.enabled = value;
  save();
}

/** Сколько заданий сейчас выполняется. */
export function activeJobCount(): number {
  return Object.keys(data.active).length;
}

/** Сколько ещё ждать до следующего запроса, мс. 0 — можно. */
export function cooldownLeftMs(userId: string, now: number = Date.now()): number {
  const last = data.lastStartedAt[userId];
  if (!last) return 0;
  return Math.max(0, last + COOLDOWN_MS - now);
}

export function markStarted(userId: string, now: number = Date.now()): void {
  data.lastStartedAt[userId] = now;
  save();
}

/** Сбрасывает лимит пользователя. false — лимита и так не было. */
export function resetLimit(userId: string): boolean {
  if (!(userId in data.lastStartedAt)) return false;
  delete data.lastStartedAt[userId];
  save();
  return true;
}

export function registerJob(jobId: string, job: ActiveJob): void {
  data.active[jobId] = job;
  save();
}

export function unregisterJob(jobId: string): void {
  if (!(jobId in data.active)) return;
  delete data.active[jobId];
  save();
}

/** Задания, которые числились выполняющимися на момент старта бота (то есть были прерваны). */
export function takeInterruptedJobs(): Array<{ jobId: string } & ActiveJob> {
  const jobs = Object.entries(data.active).map(([jobId, j]) => ({ jobId, ...j }));
  if (jobs.length) {
    data.active = {};
    save();
  }
  return jobs;
}
