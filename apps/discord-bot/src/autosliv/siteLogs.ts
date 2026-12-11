// ===================== ЧТЕНИЕ ЛОГОВ САЙТА ПО ТИПАМ =====================
//
// Страницы логов фракций, семей, домов, квартир и машин устроены одинаково: форма без <form> с полями
// «<тип>_logs_…», кнопка «Поиск», результат подгружается в #logs_table, следующие страницы открываются ссылкой
//   /logs?act=<тип>&page=N&from=page_change
// (сайт помнит последний поиск в сессии). Здесь это сделано одним набором функций для всех типов;
// чтение логов фракции для склада (warehouse/logsPage.ts) остаётся как было и этим не затрагивается.

import type { Page } from "playwright";
import { CaptchaRequiredError, LogsPageError, raiseRowCount, type SearchResult } from "../warehouse/logsPage.js";

export type LogAct = "faction" | "family" | "house_inv" | "flat_inv" | "vehicle_inv";

export interface ActSearchParams {
  /** id сервера (Redwood = 17). */
  serverId: string;
  /** Только для логов фракции: код фракции с сайта. */
  faction?: string;
  /** Даты в формате сайта дд.мм.гггг (только дни). */
  dateFrom: string;
  dateTo: string;
}

export interface ActPage {
  /** Ячейки каждой строки таблицы (как на сайте, без ссылок и лишних пробелов). */
  rows: string[][];
  /** «Найдено N строк» — общее число по всему поиску. */
  total: number;
  /** «Отображено N, макс. M» со страницы. */
  shown: number;
  maxShown: number;
}

interface RawPage {
  rows: string[][];
  total: number;
  shown: number;
  max: number;
  hasTable: boolean;
}

const SET_FILTERS_SCRIPT = `(p) => {
  var $ = window.jQuery || window.$;
  var set = function (id, value) {
    var el = document.getElementById(id);
    if (!el) return false;
    el.value = value;
    if ($) {
      try { var q = $('#' + id); q.val(value); if (q.selectpicker) q.selectpicker('refresh'); } catch (e) {}
    }
    return true;
  };
  var sel = function (id) { var el = document.getElementById(id); return el ? el.value : null; };
  var pre = p.act + '_logs_';
  var res = {
    server: set(pre + 'server_id', p.serverId) && sel(pre + 'server_id') === p.serverId,
    from: set(pre + 'time_from', p.dateFrom),
    to: set(pre + 'time_to', p.dateTo),
    faction: true
  };
  if (p.act === 'faction') {
    res.faction = set('faction_logs_faction', p.faction || '') && (sel('faction_logs_faction') || '') === (p.faction || '');
  }
  return res;
}`;

const SNAPSHOT_SCRIPT = `(() => {
  var t = document.querySelector('#logs_table');
  var m = document.querySelector('#recaptcha_modal');
  var captcha = !!m && (m.classList.contains('show') || getComputedStyle(m).display !== 'none');
  return { html: t ? t.innerHTML : '', captcha: captcha };
})()`;

const READ_SCRIPT = `(() => {
  var rows = [];
  document.querySelectorAll('#logs_table tr').forEach(function (tr) {
    var tds = tr.querySelectorAll('td');
    if (tds.length < 5) return;
    rows.push(Array.prototype.map.call(tds, function (td) { return (td.textContent || '').replace(/\\s+/g, ' ').trim(); }));
  });
  var num = function (el) { return el ? Number((el.textContent || '').replace(/\\D/g, '')) || 0 : 0; };
  var cnt = document.querySelector('#logs_cnt');
  return {
    rows: rows,
    total: num(document.querySelector('#logs_total_cnt')),
    shown: num(cnt),
    max: num(cnt ? cnt.nextElementSibling : null),
    hasTable: !!document.querySelector('#logs_table')
  };
})()`;

function toPage(raw: RawPage): ActPage {
  return { rows: raw.rows, total: raw.total, shown: raw.shown, maxShown: raw.max };
}

/**
 * Выставляет фильтры, нажимает «Поиск» и читает первую страницу результата.
 * Если на сайте стоит меньше максимума строк на страницу — один раз пытается поднять и ищет заново.
 */
export async function searchAct(page: Page, baseUrl: string, act: LogAct, params: ActSearchParams): Promise<ActPage> {
  if ((await page.locator(`#${act}_logs_server_id`).count()) === 0) {
    await page.goto(`${baseUrl}/logs?act=${act}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(`#${act}_logs_server_id`, { state: "attached", timeout: 30_000 }).catch(() => {
      throw new LogsPageError(`Страница логов «${act}» не открылась (нет формы поиска): сессия сброшена или вёрстка изменилась.`);
    });
  }
  const first = await runSearch(page, act, params);
  const asResult: SearchResult = { total: first.total, shown: first.shown, maxShown: first.maxShown, rows: [] };
  if (await raiseRowCount(page, asResult)) return runSearch(page, act, params);
  return first;
}

async function runSearch(page: Page, act: LogAct, params: ActSearchParams): Promise<ActPage> {
  const applied = await page.evaluate<Record<string, boolean>>(`(${SET_FILTERS_SCRIPT})(${JSON.stringify({ ...params, act })})`);
  if (!applied.server || !applied.faction || !applied.from || !applied.to) {
    throw new LogsPageError(
      `На странице логов «${act}» не нашлись поля фильтров или нет такого значения (сервер ${params.serverId}${params.faction ? `, фракция ${params.faction}` : ""}) — вёрстка сайта изменилась?`
    );
  }

  const before = await page.evaluate<{ html: string; captcha: boolean }>(SNAPSHOT_SCRIPT);
  await page.locator("button", { hasText: /^\s*Поиск\s*$/ }).first().click();

  // Как и при чтении логов склада: ждём, пока таблица обновится (или всплывёт капча), и потом — пока перестанет меняться.
  const startedAt = Date.now();
  const deadline = startedAt + 45_000;
  let changed = false;
  let last = before.html;
  let lastChangeAt = Date.now();
  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    const now = await page.evaluate<{ html: string; captcha: boolean }>(SNAPSHOT_SCRIPT);
    if (now.captcha) throw new CaptchaRequiredError();
    if (now.html !== before.html) changed = true;
    if (now.html !== last) {
      last = now.html;
      lastChangeAt = Date.now();
    }
    if (!changed) {
      if (Date.now() - startedAt >= 12_000) break;
      continue;
    }
    const stableMs = Date.now() - lastChangeAt;
    const hasRows = now.html.includes("<td");
    if ((hasRows && stableMs >= 2_000) || stableMs >= 6_000) break;
  }
  return toPage(await page.evaluate<RawPage>(READ_SCRIPT));
}

/** Страница N уже выполненного поиска (условия поиска сайт хранит в сессии). */
export async function openActPage(page: Page, baseUrl: string, act: LogAct, n: number): Promise<ActPage> {
  await page.goto(`${baseUrl}/logs?act=${act}&page=${n}&from=page_change`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#logs_table", { state: "attached", timeout: 30_000 }).catch(() => {
    throw new LogsPageError(`Страница ${n} логов «${act}» не открылась (нет таблицы): возможно, сессия сброшена.`);
  });
  const snap = await page.evaluate<{ html: string; captcha: boolean }>(SNAPSHOT_SCRIPT);
  if (snap.captcha) throw new CaptchaRequiredError();
  const raw = await page.evaluate<RawPage>(READ_SCRIPT);
  if (!raw.hasTable) throw new LogsPageError(`Страница ${n} логов «${act}» не открылась.`);
  return toPage(raw);
}
