// ===================== ПАНЕЛЬ «ПРОВЕРКА ЛОГОВ» (/lcheck) =====================
//
// Сводка по логам за сутки: канал и время запуска, недельная сводка, список слов, ручные проверки.
// Доступ: создатель и модераторы, любой сервер. Старые подкоманды /lcheck пока работают как раньше.

import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction, type StringSelectMenuInteraction } from "discord.js";
import { addDaysToKey, formatDateKey, mskDateKey, parseDateInput, parseTime } from "../activity/time.js";
import { parseIds } from "../activity/util.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { minuteLabel, modeLabel, renderStatus } from "../commands/lcheck.js";
import { updateAlliances } from "../logcheck/allianceRun.js";
import { getAllianceSettings, setAllianceChannel } from "../logcheck/allianceStore.js";
import { kickLive, updateLiveNow } from "../logcheck/live.js";
import { isLogCheckRunning, summarize } from "../logcheck/runner.js";
import { shortFactionName } from "../logcheck/report.js";
import { buildPeriodFor, buildWeeklyFor, postPeriod, runDay, runWeek } from "../logcheck/scheduler.js";
import { MAX_PERIOD_DAYS } from "../logcheck/period.js";
import { addWord, getSettings, getWords, isDayDone, isWeekDone, removeWord, resetWords, setChannel, setEnabled, setMode, setStartMinute, setWeeklyEnabled } from "../logcheck/store.js";
import { mondayOf } from "../logcheck/weekly.js";
import { normalizeWordInput } from "../logcheck/words.js";
import { ClientIO } from "../warehouse/discordIO.js";
import { ownerId } from "../warehouse/scheduler.js";
import { KNOWN_FACTIONS, getFactions } from "../warehouse/store.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { channelSelectRow, checkTextChannel } from "./shared.js";
import { safeFollowUp } from "./skladRun.js";
import { btn, buildModal, clip, fail, row, show, withNote, type Screen } from "./ui.js";

const ID = "lc";
const P = `pn:${ID}:`;
const WORDS_PER_PAGE = 20;
const back = () => btn(`${P}home`, "◀ Назад");

type RunI = ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction;

// ===================== ЭКРАНЫ =====================

function homeScreen(): Screen {
  const s = getSettings();
  const words = getWords();
  const lines = [
    "⚙️ **Проверка логов — настройки**",
    `Режим: ${modeLabel(s.mode)}`,
    `Автопроверка: ${s.enabled ? "✅ включена" : "⏸ выключена"}, ${s.mode === "live" ? "обновление каждый час в HH:02 МСК" : `запуск в ${minuteLabel(s.startMinute)} МСК за вчерашние сутки`} · Канал: ${s.channelId ? `<#${s.channelId}>` : "**не задан**"}`,
    `Недельная сводка (пн 00:30 МСК): ${s.weeklyEnabled ? "✅ включена" : "⏸ выключена"}`,
    `Фракции (общие со складом): ${getFactions().map((f) => shortFactionName(f.code, f.name)).join(", ") || "нет"}`,
    `Слов в списке: ${words.filter((w) => w.level === "hard").length} оскорблений, ${words.filter((w) => w.level === "soft").length} спорных`,
    isLogCheckRunning() ? "Сейчас идёт проверка." : "",
  ].filter(Boolean);
  if (!s.channelId) lines.push("⚠️ Без канала сводок автопроверка не запускается.");
  return {
    content: lines.join("\n"),
    components: [
      row(btn(`${P}chan`, "Канал и время", ButtonStyle.Primary), btn(`${P}week:0`, "Недельная сводка"), btn(`${P}words:0`, "Слова"), btn(`${P}run:0`, "Проверить сейчас", ButtonStyle.Success), btn(`${P}per:0`, "Активность за период")),
      row(btn(`${P}full`, "Подробный статус"), btn(`${P}mode`, s.mode === "live" ? "Режим: → legacy" : "Режим: → live", ButtonStyle.Secondary), btn(`${P}toggle`, s.enabled ? "⏸ Выключить" : "▶ Включить", s.enabled ? ButtonStyle.Danger : ButtonStyle.Success), btn(`${P}upd`, "🔄 Обновить сейчас", ButtonStyle.Primary, s.mode !== "live"), btn("pn:sk:fact", "Фракции")),
      row(btn(`${P}al`, "🤝 Союзы")),
    ],
  };
}

