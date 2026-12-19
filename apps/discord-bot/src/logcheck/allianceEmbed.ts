// ===================== СОЮЗЫ ФРАКЦИЙ: ОФОРМЛЕНИЕ СООБЩЕНИЯ =====================
//
// Одно embed-сообщение: действующие союзы, союзники на поставках, фракции без союзов и последние изменения.
// Свои фракции (те, что выбраны кнопкой «Фракции») помечены ⭐. Даты союзов выводятся Discord-таймстемпами, поэтому
// «сколько дней» обновляется у читателя сам и ради него сообщение не приходится редактировать.

import { createHash } from "node:crypto";
import { EmbedBuilder } from "discord.js";
import type { AllianceState } from "./alliances.js";

const MAX_CHANGES = 8;
const FIELD_LIMIT = 1024;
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

/** Склеивает строки в значение поля, не превышая лимит Discord (последняя строка заменяется на «…»). */
function fit(lines: string[]): string {
  const out: string[] = [];
  let len = 0;
  for (const line of lines) {
    if (len + line.length + 1 > FIELD_LIMIT - 4) {
      out.push("…");
      break;
    }
    out.push(line);
    len += line.length + 1;
  }
  return out.join("\n") || "—";
}

export interface EmbedOptions {
  /** Названия своих фракций (с ⭐). */
  own: ReadonlySet<string>;
  /** Все известные фракции: те, у кого нет ни одного союза, попадают в «Без союзов». */
  known: readonly string[];
}

export function buildAllianceEmbed(state: AllianceState, opts: EmbedOptions): EmbedBuilder {
  const star = (name: string): string => (opts.own.has(name) ? `⭐ ${name}` : name);

  const allianceLines = state.alliances.map((a) => `**${star(a.a)} ⇄ ${star(a.b)}**\n└ с <t:${sec(a.since)}:d> (<t:${sec(a.since)}:R>)`);

  // Выбор на поставках: взаимные пары — одной строкой, односторонние — с пояснением.
  const choice = new Map(state.supply.map((s) => [s.f, s.to]));
  const supplyLines: string[] = [];
  const mutual: string[] = [];
  const oneWay: string[] = [];
  for (const [f, to] of choice) {
    const back = choice.get(to);
    if (back === f) {
      if (f < to) mutual.push(`✅ ${star(f)} ⇄ ${star(to)} — взаимно`);
    } else {
      const why = back ? `ответный выбор ${to}: ${back}` : "ответного выбора нет";
      oneWay.push(`⚠️ ${star(f)} → ${star(to)} · ${why}`);
    }
  }
  supplyLines.push(...mutual.sort(), ...oneWay.sort());

  const inAlliance = new Set(state.alliances.flatMap((a) => [a.a, a.b]));
  const everyone = [...new Set([...opts.known, ...state.seen])];
  const alone = everyone.filter((n) => !inAlliance.has(n)).sort((x, y) => Number(opts.own.has(y)) - Number(opts.own.has(x)) || x.localeCompare(y, "ru"));

  const changeLines = state.changes
    .slice(-MAX_CHANGES)
    .reverse()
    .map((c) => {
      const when = fmtMsk(c.t, false);
      if (c.k === "on") return `🟢 ${when} · ${star(c.a)} ⇄ ${star(c.b)} — союз заключён`;
      const who = c.by === "admin" ? "администрация" : c.by ? `инициатор: ${c.by}` : "";
      return `🔴 ${when} · ${star(c.a)} ✖ ${star(c.b)} — союз разорван${who ? ` (${who})` : ""}`;
    });

  const embed = new EmbedBuilder()
    .setTitle("🤝 Союзы фракций")
    .setColor(COLOR)
    .addFields(
      { name: "Действующие союзы", value: fit(allianceLines.length ? allianceLines : ["Сейчас союзов нет."]) },
      { name: "Союзники на поставках", value: fit(supplyLines.length ? supplyLines : ["Никто не выбрал союзника на поставках."]) },
      { name: "Без союзов", value: fit([alone.map(star).join(" · ") || "—"]) },
      { name: "Последние изменения", value: fit(changeLines.length ? changeLines : ["Пока нет."]) }
    )
    .setFooter({ text: state.lastT ? `Последнее изменение: ${fmtMsk(state.lastT, true)} МСК` : "Событий о союзах пока нет" });
  return embed;
}

/** Отпечаток сообщения: если не изменился, сообщение не трогаем. */
export function embedHash(embed: EmbedBuilder): string {
  return createHash("sha1").update(JSON.stringify(embed.toJSON())).digest("hex");
}
