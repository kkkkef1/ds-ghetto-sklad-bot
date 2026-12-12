// ===================== ОДНА ПРОВЕРКА ЛОГОВ ЗА СУТКИ =====================
//
// Заходит на сайт тем же способом, что и склад (общий аккаунт, общая очередь), по каждой
// действующей фракции выгружает все логи за сутки, разбирает их в памяти и собирает сводку.
// Логи нигде не сохраняются: массив строк существует только внутри прогона и исчезает,
// как только функция вернула результат.

import { addDaysToKey, formatDateKey, mskToUtcMs } from "../activity/time.js";
import { parseSiteTime } from "../warehouse/actions.js";
import { loadSiteConfig } from "../warehouse/config.js";
import { fetchWindowRows } from "../warehouse/fetchWindow.js";
import type { OperatorIO } from "../warehouse/io.js";
import { CaptchaRequiredError, LogsPageError } from "../warehouse/logsPage.js";
import { LoginError, SiteSession } from "../warehouse/siteSession.js";
import { withSiteLock } from "../warehouse/siteLock.js";
import { getFactions, getSettings as getWarehouseSettings } from "../warehouse/store.js";
import { parseRow } from "./parse.js";
import { buildSummary, emptySupply, emptyTrain, shortFactionName, type FactionResult, type Finding, type VzhStatus } from "./report.js";
import { getWords } from "./store.js";
import { WordMatcher } from "./words.js";

export interface DayWindow {
  /** «2026-11-20» */
  dateKey: string;
  /** Сутки по МСК: [00:00, следующие 00:00). */
  startMs: number;
  endMs: number;
}

export function windowForDate(dateKey: string): DayWindow {
  return { dateKey, startMs: mskToUtcMs(dateKey, "00:00"), endMs: mskToUtcMs(addDaysToKey(dateKey, 1), "00:00") };
}

export interface LogCheckResult {
  day: DayWindow;
  results: FactionResult[];
  /** Был ли ВЗХ за сутки (даже если наши фракции не вывезли ни одного хаммера). */
  vzh: VzhStatus;
  /** Сообщения сводки, готовые к отправке в канал. */
  messages: string[];
  /** false, если хотя бы одну фракцию не удалось прочитать. */
  ok: boolean;
  /** Служебные предупреждения: только владельцу в личку. */
  notices: string[];
}

/** Номер сборки модуля: видно в /lcheck status, какой код запущен. */
export const LC_BUILD_ID = "2026-12-12.r8";

let running = false;
export const isLogCheckRunning = (): boolean => running;

export async function runLogCheck(day: DayWindow, io: OperatorIO, opts: { onlyFactions?: string[] } = {}): Promise<LogCheckResult> {
  if (running) throw new Error("Проверка логов уже выполняется — дождитесь её окончания.");
  running = true;
  try {
    return await withSiteLock("логи", () => runLocked(day, io, opts));
  } finally {
    running = false;
  }
}

