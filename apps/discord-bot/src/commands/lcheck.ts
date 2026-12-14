// ===================== /lcheck — ПРОВЕРКА ЛОГОВ ЗА СУТКИ =====================
//
// Раз в сутки (по умолчанию в 00:10 МСК) бот читает логи действующих фракций за вчера и присылает сводку:
// участие в ПВП-мероприятиях и действия, где в причине повышения/увольнения/отдела есть оскорбления.
// Доступ: создатель и модераторы, на любом сервере, где есть бот.
// Фракции общие со складом и твинками (/sklad → «Фракции»).

import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import { addDaysToKey, formatDateKey, mskDateKey, parseDateInput, parseTime } from "../activity/time.js";
import { parseIds } from "../activity/util.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { kickLive, updateLiveNow } from "../logcheck/live.js";
import { isLogCheckRunning, LC_BUILD_ID, summarize } from "../logcheck/runner.js";
import { MAX_PERIOD_DAYS } from "../logcheck/period.js";
import { buildPeriodFor, buildWeeklyFor, postPeriod, runDay, runWeek } from "../logcheck/scheduler.js";
import { mondayOf } from "../logcheck/weekly.js";
import {
  DEFAULT_START_MINUTE,
  addWord,
  getHistory,
  getSettings,
  getWords,
  historyRange,
  isDayDone,
  isWeekDone,
  removeWord,
  resetWords,
  setChannel,
  setEnabled,
  setMode,
  setStartMinute,
  setWeeklyEnabled,
} from "../logcheck/store.js";
import { normalizeWordInput } from "../logcheck/words.js";
import { confirmAction, respond } from "../confirm.js";
import { openPanel } from "../panel/core.js";
import { ClientIO } from "../warehouse/discordIO.js";
import { siteLockInfo } from "../warehouse/siteLock.js";
import { ownerId } from "../warehouse/scheduler.js";
import { KNOWN_FACTIONS, getFactions } from "../warehouse/store.js";

/** С какого дня и сколько хранятся итоги для /lcheck → «Активность за период». */
function renderRecording(): string {
  const r = historyRange();
  if (!r.first) return `Запись для /lcheck → «Активность за период»: пока пусто (итоги копятся с первой проверки, хранится до ${r.keepDays} суток)`;
  const ext = r.firstExt ? `ган-шоп, GW, ограбления — с ${formatDateKey(r.firstExt)}` : "ган-шоп, GW, ограбления — после первой проверки";
  const ext2 = r.firstExt2 ? `оборона поезда, поставки — с ${formatDateKey(r.firstExt2)}` : "оборона поезда, поставки — после первой проверки";
  return `Запись для /lcheck → «Активность за период»: войны, ВЗХ, черный рынок — с ${formatDateKey(r.first)}; ${ext}; ${ext2}; суток в базе: ${r.days} (хранится до ${r.keepDays})`;
}

export function minuteLabel(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export function modeLabel(mode: "live" | "legacy"): string {
  return mode === "live" ? "**live** — почасовая сводка из общего лога (одно сообщение за день, редактируется каждый час)" : "**legacy** — раз в сутки, логи читаются по каждой фракции";
}

export function renderStatus(): string {
  const s = getSettings();
  const words = getWords();
  const lock = siteLockInfo();
  const last = s.lastRunSummary;
  const lines = [
    `**Проверка логов за сутки** (сборка ${LC_BUILD_ID})`,
    `Режим: ${modeLabel(s.mode)}`,
    `Автопроверка: ${s.enabled ? "включена" : "выключена"}, ${s.mode === "live" ? "обновление каждый час в HH:02 МСК" : `запуск в ${minuteLabel(s.startMinute)} МСК за вчерашние сутки`}`,
    `Канал сводок: ${s.channelId ? `<#${s.channelId}>` : "не задан (/lcheck → «Канал и время») — автопроверка не стартует"}`,
    `Фракции (общие со складом): ${getFactions().map((f) => f.name).join(", ") || "не выбрано"}`,
    `Недельная сводка по ПВП: ${s.weeklyEnabled ? "включена (понедельник 00:30 МСК)" : "выключена"}; накоплено итогов по суткам: ${Object.keys(getHistory()).length}`,
    renderRecording(),
    `Слов в списке: ${words.filter((w) => w.level === "hard").length} оскорблений, ${words.filter((w) => w.level === "soft").length} спорных`,
    `Сейчас: ${isLogCheckRunning() ? "идёт проверка" : "свободно"}${lock.holder ? `; на сайте работает «${lock.holder}»` : ""}${lock.waiting.length ? `; в очереди: ${lock.waiting.join(", ")}` : ""}`,
  ];
  if (last) lines.push(`Последний запуск (${formatDateKey(last.day)}, ${last.ok ? "без ошибок" : "с ошибками"}):\n${last.text}`);
  return lines.join("\n").slice(0, 1990);
}

export const data = new SlashCommandBuilder()
  .setName("lcheck")
  .setDescription("Проверка логов: сводки, период, обновление, слова (панель с кнопками)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("lc", interaction);
}
