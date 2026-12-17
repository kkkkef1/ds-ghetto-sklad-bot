// /exportlogs — разовая команда: скачивает с сайта сырой ОБЩИЙ лог всех фракций за 90 дней и присылает файлами в личку.
// Весь код команды в этом файле; чтобы убрать функцию, удалите файл и две строки в commands/registry.ts.
//
// Лог огромный, поэтому строки не копятся в памяти: каждая страница сразу превращается в текст, а набранный кусок
// сжимается и откладывается (в памяти остаются только сжатые куски).
// Если сайт понадобился другой задаче (почасовая сводка, склад, твинки…), выгрузка встаёт на паузу, уступает очередь и
// сама продолжает с того же места.

import { gzipSync } from "node:zlib";
import { SlashCommandBuilder, type ChatInputCommandInteraction, type Client } from "discord.js";
import { addDaysToKey, mskDateKey, mskToUtcMs } from "../activity/time.js";
import { CREATOR_ID } from "../captTracker/config.js";
import { parseSiteTime } from "../warehouse/actions.js";
import { loadSiteConfig } from "../warehouse/config.js";
import { ClientIO } from "../warehouse/discordIO.js";
import { openResultPage, raiseRowCount, searchFactionLogs, type LogRow, type SearchResult } from "../warehouse/logsPage.js";
import { siteDateBefore } from "../warehouse/periods.js";
import { ownerId } from "../warehouse/scheduler.js";
import { SiteSession } from "../warehouse/siteSession.js";
import { othersWaiting, withSiteLock } from "../warehouse/siteLock.js";
import { getSettings } from "../warehouse/store.js";

const DAYS = 90;
/** Верхняя защита от бесконечного листания (реальный предел считается по числу строк на сайте). */
const MAX_PAGES_CAP = 20_000;
const PROGRESS_EVERY_MS = 20_000;
/** Лимит Discord на вложение у бота с запасом. */
const MAX_FILE_BYTES = 9 * 1024 * 1024;
/** Сколько строк копим перед сжатием. */
const CHUNK_LINES = 150_000;

export const data = new SlashCommandBuilder()
  .setName("exportlogs")
  .setDescription("Скачать сырой общий лог всех фракций за 90 дней и прислать файлами в личку (только создатель)")
  .setDMPermission(false);

/** Строка как на сайте: номер, персонаж, фракция, действие, время (через табуляцию). */
const line = (r: LogRow): string => [r.id, r.character, r.faction, r.text, r.time].map((v) => String(v).replace(/[\t\r\n]+/g, " ")).join("\t");

/** Сжимает строки в файлы .gz не больше лимита Discord: если не помещается, делит пополам. */
function pack(lines: string[]): Buffer[] {
  const gz = gzipSync(lines.join("\n") + "\n");
  if (gz.length <= MAX_FILE_BYTES || lines.length < 2) return [gz];
  const mid = Math.ceil(lines.length / 2);
  return [...pack(lines.slice(0, mid)), ...pack(lines.slice(mid))];
}

export interface Progress {
  pages: number;
  totalPages: number;
  rows: number;
  /** Самая старая из прочитанных строк. */
  oldestMs: number | null;
  startedAt: number;
}

/** Всё, что набрано к этому моменту. Живёт между заходами на сайт, поэтому пауза ничего не теряет. */
export interface State {
  parts: Buffer[];
  chunk: string[];
  seen: Set<number>;
  rows: number;
  /** Последняя прочитанная страница (0 — ещё не начинали). */
  page: number;
  /** Самый маленький номер строки из прочитанных: от него продолжаем после паузы. */
  minId: number | null;
  pageSize: number;
  totalPages: number;
  maxPages: number;
  oldestSeen: number;
  startedAt: number;
  pauses: number;
  complete: boolean;
}

export const newState = (): State => ({ parts: [], chunk: [], seen: new Set(), rows: 0, page: 0, minId: null, pageSize: 0, totalPages: 0, maxPages: 0, oldestSeen: Infinity, startedAt: Date.now(), pauses: 0, complete: false });

/** Название в очереди на сайт. Отдельное, чтобы долгая выгрузка не портила оценки ожидания у других задач. */
const LOCK_LABEL = "выгрузка логов";
const MAX_SEEK_STEPS = 40;

const fmtDuration = (ms: number): string => {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min >= 60 ? `${Math.floor(min / 60)} ч ${min % 60} мин` : `${min} мин`;
};
const fmtDay = (ms: number): string => {
  const k = mskDateKey(ms).split("-");
  return `${k[2]}.${k[1]}.${k[0]}`;
};

