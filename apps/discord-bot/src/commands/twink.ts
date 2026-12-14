// ===================== /twink — ПРОВЕРКА ТВИНКОВ ФРАКЦИЙ =====================
//
// Настройки и ручное управление автопроверкой твинков. Доступ — как у /sklad:
// создатель и модераторы, на любом сервере, где есть бот. Канал результатов можно указать
// на любом сервере, где есть бот (по ID/ссылке). Список проверяемых фракций общий со
// складом (/sklad → «Фракции»).

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { parseTime } from "../activity/time.js";
import { openPanel } from "../panel/core.js";
import { parseIds } from "../activity/util.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { siteLockInfo } from "../warehouse/siteLock.js";
import { getFactions, KNOWN_FACTIONS } from "../warehouse/store.js";
import { describeRun, ownerId, resumeRun, startRun, stopRun } from "../twink/checker.js";
import { nextPublish } from "../twink/scheduler.js";
import { hm } from "../twink/report.js";
import { CATEGORY_LABEL, type Category } from "../twink/rules.js";
import {
  addCustomFaction,
  DEFAULT_LINKS,
  getRun,
  getSettings,
  linkFor,
  MIN_DELAY_MS,
  patchSettings,
  removeCustomFaction,
  setLink,
} from "../twink/store.js";

export const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const WEEKDAY_ALIASES: Record<string, number> = {
  вс: 0, воскресенье: 0, sun: 0,
  пн: 1, понедельник: 1, mon: 1,
  вт: 2, вторник: 2, tue: 2,
  ср: 3, среда: 3, wed: 3,
  чт: 4, четверг: 4, thu: 4,
  пт: 5, пятница: 5, fri: 5,
  сб: 6, суббота: 6, sat: 6,
};

export function parseDays(input: string): number[] | null {
  const tokens = input.toLowerCase().split(/[\s,;]+/).filter(Boolean);
  if (!tokens.length) return null;
  const result = new Set<number>();
  for (const token of tokens) {
    const n = token in WEEKDAY_ALIASES ? WEEKDAY_ALIASES[token] : /^[0-6]$/.test(token) ? Number(token) : null;
    if (n === null) return null;
    result.add(n);
  }
  return [...result].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); // с понедельника
}

export const fmtDays = (days: number[]): string => days.map((d) => WEEKDAYS[d]).join(", ");
export const fmtTime = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export function renderStatus(): string {
  const s = getSettings();
  const next = nextPublish(Date.now());
  const lock = siteLockInfo();
  const lines = [
    `**Автопроверка:** ${s.enabled ? "включена" : "выключена (включить: /twink → «Включить»)"}`,
    `**Расписание:** ${fmtDays(s.days)}, результат к ${fmtTime(s.publishMinutes)} МСК, старт за ${s.leadHours} ч`,
    `**Ближайшая публикация:** ${next ? `${new Date(next + 3 * 3_600_000).toISOString().slice(0, 10).split("-").reverse().join(".")} ${hm(next)} МСК` : "нет (не выбраны дни)"}`,
    `**Канал:** ${s.channelId ? `<#${s.channelId}>` : "не задан (/twink → «Канал и расписание») — без него автопроверка не запускается"}`,
    `**Фракции (общие со складом):** ${getFactions().map((f) => f.name).join(", ") || "нет"}`,
    `**Паузы:** перед нажатием ${s.delayMs} мс + случайно до ${s.jitterMs} мс, ожидание окна ${s.waitModalMs} мс`,
    `**После «by»:** ${s.nickname}; **ход проверки обновляется** раз в ${s.progressSeconds} с`,
    `**Пропуск уже встреченных ID:** ${s.skipSeen ? "да" : "нет"}; **блок кода:** ${s.codeBlock ? "да" : "нет"}`,
    `**Свои фракции:** ${Object.keys(s.customFactions).length}`,
    "",
    describeRun(),
    lock.holder || lock.waiting.length ? `**Сайт:** сейчас — ${lock.holder ?? "свободен"}${lock.waiting.length ? `, в очереди — ${lock.waiting.join(", ")}` : ""}` : "",
    s.lastRun ? `**Последняя проверка:** ${s.lastRun.text}` : "",
  ];
  return lines.filter((l, i) => l !== "" || lines[i - 1] !== "").join("\n").slice(0, 1990);
}

export const data = new SlashCommandBuilder()
  .setName("twink")
  .setDescription("Проверка твинков: настройки, запуск и ход проверки (панель с кнопками)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("tw", interaction);
}
