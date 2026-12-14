// ===================== ИТОГИ СУТОК ИЗ ФАЙЛА ОБЩЕГО ЛОГА =====================
//
// Читает файл суток построчно (rawlog.ts) и собирает счётчики по фракциям из /sklad → «Фракции»
// в том же виде FactionResult, что и режим legacy: дальше работают те же сводка, история и недельная сводка.

import { KNOWN_FACTIONS, getFactions } from "../warehouse/store.js";
import { parseRow } from "./parse.js";
import { readDayRows } from "./rawlog.js";
import { shortFactionName, type FactionResult, type VzhStatus } from "./report.js";
import { applyRow, newFactionResult } from "./rowStats.js";
import { getWords } from "./store.js";
import { WordMatcher } from "./words.js";

const norm = (s: string): string => s.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

/** Итоги суток по файлу: по фракциям из /sklad → «Фракции» и признак ВЗХ (хаммер вывезла любая фракция, даже не из списка). */
export async function buildDayFromFile(dateKey: string): Promise<{ results: FactionResult[]; vzh: VzhStatus; rows: number }> {
  const factions = getFactions();
  const results = factions.map((f) => newFactionResult(f.code, shortFactionName(f.code, f.name)));
  // Название фракции в логе — полное («The Ballas Gang»): сверяем и с названием из настроек, и с известным по коду.
  const byName = new Map<string, FactionResult>();
  factions.forEach((f, i) => {
    byName.set(norm(f.name), results[i]);
    const known = KNOWN_FACTIONS.find((k) => k.code === f.code);
    if (known) byName.set(norm(known.name), results[i]);
  });
  const matcher = new WordMatcher(getWords());
  let vzh: VzhStatus = "no";
  let rows = 0;
  for await (const row of readDayRows(dateKey)) {
    rows++;
    const parsed = parseRow(row);
    if (parsed.hummer) vzh = "yes";
    const result = byName.get(norm(row.faction));
    if (!result) continue;
    result.rowsRead++;
    applyRow(result, row, parsed, matcher);
  }
  return { results, vzh, rows };
}