function chanScreen(): Screen {
  const s = getSettings();
  return {
    content: [
      "⚙️ **Проверка логов › Канал и время**",
      `Канал сводок: ${s.channelId ? `<#${s.channelId}>` : "не задан"}`,
      `Запуск: каждый день в **${minuteLabel(s.startMinute)} МСК** за вчерашние сутки. Если в это время на сайте работает склад или твинки, проверка дождётся своей очереди.`,
      "Канал с другого сервера, где есть бот, — кнопкой «Ввести ID/ссылку».",
    ].join("\n"),
    components: [channelSelectRow(`${P}chanpick`, "Выбрать канал сводок на этом сервере"), row(btn(`${P}ask:chanid`, "Ввести ID/ссылку"), btn(`${P}ask:time`, "Время запуска"), back())],
  };
}

function allianceScreen(): Screen {
  const a = getAllianceSettings();
  return {
    content: [
      "⚙️ **Проверка логов › Союзы фракций**",
      `Канал с сообщением о союзах: ${a.channelId ? `<#${a.channelId}>` : "не задан"}`,
      "Одно сообщение, которое бот редактирует раз в час после докачки общего лога — и только если союзы или выбор на поставках изменились. Свои фракции (кнопка «Фракции») помечены ⭐.",
      "Канал можно выбрать на этом сервере или ввести ID канала на другом сервере, где есть бот.",
    ].join("\n"),
    components: [
      channelSelectRow(`${P}alpick`, "Выбрать канал союзов на этом сервере"),
      row(btn(`${P}ask:alid`, "Ввести ID/ссылку"), btn(`${P}alrun`, "🔄 Обновить сообщение", ButtonStyle.Primary, !a.channelId), back()),
    ],
  };
}

function weekScreen(post: boolean): Screen {
  const s = getSettings();
  const f = post ? 1 : 0;
  return {
    content: [
      "⚙️ **Проверка логов › Недельная сводка по ПВП**",
      `Автосводка по понедельникам в 00:30 МСК: ${s.weeklyEnabled ? "включена" : "выключена"} (в тот же канал, что и дневные).`,
      `Разовая сводка за прошедшую неделю: результат ${post ? "📣 в канал сводок (неделя засчитывается)" : "👤 только вам"}. Кнопка слева переключает.`,
    ].join("\n"),
    components: [
      row(btn(`${P}week:${post ? 0 : 1}`, post ? "Результат: в канал 📣" : "Результат: только мне 👤", ButtonStyle.Primary), btn(`${P}go:week:${f}`, "Прошлая неделя", ButtonStyle.Success), btn(`${P}ask:wdate:${f}`, "Другая неделя…")),
      row(btn(`${P}wtoggle`, s.weeklyEnabled ? "⏸ Выключить автосводку" : "▶ Включить автосводку", s.weeklyEnabled ? ButtonStyle.Danger : ButtonStyle.Success), back()),
    ],
  };
}

function wordsScreen(page: number): Screen {
  const words = getWords();
  const pages = Math.max(1, Math.ceil(words.length / WORDS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = words.slice(p * WORDS_PER_PAGE, (p + 1) * WORDS_PER_PAGE);
  const components: ActionRowBuilder<any>[] = [];
  if (slice.length) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`${P}wrm`).setPlaceholder("Убрать слово из списка").addOptions(slice.map((w) => ({ label: w.word.slice(0, 100), value: w.word.slice(0, 100), description: w.level === "hard" ? "оскорбление" : "спорное" })))
      )
    );
  }
  components.push(row(btn(`${P}words:${p - 1}`, "◀", ButtonStyle.Secondary, p === 0), btn(`${P}words:${p + 1}`, "▶", ButtonStyle.Secondary, p >= pages - 1), btn(`${P}ask:wadd`, "➕ Добавить", ButtonStyle.Success), btn(`${P}cf:wreset`, "Сбросить список"), back()));
  return {
    content: [
      `⚙️ **Проверка логов › Слова** (${words.length}), страница ${p + 1}/${pages}`,
      ...slice.map((w) => `• ${w.word}${w.level === "soft" ? " (спорное)" : ""}`),
      "Пометки: `=СЛОВО` — только эта форма, `КОРЕНЬ*` — любое слово на это начало, без пометок — слово с окончаниями.",
    ].join("\n"),
    components,
  };
}

