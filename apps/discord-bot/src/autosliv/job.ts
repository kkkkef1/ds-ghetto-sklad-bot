// ===================== СКАЧИВАНИЕ ЛОГОВ ДЛЯ /autosliv =====================
//
// Логи фракции и логи размещений (семья, дом, квартира, тачка) читаются с сайта постранично
// и сразу пишутся на диск: в памяти одновременно только одна страница. Хранятся только строки,
// которые анализ слива вообще может использовать (оружие с серийником, патроны, аптечки).
//
// Пауза и продолжение. Скачивание держит очередь на сайт (siteLock), но между страницами смотрит,
// не ждёт ли кто-то ещё (плановая проверка склада, твинки, проверка логов). Если ждёт — сохраняет
// место, отпускает сайт, встаёт в очередь заново и после чужой работы продолжает с того же места.
// Дублей нет: строки идут от новых к старым с возрастающими id, поэтому при продолжении
// пропускаются все строки с id не меньше уже прочитанного минимума.
//
// После вывода результата вызывающий удаляет папку задания (removeJobData).

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { isRelevantPlacementText } from "@workspace/log-analyzer";
import { addDaysToKey, formatDateKey, mskDateKey } from "../activity/time.js";
import { parseSiteTime } from "../warehouse/actions.js";
import { loadSiteConfig } from "../warehouse/config.js";
import type { OperatorIO } from "../warehouse/io.js";
import { CaptchaRequiredError, LogsPageError } from "../warehouse/logsPage.js";
import { describePeriod, siteDateBefore } from "../warehouse/periods.js";
import { LoginError, SiteSession } from "../warehouse/siteSession.js";
import { estimateWaitMs, othersWaiting, siteLockInfo, withSiteLock } from "../warehouse/siteLock.js";
import type { SiteFaction } from "./factions.js";
import { openActPage, searchAct, type ActPage, type ActSearchParams, type LogAct } from "./siteLogs.js";

/** Название в очереди на сайт. Задачи с таким названием друг другу не уступают. */
export const LOCK_LABEL = "autosliv";

/** Порядок скачивания. Логи фракции первыми: без них анализировать нечего. */
const ACTS: LogAct[] = ["faction", "family", "house_inv", "flat_inv", "vehicle_inv"];

const ACT_LABELS: Record<LogAct, string> = {
  faction: "Логи фракции",
  family: "Семья",
  house_inv: "Дома",
  flat_inv: "Квартиры",
  vehicle_inv: "Тачки",
};

/** Шапки в том же виде, как их отдаёт кнопка «Скопировать логи с шапкой» на сайте: именно их ждёт анализ слива. */
const HEADERS: Record<LogAct, string> = {
  faction: "Ид\tПерсонаж\tФракция\tТекст\tВремя",
  family: "Ид\tПерсонаж\tСемья\tТекст\tВремя",
  house_inv: "Ид\tПерсонаж\tТип\tДом\tПредмет\tКол-во\tВремя",
  flat_inv: "Ид\tПерсонаж\tТип\tКвартира\tПредмет\tКол-во\tВремя",
  vehicle_inv: "Ид\tПерсонаж\tПользователь\tТип\tТачка\tТип\tКол-во\tВремя",
};

/** Защита от запросов, которые не уложатся в разумное время и место: 250 страниц по 3000 строк на один тип логов. */
const MAX_PAGES_PER_ACT = 250;
/** Сколько страниц назад/вперёд разрешено пройти, отыскивая место остановки после паузы. */
const MAX_SEEK_STEPS = 60;
/** Общий размер скачанного, который ещё можно отдать анализу (символов). */
const MAX_TOTAL_CHARS = 120_000_000;

export class JobAbortedError extends Error {
  constructor() {
    super("Скачивание остановлено.");
    this.name = "JobAbortedError";
  }
}

/** Слишком большой объём логов за период: подсказываем сузить период. */
export class JobTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobTooLargeError";
  }
}

export interface JobReporter {
  /** Обновляемое сообщение о прогрессе (редактируется на месте). */
  status(text: string): Promise<void>;
  /** Отдельное сообщение в канал (пауза, продолжение, очередь). */
  notice(text: string): Promise<void>;
}

export interface JobParams {
  jobId: string;
  faction: SiteFaction;
  startMs: number;
  endMs: number;
  serverId: string;
  signal: AbortSignal;
  io: OperatorIO;
  reporter: JobReporter;
}

