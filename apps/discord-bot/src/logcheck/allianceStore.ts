// ===================== СОЮЗЫ ФРАКЦИЙ: ХРАНИЛИЩЕ =====================
//
// Канал сообщения, ID сообщения, отпечаток последней публикации и все события о союзах (их мало: десятки в месяц).
// Файл AL_STORE_FILE (по умолчанию ./data/alliances-store.json). Если файла ещё нет, события заполняются начальной
// историей (allianceSeed.ts): логи союзов с 10.11.2026 в докачанных файлах суток могут отсутствовать.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { eventKey, type AllianceEvent } from "./alliances.js";
import { seedEvents } from "./allianceSeed.js";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

interface StoreData {
  guildId: string | null;
  channelId: string | null;
  /** Сообщение с союзами: канал, где оно лежит, и его ID. */
  messageChannelId: string | null;
  messageId: string | null;
  /** Отпечаток опубликованного сообщения. */
  hash: string | null;
  /** Уже прочитаны все файлы общего лога, которые были на диске. */
  backfilled: boolean;
  events: AllianceEvent[];
}

const DATA_FILE = process.env.AL_STORE_FILE || `${process.cwd()}/data/alliances-store.json`;
registerStoreFile(DATA_FILE);

function isEvent(e: unknown): e is AllianceEvent {
  const x = e as AllianceEvent;
  return !!x && (x.k === "on" || x.k === "off" || x.k === "sup" || x.k === "unsup") && typeof x.t === "number" && typeof x.a === "string";
}

function load(): StoreData {
  const base: StoreData = { guildId: null, channelId: null, messageChannelId: null, messageId: null, hash: null, backfilled: false, events: seedEvents() };
  try {
    if (hasStoreFile(DATA_FILE)) {
      const raw = JSON.parse(readStoreFile(DATA_FILE)) as Partial<StoreData>;
      return {
        guildId: typeof raw.guildId === "string" ? raw.guildId : null,
        channelId: typeof raw.channelId === "string" ? raw.channelId : null,
        messageChannelId: typeof raw.messageChannelId === "string" ? raw.messageChannelId : null,
        messageId: typeof raw.messageId === "string" ? raw.messageId : null,
        hash: typeof raw.hash === "string" ? raw.hash : null,
        backfilled: raw.backfilled === true,
        events: Array.isArray(raw.events) ? raw.events.filter(isEvent) : [],
      };
    }
  } catch (err) {
    console.error("[alliances] Не удалось прочитать файл союзов, начинаю с начальной истории:", err);
  }
  return base;
}

const data: StoreData = load();
const keys = new Set(data.events.map(eventKey));
let saveScheduled = false;

function persist(): void {
  if (saveScheduled) return;
  saveScheduled = true;
  queueMicrotask(() => {
    saveScheduled = false;
    try {
      mkdirSync(dirname(DATA_FILE), { recursive: true });
      writeStoreFile(DATA_FILE, JSON.stringify(data));
    } catch (err) {
      console.error("[alliances] Не удалось сохранить файл союзов:", err);
    }
  });
}
persist(); // первый запуск: сразу записываем начальную историю

export const getAllianceSettings = (): Readonly<StoreData> => data;
export const getAllianceEvents = (): readonly AllianceEvent[] => data.events;

/** Добавляет новые события (дубли пропускаются). Возвращает, сколько добавлено. */
export function addAllianceEvents(events: AllianceEvent[]): number {
  let added = 0;
  for (const e of events) {
    const k = eventKey(e);
    if (keys.has(k)) continue;
    keys.add(k);
    data.events.push(e);
    added++;
  }
  if (added) persist();
  return added;
}

export function setAllianceChannel(guildId: string, channelId: string): void {
  data.guildId = guildId;
  data.channelId = channelId;
  data.messageChannelId = null; // в новом канале сообщение создастся заново
  data.messageId = null;
  data.hash = null;
  persist();
}

export function setAllianceMessage(channelId: string, messageId: string, hash: string | null): void {
  data.messageChannelId = channelId;
  data.messageId = messageId;
  data.hash = hash;
  persist();
}

export function markAllianceBackfilled(): void {
  data.backfilled = true;
  persist();
}
