// ===================== ОБЩИЙ ЛОГ: ФАЙЛЫ ПО СУТКАМ И ДОКАЧКА =====================
//
// Режим «live»: раз в час бот докачивает ОБЩИЙ лог всех фракций (без фильтров) и дописывает его в файл суток
// (LC_RAW_DIR, по умолчанию ./data/logcheck-raw/ГГГГ-ММ-ДД.jsonl, одна строка лога = одна строка файла).
//
// Как не получить дубли и пропуски. Сайт нумерует строки результата поиска с единицы от начала даты «от»:
// ищем с датой «от» = сам день, поэтому номер строки постоянен (1 — первая строка суток, дальше подряд).
//   • в файле суток лежат строки с номерами 1…N без дыр; N — «водяной знак»;
//   • докачка листает результат от новых к старым и берёт только строки с номером > N;
//   • новые номера должны идти подряд (N+1…M): если есть дыра, докачка считается неудачной и ничего не пишет;
//   • файл, в котором дыры или оборванная последняя строка, чинится: хвост обрезается, а при дырах внутри
//     сутки качаются заново.
// Строки следующих суток (поиск с «от» = день отдаёт всё до текущего момента) в файл не попадают.
// Файлы старше RAW_KEEP_DAYS суток удаляются. Целиком в памяти файл не держится: читается построчно.

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, truncateSync, writeSync } from "node:fs";
import { createReadStream } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright";
import { addDaysToKey, formatDateKey, mskDateKey, mskToUtcMs } from "../activity/time.js";
import { parseSiteTime } from "../warehouse/actions.js";
import { openResultPage, raiseRowCount, searchFactionLogs, type LogRow, type SearchResult } from "../warehouse/logsPage.js";

export const RAW_KEEP_DAYS = 180;
const DEFAULT_MAX_PAGES = 150;

function rawDir(): string {
  return process.env.LC_RAW_DIR?.trim() || path.resolve(process.cwd(), "data", "logcheck-raw");
}

export const dayFile = (dateKey: string): string => path.join(rawDir(), `${dateKey}.jsonl`);

/** Строка файла: [номер, «Ник [ID]», ник, ID, фракция, текст, время]. */
type Stored = [number, string, string, string, string, string, string];

const toStored = (r: LogRow): Stored => [r.id, r.character, r.characterName, r.characterId, r.faction, r.text, r.time];
const fromStored = (a: Stored): LogRow => ({ id: a[0], character: a[1], characterName: a[2], characterId: a[3], faction: a[4], text: a[5], time: a[6] });

function parseLine(line: string): Stored | null {
  try {
    const a = JSON.parse(line) as unknown;
    if (Array.isArray(a) && a.length === 7 && typeof a[0] === "number") return a as Stored;
  } catch {
    /* оборванная строка */
  }
  return null;
}

export class SyncGapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncGapError";
  }
}

export interface DayFileState {
  /** Номер последней строки в файле (0 — файла нет или он пуст). */
  lastId: number;
  rows: number;
}

/**
 * Проверяет файл суток: номера 1…N подряд. Оборванную последнюю строку (сбой посреди записи) обрезает.
 * Если внутри дыры или повторы — файл удаляется (сутки будут скачаны заново).
 */
export function inspectDayFile(dateKey: string): DayFileState {
  const file = dayFile(dateKey);
  if (!existsSync(file)) return { lastId: 0, rows: 0 };
  const text = readFileSync(file, "utf8");
  if (!text) return { lastId: 0, rows: 0 };
  const lines = text.split("\n");
  const complete = text.endsWith("\n");
  const tail = complete ? "" : (lines.pop() ?? "");
  if (complete) lines.pop(); // пустой хвост после последнего \n
  let expected = 1;
  let good = true;
  for (const line of lines) {
    const row = parseLine(line);
    if (!row || row[0] !== expected) {
      good = false;
      break;
    }
    expected++;
  }
  if (!good) {
    console.error(`[logcheck] Файл логов ${dateKey} повреждён (дыра или повтор в нумерации) — удаляю, сутки будут скачаны заново.`);
    rmSync(file, { force: true });
    return { lastId: 0, rows: 0 };
  }
  if (tail) {
    // Убираем оборванную строку: файл до неё целый.
    const keep = Buffer.byteLength(lines.length ? lines.join("\n") + "\n" : "", "utf8");
    truncateSync(file, keep);
  }
  return { lastId: expected - 1, rows: expected - 1 };
}

/** Читает строки суток по одной, в порядке номеров. */
export async function* readDayRows(dateKey: string): AsyncGenerator<LogRow> {
  const file = dayFile(dateKey);
  if (!existsSync(file)) return;
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const row = parseLine(line);
    if (row) yield fromStored(row);
  }
}