function progressText(p: Progress): string {
  const share = p.totalPages > 0 ? Math.min(1, p.pages / p.totalPages) : 0;
  const elapsed = Date.now() - p.startedAt;
  const eta = share >= 0.01 && p.pages >= 3 ? ` · осталось примерно ${fmtDuration((elapsed * (1 - share)) / share)}` : "";
  return [
    `⏳ Скачиваю общий лог за ${DAYS} дней`,
    `Готово: ${Math.round(share * 100)}% (страница ${p.pages} из ~${p.totalPages}), строк ${p.rows}${p.oldestMs ? `, дошли до ${fmtDay(p.oldestMs)}` : ""}`,
    `Прошло ${fmtDuration(elapsed)}${eta}`,
  ].join("\n");
}

const progressOf = (st: State): Progress => ({ pages: st.page, totalPages: st.totalPages, rows: st.rows, oldestMs: Number.isFinite(st.oldestSeen) ? st.oldestSeen : null, startedAt: st.startedAt });

/** Чтение страниц результата (вынесено, чтобы алгоритм проверялся без сайта). */
export interface Reader {
  /** Новый поиск; возвращает первую страницу. */
  search(): Promise<SearchResult>;
  open(n: number): Promise<SearchResult>;
}

function siteReader(page: import("playwright").Page, baseUrl: string, serverId: string, startMs: number): Reader {
  const dateFrom = siteDateBefore(startMs);
  // В новой сессии браузера поиск делаем заново: сайт хранит последний поиск в сессии, а её мог перебить чужой поиск.
  const run = () => searchFactionLogs(page, { serverId, faction: "", dateFrom });
  return {
    async search() {
      if ((await page.locator("#faction_logs_server_id").count()) === 0) await page.goto(`${baseUrl}/logs?act=faction`, { waitUntil: "domcontentloaded" });
      let first = await run();
      if (await raiseRowCount(page, first)) first = await run();
      return first;
    },
    open: (n) => openResultPage(page, baseUrl, n),
  };
}

/** Один заход на сайт. 'yield' — остановились, потому что сайт понадобился другой задаче; всё набранное лежит в st. */
export async function download(reader: Reader, startMs: number, endMs: number, st: State, onProgress: (p: Progress) => void, othersAreWaiting: () => boolean = () => othersWaiting(LOCK_LABEL).length > 0): Promise<"done" | "yield"> {
  let current: SearchResult = await reader.search();
  let p = 1;

  if (st.page === 0) {
    st.pageSize = current.rows.length;
    // Сколько страниц будет, известно из общего числа строк (с запасом на новые строки за время скачивания).
    st.totalPages = st.pageSize > 0 ? Math.ceil(current.total / st.pageSize) : 0;
    st.maxPages = Math.min(MAX_PAGES_CAP, st.totalPages + 100);
  } else {
    // Продолжение после паузы: новые строки в начале лога сдвинули страницы, ищем ту, где остановились.
    // Номера строк при той же дате «от» постоянны, поэтому ориентируемся по ним.
    p = Math.max(1, st.page);
    if (p > 1) current = await reader.open(p);
    for (let step = 0; step < MAX_SEEK_STEPS; step++) {
      const ids = current.rows.map((r) => r.id).filter(Number.isFinite);
      if (!ids.length) break;
      const lo = Math.min(...ids);
      const hi = Math.max(...ids);
      if (lo >= st.minId!) {
        p++; // вся страница — уже прочитанное: идём дальше
        current = await reader.open(p);
      } else if (hi < st.minId! && p > 1) {
        p--; // вся страница старше нашего места: между ними могли остаться непрочитанные строки
        current = await reader.open(p);
      } else break;
    }
  }

  for (;;) {
    if (current.rows.length === 0) {
      st.complete = true;
      break;
    }
    let oldest = Infinity;
    for (const row of current.rows) {
      const t = parseSiteTime(row.time);
      if (!Number.isFinite(t)) continue;
      if (t < oldest) oldest = t;
      if (t < st.oldestSeen) st.oldestSeen = t;
      if (st.minId === null || row.id < st.minId) st.minId = row.id;
      if (t >= startMs && t < endMs && !st.seen.has(row.id)) {
        st.seen.add(row.id);
        st.chunk.push(line(row));
        st.rows++;
      }
    }
    st.page = Math.max(st.page, p);
    onProgress(progressOf(st));
    if (st.chunk.length >= CHUNK_LINES) {
      st.parts.push(...pack(st.chunk));
      st.chunk = [];
    }
    if (oldest < startMs || current.rows.length < st.pageSize) {
      st.complete = true;
      break;
    }
    if (p >= st.maxPages) break; // лимит страниц: complete остаётся false
    if (othersAreWaiting()) return "yield";
    p++;
    current = await reader.open(p);
  }
  if (st.chunk.length) {
    st.parts.push(...pack(st.chunk));
    st.chunk = [];
  }
  return "done";
}

