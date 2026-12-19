// ===================== СОЮЗЫ ФРАКЦИЙ: ОФОРМЛЕНИЕ СООБЩЕНИЯ =====================
//
// Одно embed-сообщение: действующие союзы, союзники на поставках, фракции без союзов и последние изменения.
// Свои фракции (те, что выбраны кнопкой «Фракции») помечены ⭐. Даты союзов выводятся Discord-таймстемпами, поэтому
// «сколько дней» обновляется у читателя сам и ради него сообщение не приходится редактировать.

import { createHash } from "node:crypto";
import { EmbedBuilder } from "discord.js";
import type { AllianceState } from "./alliances.js";

const MAX_CHANGES = 8;
const DESCRIPTION_LIMIT = 4096;
const COLOR = 0x2b87d1;
const MSK_MS = 3 * 3_600_000;

const pad = (n: number): string => String(n).padStart(2, "0");

/** «14.12.2026 21:00» по Москве. */
function fmtMsk(t: number, withYear: boolean): string {
  const d = new Date(t + MSK_MS);
  const date = `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}${withYear ? `.${d.getUTCFullYear()}` : ""}`;
  return `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

const sec = (t: number): number => Math.floor(t / 1000);

export interface EmbedOptions {
  /** Названия своих фракций (с ⭐). */
  own: ReadonlySet<string>;
  /** Все известные фракции: те, у кого нет ни одного союза, попадают в «Без союзов». */
  known: readonly string[];
}

export function buildAllianceEmbed(state: AllianceState, opts: EmbedOptions): EmbedBuilder {
  const star = (name: string): string => (opts.own.has(name) ? `⭐ ${name}` : name);

  // Шрифт в embed не настраивается, но заголовки markdown («##», «###») в описании рисуются крупнее обычного текста.
  // Поэтому всё содержимое лежит в описании, а не в полях (у полей заголовки не поддерживаются).
  const allianceLines = state.alliances.map((a) => `### ${star(a.a)} ⇄ ${star(a.b)}\nс <t:${sec(a.since)}:d> (<t:${sec(a.since)}:R>)`);

  // Выбор на поставках: взаимные пары — одной строкой, односторонние — с пояснением.
  const choice = new Map(state.supply.map((s) => [s.f, s.to]));
  const mutual: string[] = [];
  const oneWay: string[] = [];
  for (const [f, to] of choice) {
    const back = choice.get(to);
    if (back === f) {
      if (f < to) mutual.push(`### ✅ ${star(f)} ⇄ ${star(to)}\nвзаимный выбор`);
    } else {
      const why = back ? `ответный выбор ${to}: ${back}` : "ответного выбора нет";
      oneWay.push(`### ⚠️ ${star(f)} → ${star(to)}\n${why}`);
    }
  }
  const supplyLines = [...mutual.sort(), ...oneWay.sort()];

  const inAlliance = new Set(state.alliances.flatMap((a) => [a.a, a.b]));
  const everyone = [...new Set([...opts.known, ...state.seen])];
  const alone = everyone.filter((n) => !inAlliance.has(n)).sort((x, y) => Number(opts.own.has(y)) - Number(opts.own.has(x)) || x.localeCompare(y, "ru"));

  const changeLines = state.changes
    .slice(-MAX_CHANGES)
    .reverse()
    .map((c) => {
      const when = fmtMsk(c.t, false);
      if (c.k === "on") return `🟢 **${when}** · ${star(c.a)} и ${star(c.b)} — союз заключён`;
      const who = c.by === "admin" ? "администрация" : c.by ? `инициатор: ${c.by}` : "";
      return `🔴 **${when}** · ${star(c.a)} и ${star(c.b)} — союз разорван${who ? ` (${who})` : ""}`;
    });

  const sections = (changes: string[]): string =>
    [
      "## Действующие союзы",
      allianceLines.length ? allianceLines.join("\n") : "Сейчас союзов нет.",
      "## Союзники на поставках",
      supplyLines.length ? supplyLines.join("\n") : "Никто не выбрал союзника на поставках.",
      "## Без союзов",
      `### ${alone.map(star).join(" · ") || "—"}`,
      "## Последние изменения",
      changes.length ? changes.join("\n") : "Пока нет.",
    ].join("\n");

  // Лимит описания embed — 4096 символов: при переполнении убираем самые старые изменения.
  let keep = changeLines.length;
  let description = sections(changeLines);
  while (description.length > DESCRIPTION_LIMIT && keep > 0) description = sections(changeLines.slice(0, --keep));

  return new EmbedBuilder()
    .setTitle("🤝 Союзы фракций")
    .setColor(COLOR)
    .setDescription(description.slice(0, DESCRIPTION_LIMIT))
    .setFooter({ text: state.lastT ? `Последнее изменение: ${fmtMsk(state.lastT, true)} МСК` : "Событий о союзах пока нет" });
}

/** Отпечаток сообщения: если не изменился, сообщение не трогаем. */
export function embedHash(embed: EmbedBuilder): string {
  return createHash("sha1").update(JSON.stringify(embed.toJSON())).digest("hex");
}
