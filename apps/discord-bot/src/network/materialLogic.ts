// ===================== ЗАПРОС МАТЕРИАЛОВ: ЛОГИКА (без Discord) =====================

/** Доля «себе», %. Общая для всех фракций (текст сообщения тоже один). */
export const SELF_PERCENT = 40;

export const DEFAULT_MATERIAL_TEXT = [
  "# 📦 Запрос материалов",
  "",
  "**Распределение выигрыша**",
  `> 🔹 **${SELF_PERCENT}%** — себе`,
  `> 🔸 **${100 - SELF_PERCENT}%** — на фракцию`,
  "",
  "**Правила**",
  "- Если берёте больше, чем указано в запросе, запросы закрываются.",
  "- Перекладывает только человек, указанный в запросе.",
  "- Всё должно попадать на организацию, указанную в запросе.",
  "- Брать предметы можно только после одобрения следящей администрации.",
  "- Склад должен быть в адекватном состоянии.",
  "",
  "-# Нажмите кнопку ниже и заполните форму.",
].join("\n");

/** Лимит текста сообщения в Discord — 2000, оставляем запас. */
export const MATERIAL_TEXT_MAX = 1900;

/** «Общий выигрыш»: только число (10000, 12500). Пробелы между цифрами допускаем, всё остальное — ошибка. */
export function parseTotal(raw: string): number | null {
  const t = raw.trim().replace(/[\s ]/g, "");
  if (!/^\d{1,9}$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/** Доля себе: целое число, округление вниз. Целочисленная арифметика, без ошибок float. */
export const shareOf = (total: number): number => Math.floor((total * SELF_PERCENT) / 100);

export type RequestStatus = "pending" | "approved" | "denied";

export interface MaterialRequest {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  threadId: string | null;
  authorId: string;
  nick: string;
  org: string;
  item: string;
  total: number;
  share: number;
  status: RequestStatus;
  decidedBy: string | null;
  reason: string | null;
  createdAt: number;
}

export const COLORS = { pending: 0xf1c40f, approved: 0x2ecc71, denied: 0xe74c3c } as const;

export const threadTitle = (r: Pick<MaterialRequest, "nick" | "item">, status: RequestStatus): string =>
  `${status === "approved" ? "✅ " : status === "denied" ? "❌ " : ""}Запрос: ${r.nick} — ${r.item}`.slice(0, 100);

export const threadIntro = (authorId: string): string =>
  `<@${authorId}>, прикрепите в эту ветку скриншоты:\n1. Выигрыш с мероприятия;\n2. Склад фракции на момент запроса (сделанный сейчас).`;

export const approvedText = (authorId: string): string => `<@${authorId}> Запрос одобрен. Обязательно укажите время начала и завершения перегрузки.`;
export const deniedText = (authorId: string, reason: string): string => `<@${authorId}> Запрос отклонён. Причина: ${reason}`;
