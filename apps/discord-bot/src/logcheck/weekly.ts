// ===================== НЕДЕЛЬНАЯ СВОДКА ПО ПВП =====================
//
// Собирается из дневных итогов (только счётчики), которые бот копит при каждой дневной проверке: логи заново
// не читаются. Неделя = понедельник–воскресенье по МСК. Формат простой: блок на фракцию, в нём по строке на тип
// мероприятия: сколько стало за неделю и сколько было на прошлой.
//
//   **Недельная сводка за 16.11 – 22.11**
//
//   **Bloods**
//   > ПВП-войны: 29 участий (было 22) 📈
//   > ВЗХ: 10 хаммеров (было 3) 📈
//   > Черный рынок: 81 участие (было 63) 📈
//
//   -# 📈 / 📉 — изменение больше чем на четверть к прошлой неделе. «Участие» — один игрок на одном мероприятии.
//
// Если за какие-то сутки недели данных нет, складываются те сутки, что есть (внизу короткая пометка «Учтено суток: N из 7»).
// Стрелки 📈/📉 ставятся только когда сравнение честное: данных за обе недели поровну суток и мероприятий каждого типа поровну.
// Иначе «5 суток против 7» показало бы ложную просадку.

import { addDaysToKey, formatDateKey } from "../activity/time.js";
import { chunkParts, fmtNum, shortFactionName } from "./report.js";
import type { DayStats, FactionDay } from "./store.js";

export interface WeeklyFaction {
  code: string;
  name: string;
}

export interface WeeklyResult {
  messages: string[];
  /** За сколько суток недели есть данные (из 7). */
  daysWithData: number;
  prevDaysWithData: number;
}

/** Стрелка ставится при изменении больше чем на четверть и не меньше чем на несколько единиц (чтобы 1 → 2 не считалось «ростом»). */
const CHANGE_PCT = 25;

/** Понедельник недели, в которую входит дата. */
export function mondayOf(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = воскресенье
  return addDaysToKey(dateKey, -((weekday + 6) % 7));
}

export const weekDays = (start: string): string[] => Array.from({ length: 7 }, (_, i) => addDaysToKey(start, i));

/** Склонение по числу: plural(2, ["участие", "участия", "участий"]) → «участия». */
export function plural(n: number, forms: [string, string, string]): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b > 1 && b < 5) return forms[1];
  if (b === 1) return forms[0];
  return forms[2];
}

export type Kind = "wars" | "hummers" | "market" | "gunshop" | "gw" | "robbery" | "train" | "supMats" | "supAnalg" | "supMeds" | "supOther";
export const ALL_KINDS: Kind[] = ["wars", "hummers", "market", "gunshop", "gw", "robbery", "train", "supMats", "supAnalg", "supMeds", "supOther"];

/** С какой версии показатель записывается: ext — ган-шоп, GW, ограбления; ext2 — оборона поезда и поставки. */
export type ExtFlag = "ext" | "ext2";

export interface Extra {
  /** Уникальный ключ суммы (по нему копится итог). */
  id: string;
  get: (d: FactionDay) => number;
  suffix: string;
  /** Суффикс без пробела («$»). */
  tight?: boolean;
}

export interface KindSpec {
  kind: Kind;
  title: string;
  /** Название в запросе за период. */
  longTitle: string;
  forms: [string, string, string];
  /** Не меньше стольких единиц разницы для стрелки. */
  minAbs: number;
  /** Основное число показателя за сутки (для войн считается отдельно — по событиям). */
  main?: (d: FactionDay) => number;
  /** Был ли показатель в этот день у фракции, если это не то же, что main > 0 (оборона поезда: бывают только доставки без защитников). */
  heldBy?: (d: FactionDay) => boolean;
  /** Дополнительные суммы рядом с основным числом (материалы, граффити, деньги). В недельной берётся только первая. */
  extras?: Extra[];
  /** Стрелки не ставим (победы в GW зависят от соперников, а не от активности фракции). */
  noArrow?: boolean;
  /** Показатель записывается только с даты обновления (флаг в итогах суток). */
  needs?: ExtFlag;
}

