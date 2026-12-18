// ===================== ТЕКСТ СВОДКИ =====================
//
//   **Сводка за 20.11.2026 с 00:00 по 23:59**
//
//   **Участие в ПВП-мероприятиях (война за ресурсы):**
//   > Bloods ........ 14
//
//   *Действия требующие внимания:*
//   > Bloods: 2
//   ```
//   <строки логов>
//   ```
//   > Families: чисто ✅

import { formatDateKey } from "../activity/time.js";
import type { SupplyKind } from "./parse.js";

export interface Finding {
  /** Строка лога как на сайте («1452 Ник [ID] Bloods Увольняет … 20.11.2026, 21:34:09»). */
  line: string;
  /** Что сработало: «ЛОХ», «КРЫСА (спорное)». */
  marks: string;
  /** Для сортировки по времени. */
  time: number;
}

/** Был ли ВЗХ за сутки: yes — были строки о хаммерах (у наших фракций или в общем логе), unknown — проверить не удалось. */
export type VzhStatus = "yes" | "no" | "unknown";

export interface FactionResult {
  /** Код фракции на сайте (F_GANG_BLOODS…): по нему копится история для недельной сводки. */
  code: string;
  /** Короткое имя для сводки: Bloods, Families, Marabunta. */
  name: string;
  /** Фракцию прочитать не удалось: причина (в канал она не идёт, только пометка «не удалось проверить»). */
  error?: string;
  /** Страницы кончились раньше, чем нашлось начало суток: данные могут быть неполными. */
  incomplete: boolean;
  rowsRead: number;
  pages: number;
  /** ВЗХ: сколько хаммеров фракция вывезла за сутки (число строк «вывозит хаммер…»). */
  hummers: number;
  /** ВЗХ: суммарно материалов за вывезенные хаммеры. */
  hummerMaterials: number;
  /** Захват черного рынка: ID уникальных участников за сутки. */
  market: Set<string>;
  /** АирДроп (захват выпавшего армейского воздушного груза): ID уникальных участников за сутки. */
  airdrop: Set<string>;
  /** Ган-шоп: число разгрузок и суммарно материалов за сутки. */
  gunshop: { unloads: number; materials: number };
  /** Graffiti War: победы фракции, закрашено граффити, получено денег. */
  gw: { wins: number; graffiti: number; money: number };
  /** Ограбления: число строк «Грабит человека» и ID уникальных игроков. */
  robbery: { count: number; players: Set<string> };
  /** Оборона поезда: ID уникальных защитников, доставки украденного груза и ящики в них. */
  train: { players: Set<string>; deliveries: number; crates: number };
  /** Поставки по видам: ID уникальных игроков (участвовали или разгружали), число разгрузок и штук в них. */
  supply: Record<SupplyKind, { players: Set<string>; unloads: number; qty: number }>;
  findings: Finding[];
  /** Событие («война за ресурсы») → ID вошедших персонажей (уникальные). */
  pvp: Map<string, Set<string>>;
  /** Событие → итог фракции из строки SYSTEM: занятое место и полученные материалы. Нет записи — место не заняли. */
  pvpResults: Map<string, { place: number; materials: number }>;
}

const MESSAGE_LIMIT = 1900;
const BLOCK_LIMIT = 1700;
const MAX_LINES_PER_FACTION = 80;
const MAX_LINE_LENGTH = 400;

/** Короткие названия фракций для сводки. */
const SHORT_NAMES: Record<string, string> = {
  F_GANG_BLOODS: "Bloods",
  F_GANG_GROVE: "Families",
  F_GANG_MARABUNTA: "Marabunta",
  F_GANG_BALLAS: "Ballas",
  F_GANG_VAGOS: "Vagos",
};

export function shortFactionName(code: string, fallback: string): string {
  return SHORT_NAMES[code] ?? fallback;
}

export function dotted(name: string, width: number, value: string): string {
  const dots = ".".repeat(Math.max(3, width - name.length));
  return `${name} ${dots} ${value}`;
}