async function runLocked(day: DayWindow, io: OperatorIO, opts: { onlyFactions?: string[] }): Promise<LogCheckResult> {
  const warehouse = getWarehouseSettings();
  const results: FactionResult[] = [];
  const notices: string[] = [];
  const matcher = new WordMatcher(getWords());
  let session: SiteSession | null = null;
  let vzh: VzhStatus = "no";

  try {
    if (!warehouse.factions.length) throw new Error("Не выбрано ни одной фракции (/factions).");
    const factions = opts.onlyFactions?.length ? getFactions().filter((f) => opts.onlyFactions!.includes(f.code)) : getFactions();
    if (!factions.length) throw new Error("Выбранная фракция не входит в список проверяемых (/factions).");

    const cfg = loadSiteConfig();
    session = await SiteSession.open(cfg, io);

    for (const faction of factions) {
      const result: FactionResult = {
        code: faction.code,
        name: shortFactionName(faction.code, faction.name),
        incomplete: false,
        rowsRead: 0,
        pages: 0,
        hummers: 0,
        market: new Set(),
        gunshop: { unloads: 0, materials: 0 },
        gw: { wins: 0, graffiti: 0, money: 0 },
        robbery: { count: 0, players: new Set() },
        train: emptyTrain(),
        supply: emptySupply(),
        findings: [],
        pvp: new Map(),
      };
      results.push(result);
      try {
        // Перед каждой фракцией заново открываем страницу логов: это же проверяет, что сессия жива.
        const page = await session.ensureLogsPage();
        const fetched = await fetchWindowRows(page, {
          baseUrl: cfg.baseUrl,
          serverId: warehouse.siteServerId,
          faction: faction.code,
          startMs: day.startMs,
          endMs: day.endMs,
          maxPages: 80,
        });
        result.rowsRead = fetched.rows.length;
        result.pages = fetched.pages;
        result.incomplete = !fetched.complete;
        if (!fetched.rows.length) {
          // Целые сутки без единой строки у фракции — почти наверняка проблема чтения, а не тишина.
          result.error = `за сутки не прочитано ни одной строки (сайт показал всего ${fetched.total}, дата «от» ${fetched.dateFrom})`;
          continue;
        }
        if (result.incomplete) notices.push(`${result.name}: логи за сутки прочитаны не полностью (слишком много страниц) — данные могут быть неполными.`);

        for (const row of fetched.rows) {
          const { reason, pvp, hummer, market, gunshop, gw, robbery, trainDefense, trainLoot, supplyJoin, supplyUnload } = parseRow(row);
          if (hummer) result.hummers++;
          if (gunshop) {
            result.gunshop.unloads++;
            result.gunshop.materials += gunshop.materials;
          }
          if (gw) {
            result.gw.wins++;
            result.gw.graffiti += gw.graffiti;
            result.gw.money += gw.money;
          }
          if (robbery) {
            result.robbery.count++;
            result.robbery.players.add(robbery.characterId);
          }
          if (market) result.market.add(market.characterId);
          if (trainDefense) result.train.players.add(trainDefense.characterId);
          if (trainLoot) {
            result.train.deliveries++;
            result.train.crates += trainLoot.crates;
          }
          if (supplyJoin) result.supply[supplyJoin.kind].players.add(supplyJoin.characterId);
          if (supplyUnload) {
            const sup = result.supply[supplyUnload.kind];
            sup.unloads++;
            sup.qty += supplyUnload.qty;
            sup.players.add(supplyUnload.characterId); // разгружающий тоже участник поставки
          }
          if (pvp) {
            const set = result.pvp.get(pvp.event) ?? new Set<string>();
            set.add(pvp.characterId);
            result.pvp.set(pvp.event, set);
          }
          if (reason) {
            const matches = matcher.find(reason.reason);
            if (matches.length) {
              const hard = matches.filter((m) => m.level === "hard").map((m) => m.label.replace(/^=/, "").replace(/\*$/, ""));
              const soft = matches.filter((m) => m.level === "soft").map((m) => `${m.label.replace(/^=/, "").replace(/\*$/, "")} (спорное)`);
              const finding: Finding = {
                line: [row.id, row.character, row.faction, row.text, row.time].join(" "),
                marks: [...hard, ...soft].join(", "),
                time: parseSiteTime(row.time),
              };
              result.findings.push(finding);
            }
          }
        }
      } catch (err) {
        if (err instanceof LoginError) throw err; // вход не удался — смысла продолжать нет
        result.error = err instanceof CaptchaRequiredError || err instanceof LogsPageError ? err.message : err instanceof Error ? err.message : String(err);
        console.error(`[logcheck] Фракция «${faction.name}»:`, err);
      }
    }

    if (results.some((r) => !r.error && r.hummers > 0)) vzh = "yes";
    else {
      // У наших фракций по нулям: ВЗХ могла забрать мафия. Один поиск по общему логу всех фракций.
      try {
        const page = await session.ensureLogsPage();
        const fetched = await fetchWindowRows(page, {
          baseUrl: cfg.baseUrl,
          serverId: warehouse.siteServerId,
          faction: "",
          text: "вывозит хаммер",
          startMs: day.startMs,
          endMs: day.endMs,
          maxPages: 20,
        });
        if (fetched.rows.some((row) => parseRow(row).hummer)) vzh = "yes";
        else if (!fetched.complete) vzh = "unknown";
      } catch (err) {
        vzh = "unknown";
        notices.push(`Не удалось проверить по общему логу, был ли ВЗХ: ${err instanceof Error ? err.message : String(err)}`);
        console.error("[logcheck] Поиск ВЗХ по общему логу:", err);
      }
    }
  } finally {
    await session?.close();
  }

  return { day, results, vzh, messages: buildSummary(day.dateKey, results, vzh), notices, ok: results.every((r) => !r.error) && vzh !== "unknown" };
}

/** Короткая сводка для личного сообщения владельцу и /lcheck status. */
export function summarize(r: LogCheckResult): string {
  const lines = [`Сутки ${formatDateKey(r.day.dateKey)} (сборка ${LC_BUILD_ID}):`];
  for (const f of r.results) {
    if (f.error) lines.push(`• ${f.name}: ${f.error}`);
    else {
      const pvp = [...f.pvp.entries()].map(([event, ids]) => `${event}: ${ids.size}`).join("; ") || "ПВП нет";
      const hummers = (f.hummers ? `, хаммеров ${f.hummers}` : "") + (f.market.size ? `, черный рынок ${f.market.size}` : "");
      const extra = [
        f.gunshop.unloads ? `ган-шоп ${f.gunshop.unloads} (${f.gunshop.materials} мат.)` : "",
        f.gw.wins ? `GW побед ${f.gw.wins}` : "",
        f.robbery.count ? `ограблений ${f.robbery.count}` : "",
        f.train.players.size ? `оборона поезда ${f.train.players.size}` : "",
        f.train.deliveries ? `груз с поезда ${f.train.deliveries} (${f.train.crates} ящ.)` : "",
        ...Object.entries(f.supply).flatMap(([kind, v]) => (v.players.size || v.unloads ? [`поставки ${kind} ${v.players.size}/${v.unloads} разгр.`] : [])),
      ].filter(Boolean);
      lines.push(`• ${f.name}: строк ${f.rowsRead} (страниц ${f.pages}), нарушений ${f.findings.length}, ${pvp}${hummers}${extra.length ? `, ${extra.join(", ")}` : ""}${f.incomplete ? " — данные неполные" : ""}`);
    }
  }
  lines.push(`ВЗХ: ${r.vzh === "yes" ? "был" : r.vzh === "no" ? "не было" : "проверить не удалось"}`);
  return lines.join("\n");
}
