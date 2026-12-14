// ===================== ОБЩИЕ ФУНКЦИИ ПРОВЕРКИ СКЛАДА ДЛЯ КОМАНД И ПАНЕЛИ =====================
//
// Тексты и разбор ввода, которыми пользуются и команда /sklad, и панель настроек (panel/sklad.ts).

import { formatDateTime, parseTime } from "../activity/time.js";
import { formatSchedule } from "./periods.js";
import { BUILD_ID } from "./runner.js";
import { getFactions, getRules, getSettings, type Rule } from "./store.js";

export const FORCE_MAX_HOURS = 24;
export const FORCE_MIN_MS = 2 * 60_000;
export const DATE_CHECK_MAX_HOURS = 72;

export const ID_PATTERN = /^\d{1,12}$/;
export const RULE_ID_PATTERN = /^[a-z0-9_-]{2,24}$/;

export function describeRule(r: Rule): string {
  const burst = r.burstCount > 0 ? `, всплеск ${r.burstCount} за ${r.burstMinutes} мин` : ", всплеск выкл.";
  const limit = r.limit > 0 ? `лимит ${r.limit}` : "лимит выкл.";
  if (r.kind === "kit") return `• \`${r.id}\` — ${r.label} (набор): ${limit} выдач${burst}; ищет: ${r.match.join(", ")}`;
  return `• \`${r.id}\` — ${r.label}: ${limit}${burst}; ищет: ${r.match.join(", ")}`;
}

/** «0 6 12 18», «02:00, 14:30» → минуты от начала суток; null, если что-то не распознано. */
export function parseScheduleInput(input: string): number[] | null {
  const tokens = input.split(/[\s,;]+/).filter(Boolean);
  if (!tokens.length) return null;
  const result = new Set<number>();
  for (const token of tokens) {
    const t = /^\d{1,2}$/.test(token) ? parseTime(`${token}:00`) : parseTime(token);
    if (!t) return null;
    const [h, m] = t.split(":").map(Number);
    result.add(h * 60 + m);
  }
  return [...result].sort((a, b) => a - b);
}

export function renderStatus(): string {
  const s = getSettings();
  const lines = [
    `**Автопроверка:** ${s.enabled ? "включена" : "выключена (включить: /sklad → «Включить»)"}`,
    `**Проверено до:** ${s.lastCheckedUntilMs ? `${formatDateTime(s.lastCheckedUntilMs)} МСК` : "нет данных (/sklad → «Проверить сейчас» проверит с начала последнего периода)"}`,
    `**Канал отчётов:** ${s.channelId ? `<#${s.channelId}>` : "не задан (/sklad → «Канал и расписание») — без него автопроверка не запускается"}`,
    `**Фракции:** ${getFactions().map((f) => f.name).join(", ") || "нет"} (менять: /sklad → «Фракции»)`,
    `**Возвраты вычитаются:** ${s.netReturns ? "да" : "нет"}`,
    `**Вид отчёта:** ${s.detailedReport ? "подробный" : "короткий (/sklad → «Подсчёт и отчёт» — переключить)"}`,
    `**Перезарядка наборов:** ${s.kitCooldownCheck ? `проверка включена, порог ${s.kitCooldownViolations}` : "проверка выключена"}`,
    `**Исключений:** ${s.exclusions.length}`,
    `**Сборка:** ${BUILD_ID}`,
    `**Расписание:** ${formatSchedule(s.scheduleMinutes)} МСК (запуск через ~2 минуты после конца периода; менять: /sklad → «Канал и расписание»)`,
    "",
    "**Пороги за период:**",
    ...getRules().map(describeRule),
  ];
  if (s.lastRunSummary) {
    lines.push("", `**Последняя проверка** (${s.lastRunSummary.ok ? "успешно" : "с ошибками"}):`, s.lastRunSummary.text);
  }
  return lines.join("\n").slice(0, 1990);
}