/** Блок ВЗХ: сколько хаммеров вывезла каждая фракция. */
export const HUMMER_TITLE = "ВЗХ — вывезено хаммеров";
/** Блок захвата черного рынка (раз в сутки): сколько игроков участвовало по фракциям. */
export const MARKET_TITLE = "Захват черного рынка — участвовало";

export const GUNSHOP_TITLE = "Ган-шоп — разгрузки";
export const GW_TITLE = "Graffiti War — победы";
export const ROBBERY_TITLE = "Ограбления";
export const AIRDROP_TITLE = "АирДроп — участвовало";
export const TRAIN_TITLE = "Оборона поезда";
export const SUPPLY_TITLES: Record<SupplyKind, string> = {
  mats: "Поставка материалов — участвовало",
  analg: "Поставка анальгетиков — участвовало",
  meds: "Поставка аптек — участвовало",
  other: "Прочие поставки — участвовало",
};

/** Пустые счётчики поезда и поставок для новой фракции. */
export function emptyTrain(): FactionResult["train"] {
  return { players: new Set(), deliveries: 0, crates: 0 };
}
export function emptySupply(): FactionResult["supply"] {
  const one = () => ({ players: new Set<string>(), unloads: 0, qty: 0 });
  return { mats: one(), analg: one(), meds: one(), other: one() };
}

