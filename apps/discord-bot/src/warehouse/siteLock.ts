// ===================== ОЧЕРЕДЬ НА ДОСТУП К САЙТУ =====================
//
// Склад, твинки, проверка логов и /autosliv заходят на gta5rp.com одним аккаунтом и одним профилем
// браузера (куки общие, чтобы не вводить код Google Authenticator дважды). Два браузера на одном
// профиле работать не могут, поэтому доступ к сайту строго по очереди: что уже работает —
// доделывается до конца, второе ждёт и стартует сразу после него.
//
// Очередь честная (кто раньше встал, тот раньше пошёл). Долгое задание (/autosliv) само уступает
// место: между страницами оно смотрит, не ждёт ли кто-то другой, и если ждёт — отпускает сайт,
// а потом встаёт в очередь заново и продолжает с того же места.

let tail: Promise<void> = Promise.resolve();
let holder: string | null = null;
let holderSince = 0;
const waiting: string[] = [];

/** Сколько обычно занимает работа, если истории ещё нет (минуты). */
const DEFAULT_MINUTES: Record<string, number> = { склад: 5, твинки: 10, логи: 10, autosliv: 25 };
const FALLBACK_MINUTES = 8;
const HISTORY_SIZE = 5;
const history = new Map<string, number[]>();

export function withSiteLock<T>(label: string, fn: () => Promise<T>): Promise<T> {
  waiting.push(label);
  const run = tail.then(async () => {
    waiting.splice(waiting.indexOf(label), 1);
    holder = label;
    holderSince = Date.now();
    try {
      return await fn();
    } finally {
      recordDuration(label, Date.now() - holderSince);
      holder = null;
    }
  });
  // Очередь не должна ломаться из-за ошибки предыдущего задания.
  tail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function recordDuration(label: string, ms: number): void {
  // Совсем короткие «заходы» (отказ по ошибке, уступка очереди) средних значений не портят.
  if (ms < 20_000) return;
  const list = history.get(label) ?? [];
  list.push(ms);
  if (list.length > HISTORY_SIZE) list.shift();
  history.set(label, list);
}

/** Типичная длительность работы с таким названием, мс: среднее по последним запускам или значение по умолчанию. */
export function typicalDurationMs(label: string): number {
  const list = history.get(label);
  if (list?.length) return list.reduce((a, b) => a + b, 0) / list.length;
  return (DEFAULT_MINUTES[label] ?? FALLBACK_MINUTES) * 60_000;
}

/** Кто сейчас на сайте и кто ждёт. */
export function siteLockInfo(): { holder: string | null; waiting: string[] } {
  return { holder, waiting: [...waiting] };
}

/**
 * Примерное время ожидания для нового задания: остаток текущей работы плюс всё, что уже стоит в очереди.
 * 0 — сайт свободен.
 */
export function estimateWaitMs(): number {
  if (!holder && !waiting.length) return 0;
  let total = 0;
  if (holder) total += Math.max(60_000, typicalDurationMs(holder) - (Date.now() - holderSince));
  for (const label of waiting) total += typicalDurationMs(label);
  return total;
}

/** Кто стоит в очереди, кроме заданий с указанным названием (задачам /autosliv друг другу уступать незачем). */
export function othersWaiting(ownLabel: string): string[] {
  return waiting.filter((l) => l !== ownLabel);
}
