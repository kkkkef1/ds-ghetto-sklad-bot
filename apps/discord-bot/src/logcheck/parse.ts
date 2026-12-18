// ===================== РАЗБОР СТРОК ЛОГА =====================
//
// Нас интересуют четыре вида строк («Действие» в логах фракции):
//   Повышает / Понижает Ник[ID] с … до … с причиной "…"
//   Увольняет Ник[ID] с причиной "…".          («Увольняется по собственному желанию» — без причины, не берём)
//   Устанавливает Имя Фамилия отдел …          (после слова «отдел» идёт название отдела — его и проверяем)
//   Входит на территорию войны за …            (ПВП-мероприятие)
//   вывозит хаммер с территории и получает N материалов …   (ВЗХ: входов нет, считаем число таких строк = вывезенных хаммеров;
//                                                            материалы из строки суммируем и показываем в скобках)
//   занимает N место и получает M материалов в войне за …   (итог ПВП-войны: автор SYSTEM; место и материалы фракции)
//   Разгружает N материалов из оружейного магазина   (Ган-шоп: считаем разгрузки и материалы;
//                                                     «Спас украденную машину…» не берём — это силовики)
//   Закрашивает N граффити и получает M$ за победу в GRAFFITI WAR   (GW: победа фракции и деньги, автор SYSTEM)
//   Закрашивает граффити банды X                    (GW: каждая такая строка = одно закрашенное граффити)
//   Грабит человека.                                 (ограбления: число строк и уникальные игроки)
//   участвует в захвате черного рынка.         (захват черного рынка, раз в сутки: считаем уникальных участников)
//   Участвует в обороне поезда с военным грузом.            (оборона поезда: уникальные игроки по ID)
//   Доставляет грузовик с украденным из поезда грузом (237 ящ.): …   (вывоз груза с поезда: число доставок и ящиков)
//   Участвует в захвате выпавшего армейского воздушного груза.   (АирДроп: уникальные игроки по ID; «Получает припасы…» не берём)
//   Участвует в поставке анальгетика / материалов / аптек   (поставки: уникальные игроки по ID, по видам)
//   Разгружает поставку аптечек: 750 шт. (EMS25)            (поставки: число разгрузок и штук, по видам)
// Не берём: «Покупает контракт "Ограбление поезда"» и «Заказывает поставку …» (заказ — не участие).

import type { LogRow } from "../warehouse/logsPage.js";

export type ReasonKind = "promotion" | "demotion" | "dismissal" | "department";

export interface ReasonEvent {
  kind: ReasonKind;
  /** Текст причины (для отдела — название отдела). */
  reason: string;
  row: LogRow;
}

/** Виды поставок. Всё, что не материалы, анальгетики и аптечки, попадает в «other». */
export type SupplyKind = "mats" | "analg" | "meds" | "other";
export const SUPPLY_KINDS: SupplyKind[] = ["mats", "analg", "meds", "other"];

/** «анальгетика», «Анальгетиков» → analg; «аптек», «аптечек» → meds; «материалов» → mats. */
export function supplyKindOf(name: string): SupplyKind {
  const t = name.toLowerCase();
  if (t.includes("материал")) return "mats";
  if (t.includes("анальгет")) return "analg";
  if (t.includes("аптек") || t.includes("аптеч")) return "meds";
  return "other";
}

export interface PvpEntry {
  /** «война за ресурсы» */
  event: string;
  characterId: string;
  row: LogRow;
}

const ACTION_RE = /^(Повышает|Понижает|Увольняет)\s/iu;
// Причина в кавычках после «с причиной»; закрывающая кавычка и точка в конце необязательны.
const REASON_RE = /\sс причиной\s+["«“”„](.*?)["»“”]?\s*\.?\s*$/isu;
const DEPARTMENT_RE = /^Устанавливает\s+(.+?)\s+отдел\s+(.*?)\s*\.?\s*$/isu;
const PVP_RE = /^Входит на территорию войны за\s+(.+?)\s*\.?\s*$/iu;

const KIND_BY_WORD: Record<string, ReasonKind> = { повышает: "promotion", понижает: "demotion", увольняет: "dismissal" };