function runScreen(post: boolean): Screen {
  const f = post ? 1 : 0;
  const select = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`${P}rfac:${f}`).setPlaceholder("Вчера — только одна фракция…").addOptions(KNOWN_FACTIONS.slice(0, 25).map((x) => ({ label: x.name.slice(0, 100), value: x.code })))
  );
  return {
    content: [
      "⚙️ **Проверка логов › Проверить сейчас**",
      `Результат: ${post ? "📣 в канал сводок (сутки засчитываются)" : "👤 только вам, сутки не засчитываются"}. Кнопка слева переключает.`,
      "Проверять можно только прошедшие сутки (до вчера включительно). Если сайт попросит код Google Authenticator, бот напишет владельцу в личку.",
    ].join("\n"),
    components: [select, row(btn(`${P}run:${post ? 0 : 1}`, post ? "Результат: в канал 📣" : "Результат: только мне 👤", ButtonStyle.Primary), btn(`${P}go:day:${f}:y:all`, "За вчера", ButtonStyle.Success), btn(`${P}ask:rdate:${f}`, "За дату…"), back())],
  };
}

function perScreen(post: boolean): Screen {
  const f = post ? 1 : 0;
  return {
    content: [
      "⚙️ **Проверка логов › Активность за период**",
      `Сводка по всем показателям (войны, ВЗХ, черный рынок, ган-шоп, GW, ограбления, поезд, поставки) за любой период до ${MAX_PERIOD_DAYS} суток из накопленных данных. Сайт не читается, очередь не занимается — считается мгновенно.`,
      `Результат: ${post ? "📣 в канал сводок" : "👤 только вам"}. Кнопка слева переключает.`,
    ].join("\n"),
    components: [row(btn(`${P}per:${post ? 0 : 1}`, post ? "Результат: в канал 📣" : "Результат: только мне 👤", ButtonStyle.Primary), btn(`${P}ask:pdate:${f}`, "Указать период…", ButtonStyle.Success), back())],
  };
}

/** Активность за период из накопленных итогов (как /lcheck → «Активность за период»). */
async function startPeriod(i: ModalSubmitInteraction, fromRaw: string, toRaw: string, factionRaw: string, post: boolean): Promise<void> {
  const now = Date.now();
  const yesterday = addDaysToKey(mskDateKey(now), -1);
  const from = parseDateInput(fromRaw, now);
  const to = toRaw ? parseDateInput(toRaw, now) : yesterday;
  if (!from || !to) return void (await fail(i, "Не разобрал дату. Формат: дд.мм.гггг, например 01.12.2026."));
  if (from > to) return void (await fail(i, "Начало периода позже конца. Укажите сначала раннюю дату, потом позднюю."));
  if (to > yesterday) return void (await fail(i, "Сутки до конца периода ещё не закончились: можно запросить только прошедшие дни (до вчера включительно)."));
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  if (span > MAX_PERIOD_DAYS) return void (await fail(i, `Период слишком длинный: ${span} суток, максимум ${MAX_PERIOD_DAYS}.`));
  const faction = factionRaw ? resolveFaction(factionRaw) : null;
  if (factionRaw && !faction) return void (await fail(i, `Не знаю такую фракцию: «${factionRaw}». Пишите название как в списке (например Bloods).`));
  const result = buildPeriodFor(from, to, faction);
  if (!result) return void (await fail(i, "Не выбрано ни одной фракции (кнопка «Фракции») или выбранной нет в списке проверяемых."));
  if (post && !getSettings().channelId) return void (await fail(i, "Канал для сводок не задан. Выберите результат «только мне» или задайте канал."));

  await i.deferReply({ ephemeral: true });
  if (post) {
    const delivered = await postPeriod(i.client, from, to, result.messages).catch(() => false);
    await i.editReply(delivered ? `Активность за ${formatDateKey(from)} – ${formatDateKey(to)} отправлена в канал.` : "Не удалось отправить в канал: проверьте канал сводок.");
    return;
  }
  await i.editReply({ content: result.messages[0].slice(0, 1990), allowedMentions: { parse: [] } });
  for (const message of result.messages.slice(1, 5)) await safeFollowUp(i as never, { content: message, ephemeral: true, allowedMentions: { parse: [] } });
}

