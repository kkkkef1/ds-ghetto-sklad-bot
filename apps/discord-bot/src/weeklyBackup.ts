// ===================== НЕДЕЛЬНЫЙ АРХИВ НАСТРОЕК ВЛАДЕЛЬЦУ В ЛИЧКУ =====================
//
// Раз в неделю, в воскресенье в 05:00 по МСК, бот собирает все исправные файлы настроек (те же, что идут в суточные
// бэкапы на сервере, см. storage.ts) в один сжатый файл и присылает его в личные сообщения владельцу (WH_OWNER_ID).
// Без шифрования; присланные ранее архивы бот не удаляет. В архив не входят сырые логи (logcheck-raw) и .env.
// Если личка закрыта или отправка не удалась, пишет только в журнал, других каналов нет; повтор через час.
// Если бот был выключен в 05:00, архив уйдёт при запуске в то же воскресенье. «Прислать архив сейчас» — в /network.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Events, type Client } from "discord.js";
import { MINUTE_MS, MSK_OFFSET_MS, mskDateKey, weekdayOfKey } from "./activity/time.js";
import { backupFileName, packBackup } from "./backupArchive.js";
import { hasStoreFile, readStoreFile, registerStoreFile, registeredFiles, writeStoreFile } from "./storage.js";
import { ownerId } from "./warehouse/scheduler.js";

const SUNDAY = 0;
const SEND_AT_MINUTE = 5 * 60; // 05:00 МСК
const TICK_MS = MINUTE_MS;
const RETRY_AFTER_MS = 60 * MINUTE_MS;
/** Лимит Discord на вложение у бота с запасом. */
const MAX_ATTACHMENT_BYTES = 9 * 1024 * 1024;
const DAY_MS = 24 * 60 * MINUTE_MS;

const STATE_FILE = process.env.WEEKLY_BACKUP_STATE_FILE || `${process.cwd()}/data/weekly-backup.json`;
registerStoreFile(STATE_FILE);

interface State {
  /** Воскресенье (ГГГГ-ММ-ДД, МСК), за которое архив уже отправлен. */
  lastSentDateKey: string | null;
}

function loadState(): State {
  try {
    if (hasStoreFile(STATE_FILE)) {
      const parsed = JSON.parse(readStoreFile(STATE_FILE));
      return { lastSentDateKey: typeof parsed.lastSentDateKey === "string" ? parsed.lastSentDateKey : null };
    }
  } catch (err) {
    console.error("[backup] Не удалось прочитать состояние недельного архива:", err);
  }
  return { lastSentDateKey: null };
}

const state: State = loadState();

function saveState(): void {
  try {
    writeStoreFile(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (err) {
    console.error("[backup] Не удалось сохранить состояние недельного архива:", err);
  }
}

/** Пора ли слать недельный архив: воскресенье, не раньше 05:00 МСК, за эти сутки ещё не отправлялся. */
export function isWeeklyBackupDue(now: number, lastSentDateKey: string | null): boolean {
  const key = mskDateKey(now);
  if (weekdayOfKey(key) !== SUNDAY) return false;
  const minuteOfDay = Math.floor((((now + MSK_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS / MINUTE_MS);
  return minuteOfDay >= SEND_AT_MINUTE && lastSentDateKey !== key;
}

/** Исправные файлы настроек: имя файла (без пути) -> содержимое. Повреждённые и посторонние пропускаются. */
export function collectBackupFiles(): { files: Record<string, string>; skipped: string[] } {
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  for (const file of registeredFiles()) {
    const name = path.basename(file);
    if (name.startsWith(".") || name.endsWith(".env")) continue; // секреты в архив не кладём
    if (!existsSync(file)) continue;
    try {
      const text = readFileSync(file, "utf8");
      JSON.parse(text);
      files[name] = text;
    } catch {
      skipped.push(name);
      console.error(`[backup] ${file} не читается как JSON, в архив не кладу.`);
    }
  }
  return { files, skipped };
}

let sending = false;

/** Собирает архив и отправляет владельцу в личку. Ничего не пишет в каналы. */
export async function sendBackup(client: Client, now: number = Date.now()): Promise<{ ok: boolean; text: string }> {
  if (sending) return { ok: false, text: "Архив уже отправляется." };
  sending = true;
  try {
    const owner = ownerId();
    if (!owner) {
      console.error("[backup] WH_OWNER_ID не задан: некому отправлять архив настроек.");
      return { ok: false, text: "❌ Не задан WH_OWNER_ID: некому отправить архив." };
    }
    const { files, skipped } = collectBackupFiles();
    const count = Object.keys(files).length;
    if (!count) return { ok: false, text: "❌ Нет ни одного исправного файла настроек для архива." };
    const gz = packBackup(files, now);
    if (gz.length > MAX_ATTACHMENT_BYTES) {
      console.error(`[backup] Архив ${Math.round(gz.length / 1024)} КБ больше лимита Discord, не отправляю.`);
      return { ok: false, text: "❌ Архив слишком большой для отправки в Discord (подробности в журнале)." };
    }
    try {
      const user = await client.users.fetch(owner);
      await user.send({
        content: `📦 Архив настроек бота на ${mskDateKey(now)}: файлов ${count}, ${Math.max(1, Math.round(gz.length / 1024))} КБ.${skipped.length ? ` Пропущены нечитаемые: ${skipped.join(", ")}.` : ""}`,
        files: [{ attachment: gz, name: backupFileName(now) }],
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      console.error("[backup] Не удалось отправить архив настроек владельцу в личку:", err);
      return { ok: false, text: "❌ Не удалось отправить в личку (возможно, личка закрыта). Подробности в журнале." };
    }
    console.log(`[backup] Архив настроек отправлен владельцу: ${count} файл(ов), ${gz.length} байт.`);
    return { ok: true, text: `✅ Архив настроек отправлен владельцу в личные сообщения (файлов: ${count}).` };
  } finally {
    sending = false;
  }
}

/** Кнопка «Прислать архив сейчас»: на недельное расписание не влияет. */
export const sendBackupNow = (client: Client) => sendBackup(client);

/** Планировщик недельного архива. Вызывать один раз до login. */
export function initWeeklyBackup(client: Client): void {
  let nextTryAt = 0;
  const tick = async () => {
    const now = Date.now();
    if (now < nextTryAt || !isWeeklyBackupDue(now, state.lastSentDateKey)) return;
    const result = await sendBackup(client, now);
    if (result.ok) {
      state.lastSentDateKey = mskDateKey(now);
      saveState();
    } else {
      nextTryAt = now + RETRY_AFTER_MS;
    }
  };
  client.once(Events.ClientReady, () => {
    void tick().catch((err) => console.error("[backup] Ошибка недельного архива:", err));
    setInterval(() => void tick().catch((err) => console.error("[backup] Ошибка недельного архива:", err)), TICK_MS).unref();
  });
}
