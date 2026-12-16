// ===================== ПРАВИЛО НИКА КАПТЕРА =====================
//
// Форма: «Имя_Фамилия [номер паспорта]». Допустимо любое оформление:
//   Имя_Фамилия [123]   Имя Фамилия 123   Имя Фамилия / 123   Имя_Фамилия (123)
// Обязательно: ровно два слова (имя и фамилия, через пробел или «_») и номер паспорта в конце, от 1 до 7 цифр.
// Приписка вроде «cpt» не допускается, но это «некритично» (soft): ник по форме верен, лишнее слово нужно убрать.
// Чистая функция без зависимостей: разбор ника, не обращение к Discord.

export type NickProblem =
  | "empty" // нет серверного ника (виден только имя пользователя)
  | "no_number" // нет номера паспорта (1–7 цифр в конце)
  | "bad_name"; // не два слова имени и фамилии

export type NickVerdict =
  | { ok: true; soft: boolean; /** Что найдено в нике: имя, фамилия, номер. */ name: string; number: string }
  | { ok: false; problem: NickProblem; text: string };

/** Приписки каптера: «cpt», «capt», «кпт»… Регистр не важен. */
const TAG_RE = /^(?:cpt|capt|captain|capture|kpt|cap|кпт|капт|каптер|каптёр|кэпт)\.?$/iu;
/** Слово имени или фамилии: буквы (латиница, кириллица), внутри допустимы дефис и апостроф; минимум 2 символа. */
const WORD_RE = /^\p{L}[\p{L}'’-]+$/u;
/** Номер паспорта в конце: от 1 до 7 цифр, перед ними не цифра (иначе число длиннее 7 цифр). */
const NUMBER_TAIL_RE = /(?<!\d)(\d{1,7})[\s\]\)\}]*$/u;
/** Оформление вокруг имени: скобки, косые, двоеточие, №, # (дефис внутри слова остаётся: «Мэри-Энн»). */
const DECOR_RE = /[[\](){}/\\|:;,#№]+/gu;
const EDGE_RE = /^[\s\-–—.]+|[\s\-–—.]+$/gu;

/** Проверяет серверный ник (member.nickname на фракционном сервере). null или пусто — ника нет, виден только username. */
export function checkNick(nick: string | null | undefined): NickVerdict {
  const raw = (nick ?? "").trim();
  if (!raw) {
    return { ok: false, problem: "empty", text: "нет ника по форме: на сервере стоит имя пользователя Discord" };
  }
  const m = raw.match(NUMBER_TAIL_RE);
  if (!m || m.index === undefined) {
    return { ok: false, problem: "no_number", text: "нет номера паспорта (от 1 до 7 цифр в конце ника)" };
  }
  const number = m[1];
  const namePart = raw.slice(0, m.index).replace(DECOR_RE, " ").replace(EDGE_RE, "").trim();
  // Одиночные знаки («Иван - Петров») за слова не считаем.
  const words = namePart.split(/[\s_]+/u).filter((w) => /\p{L}/u.test(w));
  const kept = words.filter((w) => !TAG_RE.test(w));
  const soft = kept.length !== words.length;
  if (kept.length !== 2 || !kept.every((w) => WORD_RE.test(w))) {
    return { ok: false, problem: "bad_name", text: "ник должен состоять ровно из двух слов: Имя Фамилия (или Имя_Фамилия)" };
  }
  return { ok: true, soft, name: kept.join("_"), number };
}

/**
 * Что можно вытащить из ника, даже если он не по форме: номер в конце (1–7 цифр) и слова имени
 * (без приписок вроде «cpt»). Нужен для поиска игрока в логах («Сменить принудительно»).
 */
export function nickHints(nick: string | null | undefined): { number: string | null; words: string[] } {
  const raw = (nick ?? "").trim();
  if (!raw) return { number: null, words: [] };
  const m = raw.match(NUMBER_TAIL_RE);
  const number = m?.[1] ?? null;
  const namePart = (m && m.index !== undefined ? raw.slice(0, m.index) : raw).replace(DECOR_RE, " ").replace(EDGE_RE, "").trim();
  const words = namePart.split(/[\s_]+/u).filter((w) => /\p{L}/u.test(w) && !TAG_RE.test(w) && WORD_RE.test(w));
  return { number, words };
}

/** Текст для сообщения о нарушении (используется в панели и в предупреждении игроку). */
export const NICK_FORM = "Имя_Фамилия [номер паспорта]";