const supplySpec = (kind: Kind, key: "mats" | "analg" | "meds" | "other", title: string, longTitle: string): KindSpec => ({
  kind,
  title,
  longTitle,
  forms: ["участие", "участия", "участий"],
  minAbs: 3,
  needs: "ext2",
  main: (d) => d.sup?.[key]?.p ?? 0,
  extras: [
    { id: `${kind}Unl`, get: (d) => d.sup?.[key]?.u ?? 0, suffix: "разгр." },
    { id: `${kind}Qty`, get: (d) => d.sup?.[key]?.q ?? 0, suffix: "шт." },
  ],
});

export const KINDS: KindSpec[] = [
  { kind: "wars", title: "ПВП-войны", longTitle: "ПВП-войны", forms: ["участие", "участия", "участий"], minAbs: 3 },
  { kind: "hummers", title: "ВЗХ", longTitle: "ВЗХ", forms: ["хаммер", "хаммера", "хаммеров"], minAbs: 2, main: (d) => d.hummers ?? 0 },
  { kind: "market", title: "Черный рынок", longTitle: "Черный рынок", forms: ["участие", "участия", "участий"], minAbs: 3, main: (d) => d.market ?? 0 },
  { kind: "gunshop", title: "Ган-шоп", longTitle: "Ган-шоп", forms: ["разгрузка", "разгрузки", "разгрузок"], minAbs: 3, needs: "ext", main: (d) => d.gunshop ?? 0, extras: [{ id: "gunshopMats", get: (d) => d.gunshopMats ?? 0, suffix: "мат." }] },
  {
    kind: "gw",
    title: "GW",
    longTitle: "Graffiti War",
    forms: ["победа", "победы", "побед"],
    minAbs: 3,
    needs: "ext",
    noArrow: true,
    main: (d) => d.gw ?? 0,
    extras: [
      { id: "gwGraffiti", get: (d) => d.gwGraffiti ?? 0, suffix: "граффити" },
      { id: "gwMoney", get: (d) => d.gwMoney ?? 0, suffix: "$", tight: true },
    ],
  },
  { kind: "robbery", title: "Ограбления", longTitle: "Ограбления человека", forms: ["ограбление", "ограбления", "ограблений"], minAbs: 5, needs: "ext", main: (d) => d.robbery ?? 0 },
  {
    kind: "train",
    title: "Оборона поезда",
    longTitle: "Оборона поезда",
    forms: ["участие", "участия", "участий"],
    minAbs: 3,
    needs: "ext2",
    main: (d) => d.train?.p ?? 0,
    heldBy: (d) => (d.train?.p ?? 0) > 0 || (d.train?.d ?? 0) > 0,
    extras: [
      { id: "trainDeliveries", get: (d) => d.train?.d ?? 0, suffix: "дост." },
      { id: "trainCrates", get: (d) => d.train?.c ?? 0, suffix: "ящ." },
    ],
  },
  supplySpec("supMats", "mats", "Поставки материалов", "Поставки материалов"),
  supplySpec("supAnalg", "analg", "Поставки анальгетиков", "Поставки анальгетиков"),
  supplySpec("supMeds", "meds", "Поставки аптечек", "Поставки аптечек"),
  supplySpec("supOther", "other", "Прочие поставки", "Прочие поставки"),
];

export const NEW_KINDS_LABEL = "Ган-шоп, GW и ограбления";
export const NEW_KINDS2_LABEL = "Оборона поезда и поставки";
export const extLabel = (flag: ExtFlag): string => (flag === "ext" ? NEW_KINDS_LABEL : NEW_KINDS2_LABEL);

export interface Aggregate {
  /** Сколько суток из запрошенных есть в истории. */
  daysWithData: number;
  /** Из них суток, где записаны новые показатели (по версиям: ext — ган-шоп, GW, ограбления; ext2 — поезд и поставки). */
  extDays: Record<ExtFlag, number>;
  /** Суток, где хотя бы одна фракция помечена «данные неполные». */
  incompleteDays: number;
  /** Сколько «мероприятий» каждого типа было (дни-события для войн, дни проведения для остальных). */
  events: Record<Kind, number>;
  /** тип → код фракции → сумма по имеющимся суткам. */
  totals: Record<Kind, Map<string, number>>;
  /** ключ дополнительной суммы → код фракции → сумма. */
  extras: Record<string, Map<string, number>>;
}