/** Время «14:01» по Москве. */
export function formatMskHm(ms: number): string {
  const d = new Date(ms + 3 * 3_600_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** 5000 → «5 000». */
export const fmtNum = (n: number): string => n.toLocaleString("ru-RU").replace(/\u00a0/g, " ");

/** Блоки ган-шопа, GW и ограблений: показываются, только если хоть у одной фракции есть данные; ⚠️ на нулях не ставим. */
function extraSections(results: FactionResult[]): Record<"airdrop" | "gunshop" | "gw" | "robbery" | "train" | SupplyKind, string | null> {
  const width = Math.max(...results.map((r) => r.name.length)) + 8;
  const block = (title: string, has: (r: FactionResult) => boolean, value: (r: FactionResult) => string): string | null => {
    if (!results.some((r) => !r.error && has(r))) return null;
    const lines = results.map((r) => {
      if (r.error) return `> ${dotted(r.name, width, "⚠️ нет данных")}`;
      return `> ${dotted(r.name, width, value(r))}${r.incomplete ? " ⚠️ данные неполные" : ""}`;
    });
    return [`**${title}:**`, ...lines].join("\n");
  };
  const supply = (kind: SupplyKind) =>
    block(
      SUPPLY_TITLES[kind],
      (r) => r.supply[kind].players.size > 0 || r.supply[kind].unloads > 0,
      (r) => {
        const s = r.supply[kind];
        return s.unloads ? `${s.players.size} (разгрузок: ${s.unloads}, ${fmtNum(s.qty)} шт.)` : String(s.players.size);
      }
    );
  return {
    airdrop: block(AIRDROP_TITLE, (r) => r.airdrop.size > 0, (r) => String(r.airdrop.size)),
    gunshop: block(GUNSHOP_TITLE, (r) => r.gunshop.unloads > 0, (r) => (r.gunshop.unloads ? `${r.gunshop.unloads} (${fmtNum(r.gunshop.materials)} мат.)` : "0")),
    gw: block(GW_TITLE, (r) => r.gw.wins > 0 || r.gw.graffiti > 0, (r) => (r.gw.wins || r.gw.graffiti ? `${r.gw.wins} (${fmtNum(r.gw.graffiti)} граффити, ${fmtNum(r.gw.money)}$)` : "0")),
    robbery: block(ROBBERY_TITLE, (r) => r.robbery.count > 0, (r) => (r.robbery.count ? `${r.robbery.count} (Уникальных грабителей: ${r.robbery.players.size})` : "0")),
    // Один блок: доставки груза (и ящики в них) и уникальные игроки, участвовавшие в обороне.
    train: block(
      TRAIN_TITLE,
      (r) => r.train.players.size > 0 || r.train.deliveries > 0,
      (r) => (r.train.players.size || r.train.deliveries ? `${r.train.deliveries} (${fmtNum(r.train.crates)} ящ) | (игроков: ${r.train.players.size})` : "0")
    ),
    mats: supply("mats"),
    analg: supply("analg"),
    meds: supply("meds"),
    other: supply("other"),
  };
}

/** Вид сводки: идущие сутки (обновляется каждый час) или закрытые сутки в режиме live. Без вида — обычная сводка legacy. */
export type SummaryView = { kind: "live"; updatedMs: number } | { kind: "closed" };

function pvpSections(results: FactionResult[], vzh: VzhStatus, live = false): { main: string[]; market: string | null } {
  const header = (event?: string) => `**ПВП-мероприятия${event ? ` (${event})` : ""} — участвовало:**`;
  const events = [...new Set(results.flatMap((r) => [...r.pvp.keys(), ...r.pvpResults.keys()]))].sort((a, b) => a.localeCompare(b, "ru"));
  const hasHummers = vzh === "yes" || results.some((r) => !r.error && r.hummers > 0);
  const vzhUnknown = !hasHummers && vzh === "unknown";
  const unknownLine = "> ⚠️ не удалось проверить, был ли ВЗХ";
  const hasMarket = results.some((r) => !r.error && r.market.size > 0);
  const width = Math.max(...results.map((r) => r.name.length)) + 8;
  const sections: string[] = [];
  let marketSection: string | null = null;
  // Если ПВП не было, блок не показываем. Исключение — сбой чтения (фракция не прочиталась, ВЗХ не проверен): об этом предупреждаем.
  if (!events.length && !hasHummers) {
    const failed = results.filter((r) => r.error).map((r) => r.name);
    const lines = [...(vzhUnknown ? [unknownLine] : []), ...(failed.length ? [`> ⚠️ нет данных: ${failed.join(", ")}`] : [])];
    if (lines.length) sections.push([header(), ...lines].join("\n"));
  }
  sections.push(...events.map((event) => {
    const lines = results.map((r) => {
      if (r.error) return `> ${dotted(r.name, width, "⚠️ нет данных")}`;
      const count = r.pvp.get(event)?.size ?? 0;
      const res = r.pvpResults.get(event);
      const info = res ? `${res.place} место, ${fmtNum(res.materials)} мат.` : live ? "итога ещё нет" : "место не заняли";
      const tail = r.incomplete ? " ⚠️ данные неполные" : count === 0 && !live ? " ⚠️" : "";
      return `> ${dotted(r.name, width, `${count} (${info})`)}${tail}`;
    });
    return [header(event), ...lines].join("\n");
  }));
  // ВЗХ: входов в логах нет, поэтому показываем число вывезенных хаммеров (вместо «ПВП за сутки не было»).
  if (hasHummers) {
    const lines = results.map((r) => {
      if (r.error) return `> ${dotted(r.name, width, "⚠️ нет данных")}`;
      const tail = r.incomplete ? " ⚠️ данные неполные" : r.hummers === 0 && !live ? " ⚠️" : "";
      const value = r.hummers ? `${r.hummers} (${fmtNum(r.hummerMaterials)} мат.)` : "0";
      return `> ${dotted(r.name, width, value)}${tail}`;
    });
    sections.push([`**${HUMMER_TITLE}:**`, ...lines].join("\n"));
  }
  if (vzhUnknown && events.length) sections.push([`**${HUMMER_TITLE}:**`, unknownLine].join("\n"));
  // Захват черного рынка: уникальные участники по фракциям.
  if (hasMarket) {
    const lines = results.map((r) => {
      if (r.error) return `> ${dotted(r.name, width, "⚠️ нет данных")}`;
      const tail = r.incomplete ? " ⚠️ данные неполные" : r.market.size === 0 && !live ? " ⚠️" : "";
      return `> ${dotted(r.name, width, String(r.market.size))}${tail}`;
    });
    marketSection = [`**${MARKET_TITLE}:**`, ...lines].join("\n");
  }
  return { main: sections, market: marketSection };
}

function safeLine(text: string): string {
  const clean = text.replace(/```/g, "'''").replace(/\s+/g, " ").trim();
  return clean.length > MAX_LINE_LENGTH ? `${clean.slice(0, MAX_LINE_LENGTH - 1)}…` : clean;
}

/** Блок фракции в разделе «требующие внимания»; длинный разбивается на части, каждая — целый блок кода. */
function attentionBlocks(r: FactionResult): string[] {
  if (r.error) return [`> ${r.name}: ⚠️ не удалось проверить`];
  if (!r.findings.length) return [`> ${r.name}: ${r.incomplete ? "⚠️ данные неполные, нарушений в прочитанном нет" : "чисто ✅"}`];

  const sorted = [...r.findings].sort((a, b) => a.time - b.time);
  const lines = sorted.slice(0, MAX_LINES_PER_FACTION).map((f) => `${safeLine(f.line)}  ⟵ ${f.marks}`);
  if (sorted.length > lines.length) lines.push(`… и ещё ${sorted.length - lines.length}`);

  const blocks: string[] = [];
  let current: string[] = [];
  let size = 0;
  const flush = () => {
    if (!current.length) return;
    const head = blocks.length === 0 ? `> ${r.name}: ${r.findings.length}${r.incomplete ? " ⚠️ данные неполные" : ""}` : `> ${r.name} (продолжение)`;
    blocks.push(`${head}\n\`\`\`\n${current.join("\n")}\n\`\`\``);
    current = [];
    size = 0;
  };
  for (const line of lines) {
    if (size + line.length + 1 > BLOCK_LIMIT && current.length) flush();
    current.push(line);
    size += line.length + 1;
  }
  flush();
  return blocks;
}

/** Сообщения сводки за сутки dateKey («2026-11-20»), каждое не длиннее лимита Discord. */
export function buildSummary(dateKey: string, results: FactionResult[], vzh: VzhStatus = "no", view?: SummaryView): string[] {
  const parts: { text: string; sep: string }[] = [];
  const live = view?.kind === "live";
  const title =
    view?.kind === "live"
      ? `**Сводка за ${formatDateKey(dateKey)} с 00:00. Данные обновляются каждый час** (обновлено в ${formatMskHm(view.updatedMs)} МСК)\n> Мероприятия появятся в сводке после своего начала.`
      : view?.kind === "closed"
        ? `**Сводка за ${formatDateKey(dateKey)} с 00:00 по 23:59. День закончен**`
        : `**Сводка за ${formatDateKey(dateKey)} с 00:00 по 23:59**`;
  parts.push({ text: title, sep: "" });
  const pvp = pvpSections(results, vzh, live);
  const ex = extraSections(results);
  // Порядок: ПВП-войны и ВЗХ, АирДроп, черный рынок, поставки, Graffiti War, ган-шоп, затем поезд, ограбления и прочие поставки.
  const ordered = [...pvp.main, ex.airdrop, pvp.market, ex.mats, ex.analg, ex.meds, ex.gw, ex.gunshop, ex.train, ex.robbery, ex.other];
  for (const section of ordered) if (section) parts.push({ text: section, sep: "\n\n" });

  const attention = results.flatMap(attentionBlocks);
  parts.push({ text: `**Действия требующие внимания:**`, sep: "\n\n" });
  for (const block of attention) parts.push({ text: block, sep: "\n" });

  return chunkParts(parts);
}

/** Склеивает части в сообщения не длиннее лимита Discord; часть никогда не рвётся посередине. */
export function chunkParts(parts: { text: string; sep: string }[]): string[] {
  const messages: string[] = [];
  let current = "";
  for (const part of parts) {
    if (current && current.length + part.sep.length + part.text.length > MESSAGE_LIMIT) {
      messages.push(current);
      current = part.text;
    } else current += (current ? part.sep : "") + part.text;
  }
  if (current) messages.push(current);
  return messages;
}
