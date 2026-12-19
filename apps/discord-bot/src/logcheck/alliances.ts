// ===================== СОЮЗЫ ФРАКЦИЙ: РАЗБОР ЛОГОВ И ПОДСЧЁТ СОСТОЯНИЯ =====================
//
// Союзы видны в общем логе фракций. Каждое событие пишется парой строк (по одной в логе каждой стороны):
//   • «Заключает союз с X»               — союз между владельцем строки и X;
//   • «Разрывает союз с X»               — владелец строки разорвал союз с X (инициатор — он);
//   • «X разрывает союз с фракцией»      — то же в логе второй стороны (инициатор — X);
//   • «Администратор разрывает союз с X» — разрыв администрацией, строка только у одной стороны;
//   • «Выбирает союзом на поставках X»   — выбор союзника на поставках (один на фракцию, новый заменяет старый);
//   • «Снимает союз на поставках»        — выбор снят.
// Дубли (две строки одного события) склеиваются по ключу «тип + пара + время». Состояние считается с нуля по всем
// событиям по порядку времени. Выбор на поставках сбрасывается разрывом союза с выбранной фракцией: отдельной строки
// об этом в логе нет. Модуль чистый (без Discord и диска), чтобы его можно было проверять отдельно.

export type AllianceKind = "on" | "off" | "sup" | "unsup";

export interface AllianceEvent {
  k: AllianceKind;
  /** Время события, мс UTC. */
  t: number;
  /** on/off: первая фракция пары (по алфавиту); sup/unsup: фракция, которая выбирает. */
  a: string;
  /** on/off: вторая фракция пары; sup: выбранная фракция. */
  b?: string;
  /** off: кто разорвал — название фракции или «admin». */
  by?: string;
}

const MSK_MS = 3 * 3_600_000;

/** «14.12.2026, 21:00:59» (время по Москве, как на сайте) → мс UTC; NaN, если не разобрать. */
export function parseLogTime(s: string): number {
  const m = s.trim().match(/^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return NaN;
  return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])) - MSK_MS;
}

const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
const pair = (x: string, y: string): [string, string] => (x <= y ? [x, y] : [y, x]);

const RE_ON = /^Заключает союз с (.+)$/i;
const RE_OFF_SELF = /^Разрывает союз с (.+)$/i;
const RE_OFF_OTHER = /^(.+) разрывает союз с фракцией$/i;
const RE_OFF_ADMIN = /^Администратор разрывает союз с (.+)$/i;
const RE_SUP = /^Выбирает союзом на поставках (.+)$/i;
const RE_UNSUP = /^Снимает союз на поставках$/i;

/** Одна строка лога → событие или null (строка не про союзы). faction — название фракции-владельца строки. */
export function parseAllianceRow(faction: string, text: string, time: string): AllianceEvent | null {
  const f = clean(faction);
  const s = clean(text);
  const t = parseLogTime(time);
  if (!f || !Number.isFinite(t)) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(RE_ON))) return { k: "on", t, a: pair(f, clean(m[1]))[0], b: pair(f, clean(m[1]))[1] };
  if ((m = s.match(RE_OFF_ADMIN))) return { k: "off", t, a: pair(f, clean(m[1]))[0], b: pair(f, clean(m[1]))[1], by: "admin" };
  if ((m = s.match(RE_OFF_SELF))) return { k: "off", t, a: pair(f, clean(m[1]))[0], b: pair(f, clean(m[1]))[1], by: f };
  if ((m = s.match(RE_OFF_OTHER))) return { k: "off", t, a: pair(f, clean(m[1]))[0], b: pair(f, clean(m[1]))[1], by: clean(m[1]) };
  if ((m = s.match(RE_SUP))) return { k: "sup", t, a: f, b: clean(m[1]) };
  if (RE_UNSUP.test(s)) return { k: "unsup", t, a: f };
  return null;
}

/** Ключ для склейки дублей (две строки одного события дают один ключ). */
export const eventKey = (e: AllianceEvent): string => `${e.k}|${e.a}|${e.b ?? ""}|${e.t}`;

export interface PairChange {
  k: "on" | "off";
  t: number;
  a: string;
  b: string;
  by?: string;
}

export interface AllianceState {
  /** Действующие союзы: пары (a < b) и время заключения. */
  alliances: { a: string; b: string; since: number }[];
  /** Выбор союзника на поставках: фракция → выбранная. */
  supply: { f: string; to: string; since: number }[];
  /** Все заключения и разрывы по порядку времени. */
  changes: PairChange[];
  /** Время последнего события любого вида (0 — событий нет). */
  lastT: number;
  /** Все фракции, встретившиеся в событиях. */
  seen: string[];
}

export function computeState(events: AllianceEvent[]): AllianceState {
  const sorted = [...events].sort((x, y) => x.t - y.t); // сортировка устойчивая: при равном времени порядок добавления
  const active = new Map<string, { a: string; b: string; since: number }>();
  const supply = new Map<string, { f: string; to: string; since: number }>();
  const changes: PairChange[] = [];
  const seen = new Set<string>();
  let lastT = 0;
  for (const e of sorted) {
    lastT = Math.max(lastT, e.t);
    seen.add(e.a);
    if (e.b) seen.add(e.b);
    const key = `${e.a}|${e.b ?? ""}`;
    if (e.k === "on") {
      if (!active.has(key)) active.set(key, { a: e.a, b: e.b!, since: e.t });
      changes.push({ k: "on", t: e.t, a: e.a, b: e.b! });
    } else if (e.k === "off") {
      active.delete(key);
      for (const [f, s] of supply) if ((f === e.a && s.to === e.b) || (f === e.b && s.to === e.a)) supply.delete(f);
      changes.push({ k: "off", t: e.t, a: e.a, b: e.b!, by: e.by });
    } else if (e.k === "sup") {
      supply.set(e.a, { f: e.a, to: e.b!, since: e.t });
    } else {
      supply.delete(e.a);
    }
  }
  return {
    alliances: [...active.values()].sort((x, y) => x.since - y.since),
    supply: [...supply.values()],
    changes,
    lastT,
    seen: [...seen],
  };
}