function confirmScreen(text: string, yesId: string, noId: string): Screen {
  return { content: text, components: [row(btn(yesId, "Подтвердить", ButtonStyle.Danger), btn(noId, "Отмена"))] };
}

// ===================== ЗАПУСКИ =====================

/** Проверка за сутки: условия те же, что у /lcheck → «Проверить сейчас». dateKey 'y' — вчера. */
async function startDay(i: RunI, dateArg: string, post: boolean, faction: string | null, confirmed: boolean): Promise<void> {
  const owner = ownerId();
  if (!owner) return void (await fail(i, "Не задан WH_OWNER_ID в .env — боту некуда присылать запрос кода входа."));
  if (isLogCheckRunning()) return void (await fail(i, "Проверка логов уже выполняется. Подождите окончания."));
  const now = Date.now();
  const dateKey = dateArg === "y" ? addDaysToKey(mskDateKey(now), -1) : dateArg;
  if (dateKey >= mskDateKey(now)) return void (await fail(i, "Эти сутки ещё не закончились: проверять можно только прошедшие дни (до вчера включительно)."));
  if (post && !getSettings().channelId) return void (await fail(i, "Канал для сводок не задан. Выберите результат «только мне» или задайте канал."));
  if (post && !confirmed && isDayDone(dateKey)) {
    return void (await show(i, confirmScreen(`**Сводка за ${formatDateKey(dateKey)} уже отправлялась в канал. Отправить ещё раз?**\nВ канале появится второе такое же сообщение.`, `${P}do:day:${post ? 1 : 0}:${dateKey}:${faction ?? "all"}`, `${P}run:1`)));
  }
  await i.deferReply({ ephemeral: true });
  await i.editReply(`Запускаю проверку логов за ${formatDateKey(dateKey)}${faction ? ` (только ${KNOWN_FACTIONS.find((f) => f.code === faction)?.name ?? faction})` : ""}. Если сайт попросит код Google Authenticator, бот напишет владельцу в личку.`);
  try {
    const { result, delivered } = await runDay(i.client, dateKey, new ClientIO(i.client, owner), { post, onlyFactions: faction ? [faction] : undefined });
    const summary = summarize(result);
    if (post) {
      await safeFollowUp(i as never, { content: `${summary}\n${delivered ? "Сводка отправлена в канал." : "Не удалось отправить в канал: проверьте канал сводок."}`.slice(0, 1990), ephemeral: true });
    } else {
      await safeFollowUp(i as never, { content: `${summary}\nПоказано только вам, сутки не засчитаны.`.slice(0, 1990), ephemeral: true });
      for (const message of result.messages.slice(0, 5)) await safeFollowUp(i as never, { content: message, ephemeral: true, allowedMentions: { parse: [] } });
    }
  } catch (err) {
    console.error("[panel:lcheck] Ручная проверка не удалась:", err);
    await safeFollowUp(i as never, { content: `Проверка не удалась: ${err instanceof Error ? err.message : String(err)}`.slice(0, 1990), ephemeral: true });
  }
}

/** Недельная сводка за неделю, начинающуюся в weekStart (понедельник). arg 'last' — прошлая неделя. */
async function startWeek(i: RunI, weekArg: string, post: boolean, confirmed: boolean): Promise<void> {
  const now = Date.now();
  const today = mskDateKey(now);
  const weekStart = weekArg === "last" ? addDaysToKey(mondayOf(today), -7) : weekArg;
  if (addDaysToKey(weekStart, 6) >= today) return void (await fail(i, "Эта неделя ещё не закончилась: сводку можно собрать только за прошедшие недели (до последнего воскресенья)."));
  const weekly = buildWeeklyFor(weekStart);
  if (!weekly) return void (await fail(i, "Не выбрано ни одной фракции (кнопка «Фракции» в панели склада)."));

  if (!post) {
    await i.deferReply({ ephemeral: true });
    await i.editReply({ content: weekly.messages[0].slice(0, 1990), allowedMentions: { parse: [] } });
    for (const message of weekly.messages.slice(1, 5)) await safeFollowUp(i as never, { content: message, ephemeral: true, allowedMentions: { parse: [] } });
    await safeFollowUp(i as never, { content: "Показано только вам, неделя не засчитана.", ephemeral: true });
    return;
  }
  if (!getSettings().channelId) return void (await fail(i, "Канал для сводок не задан. Выберите результат «только мне» или задайте канал."));
  if (!confirmed && isWeekDone(weekStart)) {
    return void (await show(i, confirmScreen(`**Недельная сводка за ${formatDateKey(weekStart)} – ${formatDateKey(addDaysToKey(weekStart, 6))} уже отправлялась в канал. Отправить ещё раз?**\nВ канале появится второе такое же сообщение.`, `${P}do:week:${weekStart}`, `${P}week:1`)));
  }
  await i.deferReply({ ephemeral: true });
  try {
    const sent = await runWeek(i.client, weekStart);
    await i.editReply({ content: `Недельная сводка отправлена в канал (данные за ${sent.daysWithData} из 7 суток).` });
  } catch (err) {
    await i.editReply({ content: `Не удалось отправить: ${err instanceof Error ? err.message : String(err)}`.slice(0, 1990) });
  }
}