export interface ActState {
  act: LogAct;
  status: "pending" | "running" | "done";
  /** Последняя прочитанная страница (0 — ещё не начинали). */
  page: number;
  /** Наименьший id из уже прочитанных строк: всё, что не меньше, уже учтено. */
  minId: number | null;
  /** «Найдено N строк» по всему поиску. */
  total: number;
  /** Строк на странице (по первой странице). */
  pageSize: number;
  pagesRead: number;
  rowsRead: number;
  rowsKept: number;
}

export interface ActStats {
  act: LogAct;
  label: string;
  pages: number;
  rowsRead: number;
  rowsKept: number;
}

export interface DownloadedLogs {
  dir: string;
  stats: ActStats[];
}

export interface JobContext extends JobParams {
  dir: string;
  acts: Record<LogAct, ActState>;
  dateFrom: string;
  dateTo: string;
  /** Что делает задание сейчас — для сообщения о прогрессе. */
  phase: "queued" | "running" | "paused" | "finishing";
  /** Кто заставил нас приостановиться (название задачи в очереди). */
  pausedFor: string | null;
  /** Время последних страниц, мс, для оценки оставшегося. */
  pageTimes: number[];
  /** Сколько раз приостанавливались. */
  pauses: number;
}

// ===================== ФАЙЛЫ ЗАДАНИЯ =====================

export function dataRoot(): string {
  const base = process.env.WH_DATA_DIR?.trim() || path.resolve(process.cwd(), "data");
  return path.join(base, "autosliv");
}

function jobDir(jobId: string): string {
  return path.join(dataRoot(), jobId);
}

function actFile(dir: string, act: LogAct): string {
  return path.join(dir, `${act}.tsv`);
}

/** Удаляет всё скачанное по заданию. */
export function removeJobData(jobId: string): void {
  try {
    rmSync(jobDir(jobId), { recursive: true, force: true });
  } catch (err) {
    console.error(`[autosliv] Не удалось удалить данные задания ${jobId}:`, err);
  }
}

/** При старте бота: недокачанное от прерванных заданий никому не нужно. */
export function removeAllJobData(): void {
  try {
    rmSync(dataRoot(), { recursive: true, force: true });
  } catch (err) {
    console.error("[autosliv] Не удалось очистить папку недокачанных данных:", err);
  }
}

function clean(cell: string): string {
  return cell.replace(/[\t\r\n]+/g, " ").trim();
}

/** Строка таблицы сайта → строка для анализа; null — строка анализу не нужна. */
export function toLine(act: LogAct, cells: string[]): string | null {
  const c = cells.map(clean);
  switch (act) {
    case "faction": {
      if (c.length < 5) return null;
      // Анализ берёт только «Берет …» и «Создает …»; остальное (кладет, приглашает, повышает) он всё равно отбросит.
      if (!/Бер[её]т|Созда[её]т/i.test(c[3])) return null;
      return c.slice(0, 5).join("\t");
    }
    case "family": {
      if (c.length < 5) return null;
      return isRelevantPlacementText(c[3]) ? c.slice(0, 5).join("\t") : null;
    }
    case "house_inv":
    case "flat_inv": {
      if (c.length < 7) return null;
      return isRelevantPlacementText(c[4]) ? c.slice(0, 7).join("\t") : null;
    }
    case "vehicle_inv": {
      if (c.length < 8) return null;
      return isRelevantPlacementText(c[5]) ? c.slice(0, 8).join("\t") : null;
    }
  }
}

interface PageOutcome {
  /** Больше страниц не нужно. */
  finished: boolean;
}

/** Разбирает страницу: новые строки (id меньше уже прочитанного минимума) в окне периода пишет на диск. */
function processPage(ctx: JobContext, st: ActState, rows: string[][]): PageOutcome {
  const lines: string[] = [];
  let oldestMs = Infinity;
  let pageMin = Infinity;
  for (const cells of rows) {
    const id = Number(cells[0]);
    if (!Number.isFinite(id)) continue;
    if (id < pageMin) pageMin = id;
    const t = parseSiteTime(cells[cells.length - 1] ?? "");
    if (Number.isFinite(t) && t < oldestMs) oldestMs = t;
    if (st.minId !== null && id >= st.minId) continue; // эту строку мы уже видели
    st.rowsRead++;
    if (!Number.isFinite(t) || t < ctx.startMs || t >= ctx.endMs) continue;
    const line = toLine(st.act, cells);
    if (line) lines.push(line);
  }
  if (lines.length) {
    appendFileSync(actFile(ctx.dir, st.act), lines.join("\n") + "\n", "utf-8");
    st.rowsKept += lines.length;
  }
  if (Number.isFinite(pageMin)) st.minId = st.minId === null ? pageMin : Math.min(st.minId, pageMin);

  if (rows.length === 0) return { finished: true }; // логи за выбранные дни закончились
  if (oldestMs < ctx.startMs) return { finished: true }; // дошли до начала периода
  if (st.pageSize > 0 && rows.length < st.pageSize) return { finished: true }; // последняя, неполная страница
  return { finished: false };
}