const HUMMER_RE = /^вывозит\s+хаммер/iu;
const HUMMER_MATS_RE = /получает\s+([\d\s]+?)\s+материал/iu;
// «занимает 1 место и получает 7820 материалов в войне за ресурсы.» → место, материалы, «война за ресурсы».
const WAR_RESULT_RE = /^занимает\s+(\d+)\s+место\s+и\s+получает\s+([\d\s]+?)\s+материал\S*\s+в\s+войне\s+за\s+(.+?)\s*\.?\s*$/iu;
// «черного» и «чёрного» — оба написания.
const GUNSHOP_RE = /^Разгружает\s+([\d\s]+?)\s+материалов\s+из\s+оружейного\s+магазина/iu;
// Каждая строка «Закрашивает граффити банды The Ballas Gang» — одно закрашенное граффити (счёт граффити идёт по ним).
const GRAFFITI_RE = /^Закрашивает\s+граффити(?=\s|$)/iu;
const GW_RE = /^Закрашивает\s+(\d+)\s+граффити\s+и\s+получает\s+([\d\s]+?)\s*\$\s+за\s+победу\s+в\s+GRAFFITI\s+WAR/iu;
// «Участвует в захвате выпавшего армейского воздушного груза.» — именно участие человека, а не «Получает припасы…» от SYSTEM.
const AIRDROP_RE = /^Участвует в захвате выпавшего армейского воздушного груза/iu;
const ROBBERY_RE = /^Грабит\s+человека/iu;
const toInt = (s: string): number => Number(s.replace(/\D/g, "")) || 0;
const MARKET_RE = /^участвует в захвате ч[её]рного рынка/iu;
const TRAIN_DEFENSE_RE = /^Участвует в обороне поезда/iu;
// «Доставляет грузовик с украденным из поезда грузом (237 ящ.): Револьвер x4, …» — число ящиков в скобках.
const TRAIN_LOOT_RE = /^Доставляет грузовик с украденным из поезда грузом(?:\s*\(\s*([\d\s]+?)\s*ящ\.?\s*\))?/iu;
const SUPPLY_JOIN_RE = /^Участвует в поставке\s+(.+?)\s*\.?\s*$/iu;
// «Разгружает поставку анальгетиков: 1000 шт. (AM10)»; количество может быть с пробелами («1 000 шт.»).
const SUPPLY_UNLOAD_RE = /^Разгружает поставку\s+(.+?)\s*:\s*([\d\s]+?)\s*шт\.?/iu;

export interface ParsedRow {
  reason?: ReasonEvent;
  pvp?: PvpEntry;
  /** ВЗХ: вывезенный хаммер и сколько материалов он принёс (0, если число в строке не найдено). */
  hummer?: { materials: number };
  /** Итог ПВП-войны для фракции: место и материалы. */
  warResult?: { event: string; place: number; materials: number };
  market?: { characterId: string };
  gunshop?: { materials: number };
  /** Победа в GW: только деньги; граффити считаются отдельно по строкам «Закрашивает граффити банды …». */
  gw?: { money: number };
  /** Одно закрашенное граффити. */
  graffiti?: true;
  robbery?: { characterId: string };
  airdrop?: { characterId: string };
  trainDefense?: { characterId: string };
  trainLoot?: { crates: number };
  /** Участие в поставке (игрок учитывается один раз за сутки по виду поставки). */
  supplyJoin?: { kind: SupplyKind; characterId: string };
  /** Разгрузка поставки: игрок тоже считается участником. */
  supplyUnload?: { kind: SupplyKind; characterId: string; qty: number };
}

export function parseRow(row: LogRow): ParsedRow {
  const text = row.text.replace(/\s+/g, " ").trim();

  if (HUMMER_RE.test(text)) {
    const m = text.match(HUMMER_MATS_RE);
    return { hummer: { materials: m ? toInt(m[1]) : 0 } };
  }
  const war = text.match(WAR_RESULT_RE);
  if (war) return { warResult: { event: `война за ${war[3].trim().toLowerCase()}`, place: Number(war[1]), materials: toInt(war[2]) } };
  if (AIRDROP_RE.test(text)) return { airdrop: { characterId: row.characterId || row.character } };
  if (MARKET_RE.test(text)) return { market: { characterId: row.characterId || row.character } };

  const who = row.characterId || row.character;
  if (TRAIN_DEFENSE_RE.test(text)) return { trainDefense: { characterId: who } };
  const loot = text.match(TRAIN_LOOT_RE);
  if (loot) return { trainLoot: { crates: loot[1] ? toInt(loot[1]) : 0 } };
  const unload = text.match(SUPPLY_UNLOAD_RE);
  if (unload) return { supplyUnload: { kind: supplyKindOf(unload[1]), characterId: who, qty: toInt(unload[2]) } };
  const join = text.match(SUPPLY_JOIN_RE);
  if (join) return { supplyJoin: { kind: supplyKindOf(join[1]), characterId: who } };

  const gunshop = text.match(GUNSHOP_RE);
  if (gunshop) return { gunshop: { materials: toInt(gunshop[1]) } };
  const gw = text.match(GW_RE);
  if (gw) return { gw: { money: toInt(gw[2]) } };
  if (GRAFFITI_RE.test(text)) return { graffiti: true };
  if (ROBBERY_RE.test(text)) return { robbery: { characterId: row.characterId || row.character } };

  const action = text.match(ACTION_RE);
  if (action) {
    const reason = text.match(REASON_RE);
    if (!reason) return {}; // например, увольнение без причины
    return { reason: { kind: KIND_BY_WORD[action[1].toLowerCase()], reason: reason[1].trim(), row } };
  }

  const dept = text.match(DEPARTMENT_RE);
  if (dept) {
    const name = dept[2].trim();
    return name ? { reason: { kind: "department", reason: name, row } } : {};
  }

  const pvp = text.match(PVP_RE);
  if (pvp) return { pvp: { event: `война за ${pvp[1].trim().toLowerCase()}`, characterId: row.characterId || row.character, row } };

  return {};
}
