// ===================== ФРАКЦИИ ДЛЯ /autosliv =====================
//
// Названия — как в выпадающем списке «Фракция» на сайте (так они и на кнопках). Код нужен для фильтра
// логов фракции, id — это фракция в анализаторе слива (@workspace/log-analyzer).

export interface SiteFaction {
  /** Название как на сайте. */
  name: string;
  /** Значение в списке фракций на сайте. */
  code: string;
  /** Идентификатор фракции в анализаторе. */
  analyzerId: string;
}

export const SITE_FACTIONS: SiteFaction[] = [
  { name: "LSPD", code: "F_LSPD", analyzerId: "LSPD" },
  { name: "LSSD", code: "F_LSSD", analyzerId: "LSSD" },
  { name: "FIB", code: "F_FIB", analyzerId: "FIB" },
  { name: "LS Army", code: "F_LSARMY", analyzerId: "ARMY" },
  { name: "Мэрия ЛС", code: "F_LSCITYHALL", analyzerId: "GOV" },
  { name: "Федеральная Тюрьма", code: "F_PRISON", analyzerId: "SASPA" },
  { name: "Weazel News", code: "F_NEWS", analyzerId: "NEWS" },
  { name: "Medical Services", code: "F_EMS", analyzerId: "EMS" },
  { name: "Los Santos Vagos", code: "F_GANG_VAGOS", analyzerId: "VAGOS" },
  { name: "The Families", code: "F_GANG_GROVE", analyzerId: "FAMILIES" },
  { name: "Marabunta Grande", code: "F_GANG_MARABUNTA", analyzerId: "MARABUNTA" },
  { name: "The Ballas Gang", code: "F_GANG_BALLAS", analyzerId: "BALLAS" },
  { name: "Bloods", code: "F_GANG_BLOODS", analyzerId: "BLOODS" },
  { name: "Итальянская Мафия", code: "F_ITALYMAFIA", analyzerId: "LCN" },
  { name: "Мексиканская Мафия", code: "F_MEXICOMAFIA", analyzerId: "MM" },
  { name: "Армянская Мафия", code: "F_ARMENIAMAFIA", analyzerId: "AM" },
  { name: "Русская Мафия", code: "F_RUSSIANMAFIA", analyzerId: "RM" },
  { name: "Японская Мафия", code: "F_YAKUZA", analyzerId: "YAK" },
];

export function findSiteFaction(code: string): SiteFaction | undefined {
  return SITE_FACTIONS.find((f) => f.code === code);
}
