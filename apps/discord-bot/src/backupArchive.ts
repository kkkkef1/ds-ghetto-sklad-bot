// ===================== АРХИВ НАСТРОЕК: УПАКОВКА И РАСПАКОВКА =====================
//
// Один сжатый файл (gzip поверх JSON): { format, version, createdAt, files: { "имя.json": "содержимое" } }.
// Без внешних программ и библиотек. Распаковывает его `restoreBackup.ts`. Модуль ничего не знает про Discord,
// поэтому его безопасно запускать отдельно от бота.

import { gunzipSync, gzipSync } from "node:zlib";
import { mskDateKey } from "./activity/time.js";

export const BACKUP_FORMAT = "ds-ghetto-sklad-bot-backup";

export interface BackupBundle {
  format: typeof BACKUP_FORMAT;
  version: 1;
  /** Момент создания, ISO (UTC). */
  createdAt: string;
  /** Имя файла (без пути) -> его содержимое как текст. */
  files: Record<string, string>;
}

export const backupFileName = (now: number): string => `ds-ghetto-sklad-bot-backup-${mskDateKey(now)}.json.gz`;

export function packBackup(files: Record<string, string>, now: number = Date.now()): Buffer {
  const bundle: BackupBundle = { format: BACKUP_FORMAT, version: 1, createdAt: new Date(now).toISOString(), files };
  return gzipSync(Buffer.from(JSON.stringify(bundle), "utf8"), { level: 9 });
}

/** Распаковывает и проверяет архив. Бросает Error с понятным текстом, если это не наш архив. */
export function unpackBackup(gz: Buffer): BackupBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(gunzipSync(gz).toString("utf8"));
  } catch {
    throw new Error("Файл не читается: это не архив настроек бота или он повреждён.");
  }
  const b = parsed as Partial<BackupBundle> | null;
  if (!b || b.format !== BACKUP_FORMAT || b.version !== 1 || typeof b.files !== "object" || b.files === null) {
    throw new Error("Это не архив настроек этого бота (или другой версии).");
  }
  for (const [name, content] of Object.entries(b.files)) {
    if (typeof content !== "string") throw new Error(`Файл «${name}» в архиве повреждён.`);
  }
  return b as BackupBundle;
}