async function run(client: Client): Promise<void> {
  const target = ownerId() ?? CREATOR_ID;
  const user = await client.users.fetch(target);
  try {
    const now = Date.now();
    const startMs = mskToUtcMs(addDaysToKey(mskDateKey(now), -DAYS), "00:00");
    const cfg = loadSiteConfig();
    const io = new ClientIO(client, target);
    const status = await user.send(`⏳ Скачиваю общий лог за ${DAYS} дней. Жду очередь доступа к сайту и вхожу…`);
    let lastEdit = 0;
    const onProgress = (p: Progress): void => {
      if (Date.now() - lastEdit < PROGRESS_EVERY_MS) return;
      lastEdit = Date.now();
      status.edit(progressText(p)).catch(() => {});
    };
    const st = newState();
    for (;;) {
      const outcome = await withSiteLock(LOCK_LABEL, async () => {
        if (st.pauses > 0) {
          lastEdit = Date.now();
          await status.edit(`▶ Сайт свободен, продолжаю с места остановки (страница ${st.page} из ~${st.totalPages}).`).catch(() => {});
        }
        const session = await SiteSession.open(cfg, io);
        try {
          const page = await session.ensureLogsPage();
          return await download(siteReader(page, cfg.baseUrl, getSettings().siteServerId, startMs), startMs, now, st, onProgress);
        } finally {
          await session.close();
        }
      });
      if (outcome === "done") break;
      // Сайт понадобился другой задаче: уступаем и встаём в очередь заново (чужая работа окажется впереди).
      st.pauses++;
      const who = othersWaiting(LOCK_LABEL)[0] ?? "другая проверка";
      lastEdit = Date.now();
      await status.edit(`⏸ Пауза: сайт понадобился другой задаче («${who}»). Продолжу сам сразу после неё, скачанное сохранено (страница ${st.page} из ~${st.totalPages}, строк ${st.rows}).`).catch(() => {});
    }
    const result = { parts: st.parts, rows: st.rows, pages: st.page, complete: st.complete, maxPages: st.maxPages };
    await status.edit(`✅ Скачано: страниц ${result.pages}, строк ${result.rows}${st.pauses ? `, пауз ${st.pauses}` : ""}. Отправляю файлы.`).catch(() => {});
    if (!result.rows) {
      await user.send("Общий лог за 90 дней: сайт не отдал ни одной строки.");
      return;
    }
    await user.send(
      `Общий лог всех фракций за ${DAYS} дней (с ${mskDateKey(startMs)}): строк ${result.rows}, страниц ${result.pages}, файлов ${result.parts.length}.` +
        (result.complete ? "" : `\n⚠️ Достигнут лимит страниц (${result.maxPages}): самые старые строки могут отсутствовать.`)
    );
    for (let i = 0; i < result.parts.length; i++) {
      await user.send({ files: [{ attachment: result.parts[i], name: `faction-logs_${mskDateKey(now)}_part${i + 1}.tsv.gz` }] });
    }
  } catch (err) {
    console.error("[exportlogs] Ошибка:", err);
    await user.send(`Не удалось скачать общий лог: ${err instanceof Error ? err.message : String(err)}`).catch(() => {});
  }
}

let running = false;

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (interaction.user.id !== CREATOR_ID && interaction.user.id !== ownerId()) {
    await interaction.reply({ content: "Эта команда только для создателя.", ephemeral: true });
    return;
  }
  if (running) {
    await interaction.reply({ content: "Скачивание уже идёт. Дождитесь результата в личных сообщениях.", ephemeral: true });
    return;
  }
  running = true;
  await interaction.reply({ content: `Скачиваю общий лог за ${DAYS} дней. Это может занять больше часа, результат придёт в личные сообщения.`, ephemeral: true });
  void run(interaction.client).finally(() => {
    running = false;
  });
}