function ensureNotAborted(ctx: JobContext): void {
  if (ctx.signal.aborted) throw new JobAbortedError();
}

/** Промис, который падает с JobAbortedError, как только сигнал сработает (нужен, чтобы не ждать очереди при остановке). */
function abortSignalPromise(signal: AbortSignal): Promise<never> {
  const p = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(new JobAbortedError());
    else signal.addEventListener("abort", () => reject(new JobAbortedError()), { once: true });
  });
  p.catch(() => {}); // чтобы незавершённая гонка не давала «unhandled rejection»
  return p;
}

// ===================== ОДИН ТИП ЛОГОВ =====================

/** Чтение страниц сайта; в тестах подменяется имитацией. */
export interface ActReader {
  search(act: LogAct, params: ActSearchParams): Promise<ActPage>;
  open(act: LogAct, n: number): Promise<ActPage>;
}

function siteReader(page: Page, baseUrl: string): ActReader {
  return {
    search: (act, params) => searchAct(page, baseUrl, act, params),
    open: (act, n) => openActPage(page, baseUrl, act, n),
  };
}

/**
 * Скачивает (или докачивает) один тип логов. 'yield' — остановились, чтобы пропустить чужую работу;
 * состояние сохранено в st, при следующем заходе работа продолжится с этого места.
 */
export async function downloadAct(ctx: JobContext, reader: ActReader, st: ActState): Promise<"done" | "yield"> {
  st.status = "running";
  const resuming = st.page > 0 && st.minId !== null;

  // В новой сессии браузера поиск надо выполнить заново: сайт хранит последний поиск в сессии.
  let cur: ActPage = await reader.search(st.act, {
    serverId: ctx.serverId,
    faction: st.act === "faction" ? ctx.faction.code : undefined,
    dateFrom: ctx.dateFrom,
    dateTo: ctx.dateTo,
  });
  let p = 1;

  if (!resuming) {
    st.total = cur.total;
    st.pageSize = cur.rows.length;
    const estimated = st.pageSize > 0 ? Math.ceil(st.total / st.pageSize) : 0;
    if (estimated > MAX_PAGES_PER_ACT) {
      throw new JobTooLargeError(
        `«${ACT_LABELS[st.act]}»: за выбранные дни на сайте ${st.total.toLocaleString("ru-RU")} строк (≈${estimated} страниц) — это слишком много для одного запроса. Выберите период покороче.`
      );
    }
  } else {
    // Продолжение после паузы: ищем страницу, на которой остановились. Если за время паузы в начало лога добавились
    // новые строки, нужная страница сдвинулась вперёд, и наоборот.
    p = Math.max(1, st.page);
    if (p > 1) cur = await reader.open(st.act, p);
    for (let step = 0; step < MAX_SEEK_STEPS; step++) {
      ensureNotAborted(ctx);
      const ids = cur.rows.map((r) => Number(r[0])).filter(Number.isFinite);
      if (!ids.length) break;
      const lo = Math.min(...ids);
      const hi = Math.max(...ids);
      if (lo > st.minId!) {
        p++; // вся страница — то, что мы уже читали: идём дальше
        cur = await reader.open(st.act, p);
      } else if (hi < st.minId! && p > 1) {
        p--; // вся страница новее нашего места — перескочили, возвращаемся
        cur = await reader.open(st.act, p);
      } else break;
    }
  }

  for (;;) {
    const startedAt = Date.now();
    const outcome = processPage(ctx, st, cur.rows);
    st.page = p;
    st.pagesRead++;
    ctx.pageTimes.push(Date.now() - startedAt);
    if (ctx.pageTimes.length > 10) ctx.pageTimes.shift();
    if (outcome.finished) {
      st.status = "done";
      return "done";
    }
    ensureNotAborted(ctx);
    if (othersWaiting(LOCK_LABEL).length) return "yield";
    const t0 = Date.now();
    p++;
    cur = await reader.open(st.act, p);
    // Время страницы считаем вместе с её загрузкой.
    ctx.pageTimes[ctx.pageTimes.length - 1] += Date.now() - t0;
  }
}