/** Складывает итоги за любой набор суток. */
export function aggregateDays(days: string[], history: Readonly<Record<string, DayStats>>, factions: WeeklyFaction[]): Aggregate {
  const totals = () => Object.fromEntries(ALL_KINDS.map((k) => [k, new Map<string, number>(factions.map((f) => [f.code, 0]))])) as Record<Kind, Map<string, number>>;
  const agg: Aggregate = {
    daysWithData: 0,
    extDays: { ext: 0, ext2: 0 },
    incompleteDays: 0,
    events: Object.fromEntries(ALL_KINDS.map((k) => [k, 0])) as Record<Kind, number>,
    totals: totals(),
    extras: {},
  };
  for (const spec of KINDS) for (const extra of spec.extras ?? []) agg.extras[extra.id] = new Map(factions.map((f) => [f.code, 0]));

  for (const date of days) {
    const day = history[date];
    if (!day) continue;
    agg.daysWithData++;
    if (factions.some((f) => day[f.code]?.ext)) agg.extDays.ext++;
    if (factions.some((f) => day[f.code]?.ext2)) agg.extDays.ext2++;
    if (factions.some((f) => day[f.code]?.incomplete)) agg.incompleteDays++;

    // Войны: событие-день на каждое мероприятие (в день бывает не больше нескольких), игроки суммируются по фракциям.
    const events = new Set<string>();
    for (const f of factions) for (const event of Object.keys(day[f.code]?.events ?? {})) events.add(event);
    agg.events.wars += events.size;
    for (const f of factions) {
      const sum = Object.values(day[f.code]?.events ?? {}).reduce((a, b) => a + b, 0);
      agg.totals.wars.set(f.code, (agg.totals.wars.get(f.code) ?? 0) + sum);
    }

    // Остальные типы: день проведения — когда хотя бы одна фракция дала число > 0. ВЗХ — ещё и когда он был,
    // но все хаммеры забрали другие (отметка vzh).
    for (const spec of KINDS) {
      if (!spec.main) continue;
      const main = spec.main;
      const held = factions.some((f) => {
        const d = day[f.code];
        return !!d && (main(d) > 0 || (spec.heldBy?.(d) ?? false) || (spec.kind === "hummers" && d.vzh));
      });
      if (!held) continue;
      agg.events[spec.kind]++;
      for (const f of factions) {
        const d = day[f.code];
        if (!d) continue;
        agg.totals[spec.kind].set(f.code, (agg.totals[spec.kind].get(f.code) ?? 0) + main(d));
        for (const extra of spec.extras ?? []) agg.extras[extra.id].set(f.code, (agg.extras[extra.id].get(f.code) ?? 0) + extra.get(d));
      }
    }
  }
  return agg;
}

const aggregate = (start: string, history: Readonly<Record<string, DayStats>>, factions: WeeklyFaction[]): Aggregate => aggregateDays(weekDays(start), history, factions);

/** «Ган-шоп: 21 разгрузка · 125 328 мат.»: основное число и дополнительные суммы. */
export function kindValue(k: KindSpec, agg: Aggregate, code: string, onlyFirstExtra = false): string {
  const cur = agg.totals[k.kind].get(code) ?? 0;
  const extras = (k.extras ?? []).slice(0, onlyFirstExtra ? 1 : undefined).flatMap((e) => {
    const v = agg.extras[e.id]?.get(code) ?? 0;
    return v ? [` · ${fmtNum(v)}${e.tight ? "" : " "}${e.suffix}`] : [];
  });
  return `${cur} ${plural(cur, k.forms)}${extras.join("")}`;
}

function arrow(now: number, prev: number, minAbs: number): string {
  const diff = now - prev;
  if (Math.abs(diff) < minAbs) return "";
  if (prev === 0) return diff > 0 ? " 📈" : "";
  if ((Math.abs(diff) / prev) * 100 <= CHANGE_PCT) return "";
  return diff > 0 ? " 📈" : " 📉";
}

