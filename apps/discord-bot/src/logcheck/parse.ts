// ===================== РАЗБОР СТРОК ЛОГА =====================
//
// Нас интересуют четыре вида строк («Действие» в логах фракции):
//   Повышает / Понижает Ник[ID] с … до … с причиной "…"
//   Увольняет Ник[ID] с причиной "…".          («Увольняется по собственному желанию» — без причины, не берём)
//   Устанавливает Имя Фамилия отдел …          (после слова «отдел» идёт название отдела — его и проверяем)
//   Входит на территорию войны за …            (ПВП-мероприятие)
//   вывозит хаммер с территории и получает N материалов …   (ВЗХ: входов нет, считаем число таких строк = вывезенных хаммеров;
//                                                            количество материалов не важно)
//   Разгружает N материалов из оружейного магазина   (Ган-шоп: считаем разгрузки и материалы;
//                                                     «Спас украденную машину…» не берём — это силовики)
//   Закрашивает N граффити и получает M$ за победу в GRAFFITI WAR   (GW: победа фракции, автор SYSTEM)
//   Грабит человека.                                 (ограбления: число строк и уникальные игроки)
//   участвует в захвате черного рынка.         (захват черного рынка, раз в сутки: считаем уникальных участников)

import type { LogRow } from "../warehouse/logsPage.js";

export type ReasonKind = "promotion" | "demotion" | "dismissal" | "department";

export interface ReasonEvent {
  kind: ReasonKind;
  /** Текст причины (для отдела — название отдела). */
  reason: string;
  row: LogRow;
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
// «черного» и «чёрного» — оба написания.
const GUNSHOP_RE = /^Разгружает\s+([\d\s]+?)\s+материалов\s+из\s+оружейного\s+магазина/iu;
const GW_RE = /^Закрашивает\s+(\d+)\s+граффити\s+и\s+получает\s+([\d\s]+?)\s*\$\s+за\s+победу\s+в\s+GRAFFITI\s+WAR/iu;
const ROBBERY_RE = /^Грабит\s+человека/iu;
const toInt = (s: string): number => Number(s.replace(/\D/g, "")) || 0;
const MARKET_RE = /^участвует в захвате ч[её]рного рынка/iu;

export interface ParsedRow {
  reason?: ReasonEvent;
  pvp?: PvpEntry;
  hummer?: boolean;
  market?: { characterId: string };
  gunshop?: { materials: number };
  gw?: { graffiti: number; money: number };
  robbery?: { characterId: string };
}

export function parseRow(row: LogRow): ParsedRow {
  const text = row.text.replace(/\s+/g, " ").trim();

  if (HUMMER_RE.test(text)) return { hummer: true };
  if (MARKET_RE.test(text)) return { market: { characterId: row.characterId || row.character } };

  const gunshop = text.match(GUNSHOP_RE);
  if (gunshop) return { gunshop: { materials: toInt(gunshop[1]) } };
  const gw = text.match(GW_RE);
  if (gw) return { gw: { graffiti: toInt(gw[1]), money: toInt(gw[2]) } };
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