function resolveFaction(raw: string): string | null {
  const q = raw.trim().toLowerCase();
  if (!q) return null;
  return KNOWN_FACTIONS.find((k) => k.code.toLowerCase() === q || k.name.toLowerCase() === q || shortFactionName(k.code, k.name).toLowerCase() === q)?.code ?? null;
}

// ===================== МАРШРУТИЗАЦИЯ =====================

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1, a2, a3] = args;
  if (action === "m") return handleModal(interaction as ModalSubmitInteraction, a1, a2);
  if (action === "ask") return handleAsk(interaction as ButtonInteraction, a1, a2);

  if (action === "chanpick" && interaction.isChannelSelectMenu()) {
    const res = await checkTextChannel(interaction.client, interaction.values[0]);
    if (!res.ok) return fail(interaction, res.text);
    setChannel(res.guildId, res.id);
    return show(interaction, withNote(chanScreen(), `✅ Сводки по логам теперь приходят в <#${res.id}> (сервер «${res.guildName}»).`));
  }
  if (action === "alpick" && interaction.isChannelSelectMenu()) {
    const res = await checkTextChannel(interaction.client, interaction.values[0]);
    if (!res.ok) return fail(interaction, res.text);
    setAllianceChannel(res.guildId, res.id);
    return show(interaction, withNote(allianceScreen(), `✅ Сообщение о союзах будет в <#${res.id}> (сервер «${res.guildName}»). Появится при следующем обновлении или по кнопке «Обновить сообщение».`));
  }
  if (interaction.isStringSelectMenu()) {
    const v = interaction.values[0];
    if (action === "wrm") return show(interaction, withNote(wordsScreen(0), removeWord(v.toUpperCase()) ? `✅ Слово ${v} убрано.` : "Такого слова уже нет."));
    if (action === "rfac") return void (await startDay(interaction, "y", a1 === "1", v, false));
    return;
  }

  switch (action) {
    case "home":
      return show(interaction, homeScreen());
    case "full":
      return show(interaction, { content: renderStatus(), components: [row(back())] });
    case "toggle": {
      const enable = !getSettings().enabled;
      setEnabled(enable);
      return show(interaction, withNote(homeScreen(), enable ? `✅ Проверка логов включена: каждый день в ${minuteLabel(getSettings().startMinute)} МСК за вчерашние сутки.` : "⏸ Проверка логов по расписанию выключена. Ручной запуск работает."));
    }
    case "upd": {
      // Обновление идёт минуты (очередь на сайт, докачка): результат — отдельным скрытым сообщением, панель остаётся.
      const i = interaction as ButtonInteraction;
      await i.deferReply({ ephemeral: true });
      const res = await updateLiveNow(i.client);
      return void (await i.editReply({ content: (res.ok ? `✅ ${res.text}` : `❌ ${res.reason}`).slice(0, 1990) }).catch(() => undefined));
    }
    case "mode": {
      const next = getSettings().mode === "live" ? "legacy" : "live";
      setMode(next);
      if (next === "live") kickLive();
      return show(interaction, withNote(homeScreen(), next === "live" ? "✅ Включён режим live: в течение минуты бот докачает сутки с 00:00 и создаст сообщение." : "↩️ Включён режим legacy: сводка раз в сутки, как раньше."));
    }
    case "chan":
      return show(interaction, chanScreen());
    case "al":
      return show(interaction, allianceScreen());
    case "alrun": {
      // Читает уже докачанные файлы общего лога (на сайт не ходит) и принудительно обновляет сообщение.
      const i = interaction as ButtonInteraction;
      await i.deferReply({ ephemeral: true });
      const now = Date.now();
      const res = await updateAlliances(i.client, [addDaysToKey(mskDateKey(now), -1), mskDateKey(now)], { force: true });
      const text =
        res.status === "error" ? `❌ ${res.error}` : res.status === "no-channel" ? "Канал союзов не задан." : res.status === "busy" ? "Обновление уже идёт, подождите." : `✅ Сообщение о союзах ${res.status === "created" ? "создано" : "обновлено"} (новых событий в логах: ${res.newEvents}).`;
      return void (await i.editReply({ content: text.slice(0, 1990) }).catch(() => undefined));
    }
    case "week":
      return show(interaction, weekScreen(a1 === "1"));
    case "wtoggle": {
      const enable = !getSettings().weeklyEnabled;
      setWeeklyEnabled(enable);
      return show(interaction, withNote(weekScreen(false), enable ? "✅ Недельная сводка включена: каждый понедельник в 00:30 МСК." : "⏸ Недельная сводка выключена."));
    }
    case "words":
      return show(interaction, wordsScreen(Number(a1) || 0));
    case "cf":
      if (a1 === "wreset") return show(interaction, confirmScreen("**Вернуть список слов к значениям по умолчанию?**\nВсе добавленные вами слова пропадут, а удалённые из списка вернутся.", `${P}do:wreset`, `${P}words:0`));
      return;
    case "run":
      return show(interaction, runScreen(a1 === "1"));
    case "per":
      return show(interaction, perScreen(a1 === "1"));
    case "go":
      if (a1 === "day") return void (await startDay(interaction as ButtonInteraction, a3, a2 === "1", args[4] && args[4] !== "all" ? args[4] : null, false));
      if (a1 === "week") return void (await startWeek(interaction as ButtonInteraction, "last", a2 === "1", false));
      return;
    case "do":
      if (a1 === "wreset") {
        resetWords();
        return show(interaction, withNote(wordsScreen(0), "✅ Список слов возвращён к значениям по умолчанию."));
      }
      if (a1 === "day") return void (await startDay(interaction as ButtonInteraction, a3, a2 === "1", args[4] && args[4] !== "all" ? args[4] : null, true));
      if (a1 === "week") return void (await startWeek(interaction as ButtonInteraction, a2, true, true));
      return;
  }
}