function appendRows(dateKey: string, rows: LogRow[]): void {
  if (!rows.length) return;
  mkdirSync(rawDir(), { recursive: true });
  const body = rows.map((r) => JSON.stringify(toStored(r))).join("\n") + "\n";
  const fd = openSync(dayFile(dateKey), "a");
  try {
    writeSync(fd, body);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export interface SyncParams {
  baseUrl: string;
  serverId: string;
  dateKey: string;
  maxPages?: number;
  /** Источник страниц (для тестов); по умолчанию — настоящий сайт через страницу браузера. */
  source?: PageSource;
}

export interface PageSource {
  /** Подготовить страницу поиска (форма логов открыта). */
  prepare(): Promise<void>;
  /** Выполнить поиск с датой «от» = день, вернуть первую страницу. */
  search(): Promise<SearchResult>;
  /** Поднять число строк на странице до максимума; true — значение поменялось. */
  raise(first: SearchResult): Promise<boolean>;
  /** Открыть страницу результата N. */
  open(n: number): Promise<SearchResult>;
}

function siteSource(page: Page, p: SyncParams): PageSource {
  return {
    async prepare() {
      if ((await page.locator("#faction_logs_server_id").count()) === 0) {
        await page.goto(`${p.baseUrl}/logs?act=faction`, { waitUntil: "domcontentloaded" });
      }
    },
    search: () => searchFactionLogs(page, { serverId: p.serverId, faction: "", dateFrom: formatDateKey(p.dateKey) }),
    raise: (first) => raiseRowCount(page, first),
    open: (n) => openResultPage(page, p.baseUrl, n),
  };
}

export interface SyncResult {
  added: number;
  lastId: number;
  pages: number;
  /** Сколько строк сайт показал всего с этой даты (для диагностики). */
  total: number;
}

/**
 * Докачивает файл суток dateKey до текущего момента (или до конца суток, если они прошли).
 * Ничего не пишет, если докачка не удалась (SyncGapError или ошибка страницы): файл остаётся целым.
 */
export async function syncDay(page: Page, p: SyncParams): Promise<SyncResult> {
  const state = inspectDayFile(p.dateKey);
  const startMs = mskToUtcMs(p.dateKey, "00:00");
  const endMs = mskToUtcMs(addDaysToKey(p.dateKey, 1), "00:00");
  const maxPages = p.maxPages ?? DEFAULT_MAX_PAGES;

  const src = p.source ?? siteSource(page, p);
  await src.prepare();
  let first: SearchResult = await src.search();
  if (await src.raise(first)) first = await src.search();

  if (first.rows.length === 0) {
    if (state.lastId > 0) throw new SyncGapError(`сайт не вернул ни одной строки с ${formatDateKey(p.dateKey)}, хотя в файле уже ${state.lastId}`);
    return { added: 0, lastId: 0, pages: 1, total: first.total }; // за сутки пока ничего нет
  }

  const collected = new Map<number, LogRow>();
  const pageSize = first.rows.length;
  let current = first;
  let pages = 0;
  for (let n = 1; n <= maxPages; n++) {
    pages = n;
    if (n > 1) current = await src.open(n);
    if (current.rows.length === 0) break;
    let minId = Infinity;
    for (const row of current.rows) {
      if (!Number.isFinite(row.id)) throw new SyncGapError(`у строки нет номера: «${row.character} ${row.text}»`);
      if (row.id < minId) minId = row.id;
      if (row.id > state.lastId) collected.set(row.id, row);
    }
    if (minId <= state.lastId + 1) break; // дошли до уже скачанного (или до первой строки суток)
    if (current.rows.length < pageSize) break; // последняя страница короче первой
    if (n === maxPages) throw new SyncGapError(`не дошёл до уже скачанного за ${maxPages} страниц`);
  }

  const ids = [...collected.keys()].sort((a, b) => a - b);
  if (!ids.length) return { added: 0, lastId: state.lastId, pages, total: first.total };
  if (ids[0] !== state.lastId + 1) throw new SyncGapError(`после строки ${state.lastId} сайт отдал сразу ${ids[0]}: пропуск`);
  for (let i = 1; i < ids.length; i++) {
    if (ids[i] !== ids[i - 1] + 1) throw new SyncGapError(`в докачке пропуск между строками ${ids[i - 1]} и ${ids[i]}`);
  }

  // Берём только строки этих суток: «от» отдаёт и последующие дни. Номера идут подряд, поэтому режем по первой «чужой».
  const mine: LogRow[] = [];
  for (const id of ids) {
    const row = collected.get(id)!;
    const t = parseSiteTime(row.time);
    if (Number.isFinite(t) && (t >= endMs || t < startMs)) break;
    mine.push(row);
  }
  appendRows(p.dateKey, mine);
  return { added: mine.length, lastId: state.lastId + mine.length, pages, total: first.total };
}

/** Удаляет файлы старше RAW_KEEP_DAYS суток. Возвращает, сколько удалено. */
export function cleanupRaw(nowMs: number = Date.now()): number {
  const dir = rawDir();
  if (!existsSync(dir)) return 0;
  const oldest = addDaysToKey(mskDateKey(nowMs), -RAW_KEEP_DAYS);
  let removed = 0;
  for (const name of readdirSync(dir)) {
    const m = name.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (m && m[1] < oldest) {
      rmSync(path.join(dir, name), { force: true });
      removed++;
    }
  }
  return removed;
}

/** Даты всех файлов суток, что лежат на диске (по возрастанию). */
export function listDayKeys(): string[] {
  const dir = rawDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => name.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/)?.[1])
    .filter((k): k is string => !!k)
    .sort();
}

/** Удаляет файл суток (докачка начнётся с нуля). */
export function resetDayFile(dateKey: string): void {
  rmSync(dayFile(dateKey), { force: true });
}

/** Есть ли данные за сутки. */
export const hasDayFile = (dateKey: string): boolean => existsSync(dayFile(dateKey));
