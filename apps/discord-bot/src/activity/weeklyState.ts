// Состояние недельных напоминаний: по одному на управляющий сервер. Файл data/meeting-reminder.json.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

export interface ReminderState {
  /** Понедельник недели, для которой создано напоминание. */
  week: string;
  channelId: string | null;
  messageId: string | null;
  /** Последний нарисованный вид: правим сообщение, только когда он меняется. */
  signature: string;
}

const FILE = process.env.MEETING_REMINDER_FILE || `${process.cwd()}/data/meeting-reminder.json`;
registerStoreFile(FILE);

function load(): Record<string, ReminderState> {
  try {
    if (hasStoreFile(FILE)) return JSON.parse(readStoreFile(FILE)) ?? {};
  } catch (err) {
    console.error("[meeting-reminder] Не удалось прочитать файл, начинаю с пустого:", err);
  }
  return {};
}

const data = load();
let scheduled = false;

function persist(): void {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    try {
      mkdirSync(dirname(FILE), { recursive: true });
      writeStoreFile(FILE, JSON.stringify(data, null, 2));
    } catch (err) {
      console.error("[meeting-reminder] Не удалось сохранить файл:", err);
    }
  });
}

export const getState = (hubGuildId: string): ReminderState | undefined => data[hubGuildId];
export function setState(hubGuildId: string, state: ReminderState): void {
  data[hubGuildId] = state;
  persist();
}
