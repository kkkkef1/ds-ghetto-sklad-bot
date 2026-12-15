// ===================== НЕДЕЛЬНОЕ НАПОМИНАНИЕ «НАЗНАЧЬТЕ СОБРАНИЯ»: ЛОГИКА (без Discord) =====================
//
// В пятницу в 12:00 МСК в канал «Активити МП» уходит напоминание: каждой активной фракции нужно назначить собрание
// (обычно на субботу или воскресенье). Активные фракции — из /sklad «Фракции».
// Роль собрания фракции — первая из её ролей в /network (Управляющий › Фракции и роли); сервер фракции для этого
// привязывать не обязательно. Это именно напоминание: само собрание может быть когда угодно. Фракция считается
// назначенной, если есть неотменённое собрание с её ролью, которое начинается не раньше пятницы 00:00 этой недели.

import { getFactions } from "../warehouse/store.js";
import { factionRoleIds } from "../network/store.js";
import { listOccurrences, type Occurrence } from "./store.js";
import { WEEKDAY_SHORT, addDaysToKey, formatDateTime, mskDateKey, mskToUtcMs, weekdayOfKey } from "./time.js";

export const REMINDER_HOUR = 12;

export interface WeekInfo {
  /** Понедельник текущей недели, «ГГГГ-ММ-ДД». */
  monday: string;
  friday: string;
  saturday: string;
  sunday: string;
  /** Начало окна назначения: пятница 00:00 МСК. */
  windowStart: number;
}

export function weekInfo(nowMs: number): WeekInfo {
  const today = mskDateKey(nowMs);
  const monday = addDaysToKey(today, -((weekdayOfKey(today) + 6) % 7));
  return {
    monday,
    friday: addDaysToKey(monday, 4),
    saturday: addDaysToKey(monday, 5),
    sunday: addDaysToKey(monday, 6),
    windowStart: mskToUtcMs(addDaysToKey(monday, 4), "00:00"),
  };
}

/** Пора ли показывать напоминание: пятница с 12:00 МСК, суббота, воскресенье. */
export function reminderTime(nowMs: number): boolean {
  const key = mskDateKey(nowMs);
  const wd = weekdayOfKey(key);
  if (wd === 6 || wd === 0) return true;
  return wd === 5 && nowMs >= mskToUtcMs(key, `${String(REMINDER_HOUR).padStart(2, "0")}:00`);
}

export type RowState =
  | { kind: "set"; code: string; name: string; roleId: string; startAt: number }
  | { kind: "todo"; code: string; name: string; roleId: string }
  | { kind: "norole"; code: string; name: string };

export function factionRows(hubGuildId: string, nowMs: number, occurrences: Occurrence[] = listOccurrences()): RowState[] {
  const w = weekInfo(nowMs);
  return getFactions().map((f): RowState => {
    const roles = factionRoleIds(hubGuildId, f.code);
    if (!roles.length) return { kind: "norole", code: f.code, name: f.name };
    const found = occurrences
      .filter((o) => o.kind === "meeting" && o.guildId === hubGuildId && !o.canceled && o.pingRoleId && roles.includes(o.pingRoleId) && o.startAt >= w.windowStart)
      .sort((a, b) => a.startAt - b.startAt)[0];
    return found ? { kind: "set", code: f.code, name: f.name, roleId: roles[0], startAt: found.startAt } : { kind: "todo", code: f.code, name: f.name, roleId: roles[0] };
  });
}

export const todoRows = (rows: RowState[]): Extract<RowState, { kind: "todo" }>[] => rows.filter((r): r is Extract<RowState, { kind: "todo" }> => r.kind === "todo");

export function renderReminder(rows: RowState[], pingRoleIds: string[], complete: boolean): string {
  const dayLabel = (ms: number): string => `${WEEKDAY_SHORT[weekdayOfKey(mskDateKey(ms))]} ${formatDateTime(ms)}`;
  const lines = [
    complete || !pingRoleIds.length ? "" : pingRoleIds.map((id) => `<@&${id}>`).join(" "),
    complete ? "✅ **Собрания назначены.**" : "📅 **Назначьте собрания на эту неделю.** Обычно суббота или воскресенье.",
    "",
    ...rows.map((r) =>
      r.kind === "set" ? `✅ **${r.name}** — ${dayLabel(r.startAt)} МСК`
      : r.kind === "todo" ? `⬜ **${r.name}** — не назначено`
      : `⚠️ **${r.name}** — у фракции не задана роль в /network, кнопка недоступна`
    ),
    ...(complete ? [] : ["", "Нажмите кнопку фракции и укажите дату и время по МСК. Можно и командой `/snew`. Когда всё назначено, здесь останутся фракции и время собраний."]),
  ];
  return lines.filter((l, i) => l !== "" || i > 0).join("\n");
}
