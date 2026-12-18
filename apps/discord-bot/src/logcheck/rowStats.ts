// ===================== НАКОПЛЕНИЕ СЧЁТЧИКОВ ПО СТРОКАМ ЛОГА =====================
//
// Общий для обоих режимов (чтение по фракциям и чтение из файла общего лога): пустой результат
// фракции и «добавить в него одну разобранную строку».

import { parseSiteTime } from "../warehouse/actions.js";
import type { LogRow } from "../warehouse/logsPage.js";
import type { ParsedRow } from "./parse.js";
import { emptySupply, emptyTrain, type FactionResult, type Finding } from "./report.js";
import type { WordMatcher } from "./words.js";

export function newFactionResult(code: string, name: string): FactionResult {
  return {
    code,
    name,
    incomplete: false,
    rowsRead: 0,
    pages: 0,
    hummers: 0,
    hummerMaterials: 0,
    market: new Set(),
    airdrop: new Set(),
    gunshop: { unloads: 0, materials: 0 },
    gw: { wins: 0, graffiti: 0, money: 0 },
    robbery: { count: 0, players: new Set() },
    train: emptyTrain(),
    supply: emptySupply(),
    findings: [],
    pvp: new Map(),
    pvpResults: new Map(),
  };
}

/** Добавляет в результат фракции одну строку лога, уже разобранную parseRow. */
export function applyRow(result: FactionResult, row: LogRow, parsed: ParsedRow, matcher: WordMatcher): void {
  const { reason, pvp, hummer, market, airdrop, gunshop, gw, graffiti, robbery, trainDefense, trainLoot, supplyJoin, supplyUnload, warResult } = parsed;
  if (hummer) {
    result.hummers++;
    result.hummerMaterials += hummer.materials;
  }
  if (warResult) {
    const prev = result.pvpResults.get(warResult.event);
    result.pvpResults.set(warResult.event, { place: prev?.place ?? warResult.place, materials: (prev?.materials ?? 0) + warResult.materials });
  }
  if (gunshop) {
    result.gunshop.unloads++;
    result.gunshop.materials += gunshop.materials;
  }
  if (gw) {
    result.gw.wins++;
    result.gw.money += gw.money;
  }
  if (graffiti) result.gw.graffiti++;
  if (robbery) {
    result.robbery.count++;
    result.robbery.players.add(robbery.characterId);
  }
  if (market) result.market.add(market.characterId);
  if (airdrop) result.airdrop.add(airdrop.characterId);
  if (trainDefense) result.train.players.add(trainDefense.characterId);
  if (trainLoot) {
    result.train.deliveries++;
    result.train.crates += trainLoot.crates;
  }
  if (supplyJoin) result.supply[supplyJoin.kind].players.add(supplyJoin.characterId);
  if (supplyUnload) {
    const sup = result.supply[supplyUnload.kind];
    sup.unloads++;
    sup.qty += supplyUnload.qty;
    sup.players.add(supplyUnload.characterId); // разгружающий тоже участник поставки
  }
  if (pvp) {
    const set = result.pvp.get(pvp.event) ?? new Set<string>();
    set.add(pvp.characterId);
    result.pvp.set(pvp.event, set);
  }
  if (reason) {
    const matches = matcher.find(reason.reason);
    if (matches.length) {
      const hard = matches.filter((m) => m.level === "hard").map((m) => m.label.replace(/^=/, "").replace(/\*$/, ""));
      const soft = matches.filter((m) => m.level === "soft").map((m) => `${m.label.replace(/^=/, "").replace(/\*$/, "")} (спорное)`);
      const finding: Finding = {
        line: [row.id, row.character, row.faction, row.text, row.time].join(" "),
        marks: [...hard, ...soft].join(", "),
        time: parseSiteTime(row.time),
      };
      result.findings.push(finding);
    }
  }
}