async function handleAsk(i: ButtonInteraction, kind: string, arg: string): Promise<void> {
  switch (kind) {
    case "chanid":
      return void (await i.showModal(buildModal(`${P}m:chanid`, "Канал сводок по ID", [{ id: "value", label: "ID канала или ссылка на него", placeholder: "можно с другого сервера, где есть бот", required: true }])));
    case "alid":
      return void (await i.showModal(buildModal(`${P}m:alid`, "Канал союзов по ID", [{ id: "value", label: "ID канала или ссылка на него", placeholder: "можно с другого сервера, где есть бот", required: true, maxLength: 200 }])));
    case "time":
      return void (await i.showModal(buildModal(`${P}m:time`, "Время запуска (МСК)", [{ id: "t", label: "Во сколько запускать (чч:мм)", value: minuteLabel(getSettings().startMinute), required: true, maxLength: 5 }])));
    case "wadd":
      return void (
        await i.showModal(
          buildModal(`${P}m:wadd`, "Добавить слово", [
            { id: "word", label: "ЛОХ, =СУКА, ХУЙ*, МАТЬ ТВОЮ", required: true, maxLength: 42 },
            { id: "level", label: "Уровень: оскорбление или спорное", value: "оскорбление", required: true, maxLength: 20 },
          ])
        )
      );
    case "rdate":
      return void (
        await i.showModal(
          buildModal(`${P}m:rdate:${arg}`, "Проверка за дату", [
            { id: "date", label: "Дата (дд.мм.гггг или дд.мм)", required: true, maxLength: 10 },
            { id: "faction", label: "Только эта фракция (пусто — все)", placeholder: "например Bloods", maxLength: 40 },
          ])
        )
      );
    case "pdate":
      return void (
        await i.showModal(
          buildModal(`${P}m:pdate:${arg}`, "Активность за период", [
            { id: "from", label: "С даты (включительно): дд.мм.гггг", required: true, maxLength: 10 },
            { id: "to", label: "По дату (пусто — вчера)", maxLength: 10 },
            { id: "faction", label: "Только эта фракция (пусто — все)", placeholder: "например Bloods", maxLength: 40 },
          ])
        )
      );
    case "wdate":
      return void (await i.showModal(buildModal(`${P}m:wdate:${arg}`, "Недельная сводка", [{ id: "date", label: "Любая дата нужной недели (дд.мм.гггг)", required: true, maxLength: 10 }])));
  }
}

