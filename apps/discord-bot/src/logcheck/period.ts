// ===================== АКТИВНОСТЬ ЗА ПЕРИОД (/lcheck period) =====================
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
import { aggregateDays, KINDS, kindValue, NEW_KINDS_LABEL, type WeeklyFaction } from "./weekly.js";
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
    return done([`${title}\n\nДанных за этот период нет: в эти дни бот не читал логи. Недостающие сутки можно дозаполнить командой /lcheck run date:ДД.ММ.ГГГГ (без post).`]);
  }

  const kinds = KINDS.filter((k) => agg.events[k.kind] > 0);
  const parts: { text: string; sep: string }[] = [{ text: title, sep: "" }];
  if (!kinds.length) {
    parts.push({ text: "Активности за период не было: ни войн, ни ВЗХ, ни черного рынка, ни ган-шопа, ни GW, ни ограблений.", sep: "\n\n" });
  } else {
    for (const f of factions) {
      const lines = kinds.map((k) => `> ${k.longTitle}: ${kindValue(k, agg, f.code)}`);
      parts.push({ text: [`**${shortFactionName(f.code, f.name)}**`, ...lines].join("\n"), sep: "\n\n" });
    }
  }

  const notes: string[] = [`Учтено суток: ${agg.daysWithData} из ${days.length}.`];
  if (agg.extDays < agg.daysWithData) {
    notes.push(agg.extDays === 0 ? `${NEW_KINDS_LABEL} за эти сутки не записывались (их данные ведутся с обновления).` : `${NEW_KINDS_LABEL} учтены за ${agg.extDays} из ${agg.daysWithData} суток: раньше они не записывались.`);
  }
  if (agg.incompleteDays) notes.push(`⚠️ За ${agg.incompleteDays} суток логи прочитаны не полностью, цифры могут быть занижены.`);
  notes.push("«Участие» — один игрок на одном мероприятии (за период один человек считается столько раз, на скольких мероприятиях он был).");
  parts.push({ text: notes.map((n) => `-# ${n}`).join("\n"), sep: "\n\n" });
  return done(chunkParts(parts));
}

/** Текст разового оповещения в канал после обновления. */
export function buildAnnouncement(extSince: string, firstDay: string | null, startMinute: number): string {
  const hh = String(Math.floor(startMinute / 60)).padStart(2, "0");
  const mm = String(startMinute % 60).padStart(2, "0");
  const firstReport = formatDateKey(addDaysToKey(extSince, 1));
  return [
    "**Обновление проверки логов**",
    "В сводки добавлены новые показатели:",
    "> **Ган-шоп** — сколько было разгрузок и сколько материалов вывезено;",
    "> **Graffiti War** — победы фракции, закрашенные граффити и полученные деньги;",
    "> **Ограбления человека** — сколько ограблений и сколько разных игроков.",
    "",
    `Эти данные записываются **с ${formatDateKey(extSince)}** (с этих суток включительно). Первая дневная сводка с ними придёт ${firstReport} в ${hh}:${mm} МСК, в недельной они появятся в ближайший понедельник. За более ранние даты ган-шопа, GW и ограблений нет.`,
    "",
    `Также появилась команда **/lcheck period** — активность фракций за любой период (до ${MAX_PERIOD_DAYS} суток), мгновенно, из накопленных данных, без чтения сайта. ` +
      (firstDay ? `Войны, ВЗХ и черный рынок доступны с ${formatDateKey(firstDay)}.` : "Войны, ВЗХ и черный рынок накапливаются с первой проверки."),
  ].join("\n");
}
