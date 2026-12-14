// ===================== АКТИВНОСТЬ ЗА ПЕРИОД (/lcheck → «Активность за период») =====================
//
// Собирается мгновенно из накопленных дневных итогов (только счётчики), сайт не читается.
//
//   **Активность за 01.12.2026 – 12.12.2026**
//
//   **Ballas**
//   > ПВП-войны: 29 участий
//   > ВЗХ: 10 хаммеров
//   > Черный рынок: 81 участие
//   > Ган-шоп: 21 разгрузка · 125 328 мат.
//   > Graffiti War: 35 побед · 1 400 граффити · 1 120 000$
//   > Ограбления человека: 63 ограбления
//
//   -# Учтено суток: 12 из 12. …
//
// Если для каких-то суток данных нет, ошибки нет: складываются те сутки, что есть, а внизу пометка.

import { addDaysToKey, formatDateKey } from "../activity/time.js";
import { chunkParts, shortFactionName } from "./report.js";
import { aggregateDays, extLabel, KINDS, kindValue, type ExtFlag, type WeeklyFaction } from "./weekly.js";
import type { DayStats } from "./store.js";

/** Самый длинный период, который можно запросить. */
export const MAX_PERIOD_DAYS = 400;

export interface PeriodResult {
  messages: string[];
  daysInRange: number;
  daysWithData: number;
}

/** Список суток от from до to включительно. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to && days.length <= MAX_PERIOD_DAYS; d = addDaysToKey(d, 1)) days.push(d);
  return days;
}

export function buildPeriod(from: string, to: string, history: Readonly<Record<string, DayStats>>, factions: WeeklyFaction[]): PeriodResult {
  const days = daysBetween(from, to);
  const agg = aggregateDays(days, history, factions);
  const title = `**Активность за ${formatDateKey(from)} – ${formatDateKey(to)}**`;
  const done = (messages: string[]): PeriodResult => ({ messages, daysInRange: days.length, daysWithData: agg.daysWithData });

  if (agg.daysWithData === 0) {
    return done([`${title}\n\nДанных за этот период нет: в эти дни бот не читал логи. Недостающие сутки можно дозаполнить кнопкой «Проверить сейчас» → «За дату…» в /lcheck (результат «только мне»).`]);
  }

  const kinds = KINDS.filter((k) => agg.events[k.kind] > 0);
  const parts: { text: string; sep: string }[] = [{ text: title, sep: "" }];
  if (!kinds.length) {
    parts.push({ text: "Активности за период не было: ни войн, ни ВЗХ, ни черного рынка, ни ган-шопа, ни GW, ни ограблений, ни обороны поезда, ни поставок.", sep: "\n\n" });
  } else {
    for (const f of factions) {
      const lines = kinds.map((k) => `> ${k.longTitle}: ${kindValue(k, agg, f.code)}`);
      parts.push({ text: [`**${shortFactionName(f.code, f.name)}**`, ...lines].join("\n"), sep: "\n\n" });
    }
  }

  const notes: string[] = [`Учтено суток: ${agg.daysWithData} из ${days.length}.`];
  for (const flag of ["ext", "ext2"] as ExtFlag[]) {
    const n = agg.extDays[flag];
    if (n < agg.daysWithData) {
      notes.push(n === 0 ? `${extLabel(flag)} за эти сутки не записывались (их данные ведутся с обновления).` : `${extLabel(flag)} учтены за ${n} из ${agg.daysWithData} суток: раньше они не записывались.`);
    }
  }
  if (agg.incompleteDays) notes.push(`⚠️ За ${agg.incompleteDays} суток логи прочитаны не полностью, цифры могут быть занижены.`);
  notes.push("«Участие» — один игрок на одном мероприятии (за период один человек считается столько раз, на скольких мероприятиях он был).");
  parts.push({ text: notes.map((n) => `-# ${n}`).join("\n"), sep: "\n\n" });
  return done(chunkParts(parts));
}

const hhmm = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

export interface AnnouncementInput {
  /** С какого дня пишутся оборона поезда и поставки. */
  trainSince: string;
  startMinute: number;
  /** Прошлое оповещение (ган-шоп, GW, ограбления, /lcheck → «Активность за период») ещё не уходило: оно входит в это же сообщение. */
  includeExt?: { extSince: string; firstDay: string | null };
}

const TRAIN_LINES = [
  "> **Оборона поезда** — сколько доставлено грузовиков с украденным из поезда грузом, сколько в них ящиков и сколько разных игроков участвовало в обороне;",
  "> **Поставки** (материалы, анальгетики, аптечки, прочие) — сколько разных игроков участвовало, сколько разгрузок и штук. Разгружающий считается участником.",
];
const EXT_LINES = [
  "> **Ган-шоп** — сколько было разгрузок и сколько материалов вывезено;",
  "> **Graffiti War** — победы фракции, закрашенные граффити и полученные деньги;",
  "> **Ограбления человека** — сколько ограблений и сколько уникальных грабителей.",
];

/** Текст разового оповещения в канал после обновления: одно сообщение, повторно не отправляется. */
export function buildAnnouncement(input: AnnouncementInput): string {
  const { trainSince, startMinute, includeExt } = input;
  const time = hhmm(startMinute);
  const first = (since: string) => formatDateKey(addDaysToKey(since, 1));
  const periodText =
    `Также появилась команда **/lcheck → «Активность за период»** — активность фракций за любой период (до ${MAX_PERIOD_DAYS} суток), мгновенно, из накопленных данных, без чтения сайта.` +
    (includeExt ? (includeExt.firstDay ? ` Войны, ВЗХ и черный рынок доступны с ${formatDateKey(includeExt.firstDay)}.` : " Войны, ВЗХ и черный рынок накапливаются с первой проверки.") : "");

  if (!includeExt) {
    return [
      "**Обновление проверки логов**",
      "В сводки добавлены новые показатели:",
      ...TRAIN_LINES,
      "",
      "Не учитываются: покупка контракта «Ограбление поезда» и заказ поставок.",
      "",
      `Данные записываются **с ${formatDateKey(trainSince)}** (с этих суток включительно). Первая дневная сводка с ними придёт ${first(trainSince)} в ${time} МСК, в недельной они появятся в ближайший понедельник, в **/lcheck → «Активность за период»** — сразу за все записанные сутки. За более ранние даты данных по ним нет.`,
    ].join("\n");
  }

  // Оба оповещения в одном сообщении: даты старта обычно совпадают (оба показателя начинают писаться с первого запуска).
  const sameDay = includeExt.extSince === trainSince;
  const dates = sameDay
    ? `Новые данные записываются **с ${formatDateKey(trainSince)}** (с этих суток включительно). Первая дневная сводка с ними придёт ${first(trainSince)} в ${time} МСК, в недельной они появятся в ближайший понедельник. За более ранние даты данных по ним нет.`
    : `Ган-шоп, GW и ограбления записываются **с ${formatDateKey(includeExt.extSince)}**, оборона поезда и поставки — **с ${formatDateKey(trainSince)}** (с этих суток включительно). Первые дневные сводки с ними придут на следующие сутки после этих дат в ${time} МСК, в недельной они появятся в ближайший понедельник. За более ранние даты данных по ним нет.`;
  return [
    "**Обновление проверки логов**",
    "В сводки добавлены новые показатели:",
    ...EXT_LINES,
    ...TRAIN_LINES,
    "",
    "Не учитываются: покупка контракта «Ограбление поезда» и заказ поставок.",
    "",
    dates,
    "",
    periodText,
  ].join("\n");
}
