// ===================== СЛУЧАИ «НИК НЕ ПО ФОРМЕ» =====================
//
// Один случай — один игрок, у которого бот нашёл ник не по форме. У случая до двух сообщений в канале проверки
// ников управляющего сервера (предупреждение №1 и, через 12 часов, №2), у каждого сообщения свои кнопки и своя
// история действий. Хранится в отдельном JSON-файле (NICK_CASES_FILE, по умолчанию ./data/nick-cases.json),
// попадает в общие бэкапы (storage.ts). Состояние загружаем в память, меняем на месте, сохраняем отложенно.

import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

/** Через сколько после первого предупреждения бот проверяет ник повторно. */
export const RECHECK_AFTER_MS = 12 * 60 * 60_000;
/** Закрытые случаи хранятся ещё столько, потом удаляются. */
const KEEP_CLOSED_MS = 30 * 24 * 60 * 60_000;

export type NickActionKind = "warn" | "role" | "kick" | "skip" | "rename";

export interface NickAction {
  kind: NickActionKind;
  /** Кто нажал кнопку (Discord ID). */
  by: string;
  at: number;
}

export interface NickCaseMessage {
  /** 1 — первое предупреждение, 2 — повторное (через 12 часов). */
  stage: 1 | 2;
  channelId: string;
  messageId: string;
  /** Ник и причина на момент проверки. */
  nickname: string | null;
  text: string;
  /** Только приписка (cpt и т. п.): ник по форме верен, нарушение некритично. */
  soft: boolean;
  sentAt: number;
  actions: NickAction[];
  /** Вместо этого сообщения отправлено более новое (предупреждение №2): оно становится серым и без кнопок. */
  superseded?: boolean;
  /** Вопрос «Сменить ник на … ? Да / Нет», который сейчас висит под этим предупреждением (кнопка «Сменить принудительно»). */
  pending?: { name: string; id: string; channelId: string; messageId: string };
}

export interface NickCase {
  id: string;
  serverGuildId: string;
  hubGuildId: string;
  userId: string;
  username: string;
  /** Аватар игрока для карточки (ссылка Discord на момент проверки). */
  avatarUrl?: string;
  createdAt: number;
  /** Когда нужна повторная проверка; null — её не будет (уже сделана или случай закрыт). */
  recheckAt: number | null;
  /** Причина закрытия; null — случай открыт. */
  closed: string | null;
  closedAt?: number;
  messages: NickCaseMessage[];
}

interface StoreData {
  cases: Record<string, NickCase>;
}

const DATA_FILE = process.env.NICK_CASES_FILE || `${process.cwd()}/data/nick-cases.json`;
registerStoreFile(DATA_FILE);

function load(): StoreData {
  try {
    if (hasStoreFile(DATA_FILE)) {
      const parsed = JSON.parse(readStoreFile(DATA_FILE));
      return { cases: parsed.cases ?? {} };
    }
  } catch (err) {
    console.error("[network] Не удалось прочитать файл случаев с никами, начинаю с чистого состояния:", err);
  }
  return { cases: {} };
}

const data: StoreData = load();
let saveScheduled = false;

export function persistCases(): void {
  if (saveScheduled) return;
  saveScheduled = true;
  queueMicrotask(() => {
    saveScheduled = false;
    try {
      mkdirSync(dirname(DATA_FILE), { recursive: true });
      writeStoreFile(DATA_FILE, JSON.stringify(data, null, 2));
    } catch (err) {
      console.error("[network] Не удалось сохранить файл случаев с никами:", err);
    }
  });
}

export const getCase = (id: string): NickCase | null => data.cases[id] ?? null;
export const listCases = (): NickCase[] => Object.values(data.cases);

/** Открытый случай по этому игроку на этом фракционном сервере. */
export const openCaseFor = (serverGuildId: string, userId: string): NickCase | null =>
  listCases().find((c) => !c.closed && c.serverGuildId === serverGuildId && c.userId === userId) ?? null;

export const openCasesOf = (serverGuildId: string): NickCase[] => listCases().filter((c) => !c.closed && c.serverGuildId === serverGuildId);

/** Новый случай (ещё не сохранён: сохраняется после того, как сообщение ушло в канал, см. addCase). */
export function newCase(base: Pick<NickCase, "serverGuildId" | "hubGuildId" | "userId" | "username" | "avatarUrl">): NickCase {
  const now = Date.now();
  return { ...base, id: randomBytes(4).toString("hex"), createdAt: now, recheckAt: now + RECHECK_AFTER_MS, closed: null, messages: [] };
}

export function addCase(c: NickCase): void {
  data.cases[c.id] = c;
  persistCases();
}

/** Убирает старые закрытые случаи. */
export function pruneCases(now: number): void {
  let changed = false;
  for (const c of listCases()) {
    if (c.closed && now - (c.closedAt ?? c.createdAt) > KEEP_CLOSED_MS) {
      delete data.cases[c.id];
      changed = true;
    }
  }
  if (changed) persistCases();
}