async function handleModal(i: ModalSubmitInteraction, kind: string, arg: string): Promise<void> {
  const get = (id: string): string => i.fields.getTextInputValue(id).trim();
  switch (kind) {
    case "chanid": {
      const id = parseIds(get("value")).at(-1);
      if (!id) return void (await fail(i, "Не нашёл ID канала. Вставьте число или ссылку вида discord.com/channels/…/…"));
      const res = await checkTextChannel(i.client, id);
      if (!res.ok) return void (await fail(i, res.text));
      setChannel(res.guildId, res.id);
      return show(i, withNote(chanScreen(), `✅ Сводки по логам теперь приходят в <#${res.id}> (сервер «${res.guildName}»).`));
    }
    case "alid": {
      const id = parseIds(get("value")).at(-1);
      if (!id) return void (await fail(i, "Не нашёл ID канала. Вставьте число или ссылку вида discord.com/channels/…/…"));
      const res = await checkTextChannel(i.client, id);
      if (!res.ok) return void (await fail(i, res.text));
      setAllianceChannel(res.guildId, res.id);
      return show(i, withNote(allianceScreen(), `✅ Сообщение о союзах будет в <#${res.id}> (сервер «${res.guildName}»). Появится при следующем обновлении или по кнопке «Обновить сообщение».`));
    }
    case "time": {
      const t = parseTime(get("t"));
      if (!t) return void (await fail(i, "Не разобрал время. Формат: чч:мм, например 00:10."));
      const [h, m] = t.split(":").map(Number);
      setStartMinute(h * 60 + m);
      return show(i, withNote(chanScreen(), `✅ Запуск каждый день в ${minuteLabel(getSettings().startMinute)} МСК.`));
    }
    case "wadd": {
      const word = normalizeWordInput(get("word"));
      if (!word) return void (await fail(i, "Не подходит. Нужны буквы или цифры (2–40 знаков), можно `=` в начале или `*` в конце."));
      const level = /спор|soft/i.test(get("level")) ? "soft" : "hard";
      const changed = addWord(word, level);
      return show(i, withNote(wordsScreen(0), changed ? `✅ Слово ${word} в списке (${level === "hard" ? "оскорбление" : "спорное"}).` : `Слово ${word} уже есть с таким уровнем.`));
    }
    case "rdate": {
      const now = Date.now();
      const dateKey = parseDateInput(get("date"), now);
      if (!dateKey) return void (await fail(i, "Не разобрал дату. Формат: дд.мм.гггг, например 20.11.2026."));
      const raw = get("faction");
      const faction = raw ? resolveFaction(raw) : null;
      if (raw && !faction) return void (await fail(i, `Не знаю такую фракцию: «${raw}». Пишите название как в списке (например Bloods).`));
      return void (await startDay(i, dateKey, arg === "1", faction, false));
    }
    case "pdate":
      return void (await startPeriod(i, get("from"), get("to"), get("faction"), arg === "1"));
    case "wdate": {
      const picked = parseDateInput(get("date"), Date.now());
      if (!picked) return void (await fail(i, "Не разобрал дату. Формат: дд.мм.гггг, например 17.11.2026."));
      return void (await startWeek(i, mondayOf(picked), arg === "1", false));
    }
  }
}

const panel: Panel = {
  id: ID,
  allowed: (userId) => isCreatorOrModerator(userId),
  denyText: "Эта панель доступна только создателю и модераторам.",
  async open(interaction: ChatInputCommandInteraction) {
    const screen = homeScreen();
    await interaction.reply({ ...screen, content: clip(screen.content), ephemeral: true, allowedMentions: { parse: [] } });
  },
  handle,
};

registerPanel(panel);