/** Сообщения недельной сводки за неделю, начинающуюся в понедельник weekStart («2026-11-16»). */
export function buildWeekly(weekStart: string, history: Readonly<Record<string, DayStats>>, factions: WeeklyFaction[]): WeeklyResult {
  const prevStart = addDaysToKey(weekStart, -7);
  const now = aggregate(weekStart, history, factions);
  const prev = aggregate(prevStart, history, factions);
  const short = (key: string) => formatDateKey(key).slice(0, 5);
  const title = `**Недельная сводка за ${short(weekStart)} – ${short(addDaysToKey(weekStart, 6))}**`;
  const done = (messages: string[]): WeeklyResult => ({ messages, daysWithData: now.daysWithData, prevDaysWithData: prev.daysWithData });

  if (now.daysWithData === 0) {
    return done([`${title}\n\nДанных за эту неделю нет: в эти дни бот не читал логи.`]);
  }

  // Типы, которые были хотя бы на одной из двух недель.
  const kinds = KINDS.filter((k) => now.events[k.kind] > 0 || prev.events[k.kind] > 0);
  if (!kinds.length) {
    const note = now.daysWithData < 7 ? `\n\nℹ️ Учтено суток: ${now.daysWithData} из 7.` : "";
    return done([`${title}\n\nПВП-мероприятий за неделю не было.${note}`]);
  }

  const hasPrev = prev.daysWithData > 0;
  const sameCoverage = now.daysWithData === prev.daysWithData;
  let arrowsSuppressed = false;
  const noPrev = new Set<ExtFlag>();

  const parts: { text: string; sep: string }[] = [{ text: title, sep: "" }];
  for (const f of factions) {
    const lines = kinds.map((k) => {
      const cur = now.totals[k.kind].get(f.code) ?? 0;
      const before = prev.totals[k.kind].get(f.code) ?? 0;
      const base = `${k.title}: ${kindValue(k, now, f.code, true)}`;
      if (!hasPrev) return `> ${base}`;
      // Новые показатели на прошлой неделе могли не записываться: «было 0» было бы неправдой.
      if (k.needs && prev.extDays[k.needs] < prev.daysWithData) {
        noPrev.add(k.needs);
        return `> ${base}`;
      }
      // Честное сравнение: суток данных (и суток новых показателей) и мероприятий этого типа поровну на обеих неделях.
      const comparable = !k.noArrow && sameCoverage && (!k.needs || now.extDays[k.needs] === prev.extDays[k.needs]) && now.events[k.kind] === prev.events[k.kind];
      if (!comparable && !k.noArrow) arrowsSuppressed = true;
      return `> ${base} (было ${before})${comparable ? arrow(cur, before, k.minAbs) : ""}`;
    });
    parts.push({ text: [`**${shortFactionName(f.code, f.name)}**`, ...lines].join("\n"), sep: "\n\n" });
  }

  parts.push({ text: "-# 📈 / 📉 — изменение больше чем на четверть к прошлой неделе. «Участие» — один игрок на одном мероприятии. У GW стрелок нет: победы зависят от соперников.", sep: "\n\n" });
  const notes: string[] = [];
  if (now.daysWithData < 7) notes.push(`ℹ️ Учтено суток: ${now.daysWithData} из 7.`);
  for (const flag of ["ext", "ext2"] as ExtFlag[]) {
    if (kinds.some((k) => k.needs === flag) && now.extDays[flag] < now.daysWithData) notes.push(`ℹ️ ${extLabel(flag)} записываются не за все сутки: учтено ${now.extDays[flag]} из ${now.daysWithData}.`);
  }
  if (!hasPrev) notes.push("ℹ️ Данных за прошлую неделю нет, сравнения нет.");
  else {
    if (arrowsSuppressed) notes.push("ℹ️ Стрелки не ставились там, где неделя неполная или мероприятий было разное число.");
    for (const flag of noPrev) notes.push(`ℹ️ ${extLabel(flag)} на прошлой неделе записывались не за все сутки: сравнения нет.`);
  }
  if (notes.length) parts.push({ text: notes.join("\n"), sep: "\n" });

  return done(chunkParts(parts));
}
