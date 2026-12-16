// ===================== ПОИСК ИГРОКА В ОБЩЕМ ЛОГЕ ПО ID ИЛИ ИМЕНИ =====================
//
// Для кнопки «Сменить принудительно» (network/nickActions.ts): берёт файлы общего лога по суткам (rawlog.ts) от
// новых к старым и в первых же сутках, где игрок встречается, возвращает его самую свежую запись: ник и ID.
// Файлы читаются построчно (в память целиком не грузятся); строки без искомого сначала отсеиваются простым
// поиском подстроки и в JSON не разбираются.

import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { addDaysToKey, mskDateKey } from "../activity/time.js";
import { RAW_KEEP_DAYS, dayFile } from "./rawlog.js";

export interface LogIdentity {
  /** Ник из лога: Имя_Фамилия. */
  name: string;
  id: string;
  /** Сутки (МСК, ГГГГ-ММ-ДД), в которых найдена запись, и время строки как на сайте. */
  dateKey: string;
  time: string;
  /** Как нашли. */
  by: "id" | "name";
}

export type IdentityQuery = { id: string } | { name: string };

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, "_");

/** Самая свежая запись игрока в логах за последние RAW_KEEP_DAYS суток; null — не найден. */
export async function findLatestIdentity(query: IdentityQuery, now: number = Date.now()): Promise<LogIdentity | null> {
  const byId = "id" in query;
  const needle = byId ? query.id : norm(query.name);
  const today = mskDateKey(now);
  for (let back = 0; back <= RAW_KEEP_DAYS; back++) {
    const dateKey = addDaysToKey(today, -back);
    const file = dayFile(dateKey);
    if (!existsSync(file)) continue;
    let last: LogIdentity | null = null;
    const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      if (byId ? !line.includes(needle) : !line.toLowerCase().includes(needle)) continue;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        continue; // оборванная строка
      }
      // Строка файла: [номер, «Ник [ID]», ник, ID, фракция, текст, время].
      if (!Array.isArray(row) || row.length !== 7) continue;
      const name = String(row[2] ?? "");
      const id = String(row[3] ?? "");
      if (!name || !id) continue;
      if (byId ? id !== needle : norm(name) !== needle) continue;
      last = { name, id, dateKey, time: String(row[6] ?? ""), by: byId ? "id" : "name" };
    }
    if (last) return last; // строки идут по возрастанию номеров, значит последняя совпавшая — самая свежая
  }
  return null;
}