// ===================== ОДИН ЗАХОД НА САЙТ =====================

async function runLocked(ctx: JobContext): Promise<"done" | "yield"> {
  const cfg = loadSiteConfig();
  let session: SiteSession | null = null;
  try {
    session = await SiteSession.open(cfg, ctx.io);
    const page = await session.ensureLogsPage();
    const reader = siteReader(page, cfg.baseUrl);
    for (const act of ACTS) {
      const st = ctx.acts[act];
      if (st.status === "done") continue;
      const result = await downloadAct(ctx, reader, st);
      if (result === "yield") {
        const who = othersWaiting(LOCK_LABEL)[0] ?? "другая проверка";
        ctx.phase = "paused";
        ctx.pausedFor = who;
        ctx.pauses++;
        await ctx.reporter.notice(
          `⏸ Сайт понадобился другой задаче («${who}»). Скачивание приостановлено — продолжу сразу после неё с того же места, уже скачанное не потеряется.`
        );
        return "yield";
      }
    }
    return "done";
  } finally {
    await session?.close();
  }
}

// ===================== ПРОГРЕСС =====================

function formatDuration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} мин`;
  const h = Math.floor(min / 60);
  return `${h} ч ${min % 60} мин`;
}

function renderStatus(ctx: JobContext): string {
  const header = `📥 **Скачиваю логи** · ${ctx.faction.name} · ${describePeriod({ startMs: ctx.startMs, endMs: ctx.endMs })}`;
  const lines: string[] = [header];
  for (const act of ACTS) {
    const st = ctx.acts[act];
    const label = ACT_LABELS[act];
    if (st.status === "done") {
      lines.push(`✅ ${label} — страниц ${st.pagesRead}, строк ${st.rowsRead.toLocaleString("ru-RU")}, нужных ${st.rowsKept.toLocaleString("ru-RU")}`);
    } else if (st.status === "running" || st.page > 0) {
      const est = st.pageSize > 0 ? Math.max(st.pagesRead, Math.ceil(st.total / st.pageSize)) : 0;
      const avg = ctx.pageTimes.length ? ctx.pageTimes.reduce((a, b) => a + b, 0) / ctx.pageTimes.length : 0;
      const left = est > st.pagesRead && avg ? ` · осталось не больше ≈${formatDuration((est - st.pagesRead) * avg)}` : "";
      const pct = est ? ` (${Math.min(99, Math.round((st.pagesRead / est) * 100))}%)` : "";
      lines.push(`🔄 ${label} — страница ${st.pagesRead}${est ? ` из ≤${est}` : ""}${pct}${left}`);
    } else {
      lines.push(`⬜ ${label}`);
    }
  }
  if (ctx.phase === "paused") lines.push(`⏸ Пауза: сейчас работает «${ctx.pausedFor ?? "другая задача"}». Продолжу сам.`);
  else if (ctx.phase === "queued") lines.push("⏳ Жду очереди на доступ к сайту.");
  return lines.join("\n");
}

// ===================== ГЛАВНАЯ ФУНКЦИЯ =====================

function newActState(act: LogAct): ActState {
  return { act, status: "pending", page: 0, minId: null, total: 0, pageSize: 0, pagesRead: 0, rowsRead: 0, rowsKept: 0 };
}

export function buildContext(params: JobParams, dir: string): JobContext {
  return {
    ...params,
    dir,
    acts: Object.fromEntries(ACTS.map((a) => [a, newActState(a)])) as Record<LogAct, ActState>,
    dateFrom: siteDateBefore(params.startMs),
    // Сайт может считать «до» включительно или нет; берём следующий день, лишнее отсекается по времени строки.
    dateTo: formatDateKey(addDaysToKey(mskDateKey(params.endMs), 1)),
    phase: "queued",
    pausedFor: null,
    pageTimes: [],
    pauses: 0,
  };
}

/**
 * Скачивает все логи за период на диск. Бросает JobAbortedError (остановили), JobTooLargeError (слишком много логов),
 * а также ошибки сайта (капча, вход, страница не открылась). Файлы при любой ошибке удаляются.
 */
export async function downloadLogs(params: JobParams): Promise<DownloadedLogs> {
  const dir = jobDir(params.jobId);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const ctx = buildContext(params, dir);

  const info = siteLockInfo();
  const mustWait = Boolean(info.holder) || info.waiting.length > 0;
  if (mustWait) {
    const who = info.holder ?? info.waiting[0];
    await params.reporter.notice(
      `⏳ Логи сейчас заняты другой работой («${who}»${info.waiting.length ? `, в очереди ещё ${info.waiting.length}` : ""}). Ваш запрос в очереди — ждать примерно ${formatDuration(estimateWaitMs())}. Начну сам, как только сайт освободится.`
    );
  }

  let announcedStart = !mustWait;
  const ticker = setInterval(() => {
    params.reporter.status(renderStatus(ctx)).catch(() => {});
  }, 5_000);
  params.reporter.status(renderStatus(ctx)).catch(() => {});

  try {
    for (;;) {
      ensureNotAborted(ctx);
      const locked = withSiteLock(LOCK_LABEL, async () => {
        ensureNotAborted(ctx); // если за время ожидания остановили — на сайт даже не заходим
        if (ctx.phase === "paused") {
          await params.reporter.notice("▶ Сайт свободен — продолжаю скачивание с того же места.");
        } else if (!announcedStart) {
          announcedStart = true;
          await params.reporter.notice("▶ Сайт освободился — начинаю скачивание.");
        }
        ctx.phase = "running";
        return runLocked(ctx);
      });
      // Остановка не должна ждать очереди: прерываем ожидание сразу (сам заход в очереди тут же завершится отказом).
      locked.catch(() => {});
      const outcome = await Promise.race([locked, abortSignalPromise(params.signal)]);
      if (outcome === "done") break;
      // 'yield': ctx.phase уже 'paused', встаём в очередь заново — чужая работа окажется впереди нас.
    }
    ctx.phase = "finishing";
    await params.reporter.status(renderStatus(ctx)).catch(() => {});
  } catch (err) {
    removeJobData(params.jobId);
    throw err;
  } finally {
    clearInterval(ticker);
  }

  return {
    dir,
    stats: ACTS.map((a) => ({
      act: a,
      label: ACT_LABELS[a],
      pages: ctx.acts[a].pagesRead,
      rowsRead: ctx.acts[a].rowsRead,
      rowsKept: ctx.acts[a].rowsKept,
    })),
  };
}

// ===================== СБОРКА ДЛЯ АНАЛИЗА =====================

export interface CombinedLogs {
  factionLog: string;
  placementLogs: string[];
  totalChars: number;
}

/** Читает скачанное с диска и собирает те же тексты, что админ вставляет в /sliv. */
export function readCombinedLogs(dir: string): CombinedLogs {
  const sizeOf = (act: LogAct): number => {
    const f = actFile(dir, act);
    return existsSync(f) ? statSync(f).size : 0;
  };
  const totalBytes = ACTS.reduce((sum, a) => sum + sizeOf(a), 0);
  if (totalBytes > MAX_TOTAL_CHARS) {
    throw new JobTooLargeError(
      `Нужных строк в логах набралось слишком много (≈${Math.round(totalBytes / 1_000_000)} МБ) — анализ такого объёма перегрузит сервер. Выберите период покороче.`
    );
  }
  const read = (act: LogAct): string => (sizeOf(act) ? `${HEADERS[act]}\n${readFileSync(actFile(dir, act), "utf-8")}` : "");
  const factionLog = read("faction");
  const placementLogs = (["family", "house_inv", "flat_inv", "vehicle_inv"] as LogAct[]).map(read).filter(Boolean);
  return { factionLog, placementLogs, totalChars: totalBytes };
}

/** Человекочитаемая причина сбоя для канала. */
export function describeJobError(err: unknown): string {
  if (err instanceof JobTooLargeError) return err.message;
  if (err instanceof CaptchaRequiredError) return "сайт показал «Проверку на робота» (капчу) — её нужно пройти вручную.";
  if (err instanceof LoginError) return `не удалось войти на сайт: ${err.message}`;
  if (err instanceof LogsPageError) return err.message;
  return err instanceof Error ? err.message : String(err);
}
