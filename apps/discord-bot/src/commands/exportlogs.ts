// /exportlogs — разовая команда: скачивает с сайта сырой ОБЩИЙ лог всех фракций за 90 дней и присылает файлами в личку.
// Весь код команды в этом файле; чтобы убрать функцию, удалите файл и две строки в commands/registry.ts.
//
// Лог огромный, поэтому строки не копятся в памяти: каждая страница сразу превращается в текст, а набранный кусок
// сжимается и откладывается (в памяти остаются только сжатые куски).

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
import { withSiteLock } from "../warehouse/siteLock.js";
import { getSettings } from "../warehouse/store.js";

const DAYS = 90;
const MAX_PAGES = 4000;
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

interface Downloaded {
  parts: Buffer[];
  rows: number;
  pages: number;
  complete: boolean;
}

/** Листает общий лог от новых к старым до начала окна и складывает строки окна в сжатые куски. */
async function download(page: import("playwright").Page, baseUrl: string, serverId: string, startMs: number, endMs: number): Promise<Downloaded> {
  if ((await page.locator("#faction_logs_server_id").count()) === 0) await page.goto(`${baseUrl}/logs?act=faction`, { waitUntil: "domcontentloaded" });
  const dateFrom = siteDateBefore(startMs);
  const search = () => searchFactionLogs(page, { serverId, faction: "", dateFrom });
  let current: SearchResult = await search();
  if (await raiseRowCount(page, current)) current = await search();
  const pageSize = current.rows.length;

  const parts: Buffer[] = [];
  let chunk: string[] = [];
  const seen = new Set<number>();
  let rows = 0;
  let pages = 0;
  let complete = false;

  for (let n = 1; n <= MAX_PAGES; n++) {
    pages = n;
    if (n > 1) current = await openResultPage(page, baseUrl, n);
    if (current.rows.length === 0) {
      complete = true;
      break;
    }
    let oldest = Infinity;
    for (const row of current.rows) {
      const t = parseSiteTime(row.time);
      if (!Number.isFinite(t)) continue;
      if (t < oldest) oldest = t;
      if (t >= startMs && t < endMs && !seen.has(row.id)) {
        seen.add(row.id);
        chunk.push(line(row));
        rows++;
      }
    }
    if (chunk.length >= CHUNK_LINES) {
      parts.push(...pack(chunk));
      chunk = [];
    }
    if (oldest < startMs || current.rows.length < pageSize) {
      complete = true;
      break;
    }
  }
  if (chunk.length) parts.push(...pack(chunk));
  return { parts, rows, pages, complete };
}

async function run(client: Client): Promise<void> {
  const target = ownerId() ?? CREATOR_ID;
  const user = await client.users.fetch(target);
  try {
    const now = Date.now();
    const startMs = mskToUtcMs(addDaysToKey(mskDateKey(now), -DAYS), "00:00");
    const cfg = loadSiteConfig();
    const io = new ClientIO(client, target);
    const result = await withSiteLock("логи", async () => {
      const session = await SiteSession.open(cfg, io);
      try {
        const page = await session.ensureLogsPage();
        return await download(page, cfg.baseUrl, getSettings().siteServerId, startMs, now);
      } finally {
        await session.close();
      }
    });
    if (!result.rows) {
      await user.send("Общий лог за 90 дней: сайт не отдал ни одной строки.");
      return;
    }
    await user.send(
      `Общий лог всех фракций за ${DAYS} дней (с ${mskDateKey(startMs)}): строк ${result.rows}, страниц ${result.pages}, файлов ${result.parts.length}.` +
        (result.complete ? "" : `\n⚠️ Достигнут лимит страниц (${MAX_PAGES}): самые старые строки могут отсутствовать.`)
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
