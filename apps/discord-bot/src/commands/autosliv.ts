// ===================== /autosliv =====================
//
// То же, что /sliv, но логи админ не вставляет руками: бот сам читает с сайта логи выбранной фракции и логи
// размещений (семья, дом, квартира, тачка) за период до недели и запускает обычный анализ слива.
//
// Правила:
//   • период — до 7 дней; один запрос от пользователя не чаще раза в 6 часов (сброс — /autoslivadmin, только создатель);
//   • отдельный канал на запрос, как у /sliv; фракцию (кнопками) и ник админа бот спрашивает в канале;
//   • если сайт занят (плановая проверка и т. п.), запрос встаёт в очередь, в канале пишется ориентировочное ожидание;
//   • если плановая проверка стартует посреди скачивания, скачивание ставится на паузу и потом продолжается с того же места;
//   • скачанное лежит на диске и удаляется после вывода результата.

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  Events,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Client,
  type Message,
  type TextChannel,
} from "discord.js";
import { runAnalysis } from "@workspace/log-analyzer";
import type { AnalysisProgress } from "@workspace/log-analyzer";
import { addDaysToKey, formatDateTime, MINUTE_MS, mskToUtcMs, parseDateInput, parseTime } from "../activity/time.js";
import { runExclusive } from "../analysisQueue.js";
import { buildModal } from "../panel/ui.js";
import { SITE_FACTIONS, type SiteFaction } from "../autosliv/factions.js";
import {
  describeJobError,
  downloadLogs,
  JobAbortedError,
  readCombinedLogs,
  removeAllJobData,
  removeJobData,
  type JobReporter,
} from "../autosliv/job.js";
import { COOLDOWN_MS, cooldownLeftMs, isEnabled, markStarted, registerJob, resetLimit, takeInterruptedJobs, unregisterJob } from "../autosliv/store.js";
import {
  createSession,
  endSession,
  getActiveSessionChannel,
  registerSessionController,
  unregisterSessionController,
  type Session,
} from "../session.js";
import { ClientIO } from "../warehouse/discordIO.js";
import { describePeriod } from "../warehouse/periods.js";
import { getSettings } from "../warehouse/store.js";
import { collectSingleMessage, stopOnAbort, STAGE_LABELS, TIME_WINDOW_MINUTES } from "../wizard.js";

const MAX_PERIOD_MS = 7 * 24 * 60 * MINUTE_MS;
const DEFAULT_PERIOD_HOURS = 24;
const FACTION_SELECT_TIMEOUT_MS = 10 * 60_000;

export const data = new SlashCommandBuilder()
  .setName("autosliv")
  .setDescription("Анализ слива склада без вставки логов: бот сам соберёт их с сайта за период (до 7 дней)")
  .setDMPermission(false)
  .addStringOption((o) =>
    o
      .setName("period")
      .setDescription("За какой период (по умолчанию — последние сутки)")
      .addChoices(
        { name: "6 часов", value: "6" },
        { name: "12 часов", value: "12" },
        { name: "Сутки", value: "24" },
        { name: "2 суток", value: "48" },
        { name: "3 суток", value: "72" },
        { name: "5 суток", value: "120" },
        { name: "Неделя", value: "168" }
      )
  )
  .addStringOption((o) => o.setName("from").setDescription("Своё начало вместо периода: дд.мм.гггг или дд.мм.гггг чч:мм (МСК)"))
  .addStringOption((o) => o.setName("to").setDescription("Свой конец (по умолчанию — сейчас): дд.мм.гггг или дд.мм.гггг чч:мм (МСК)"));

// ===================== ПЕРИОД =====================

/** «11.12.2026», «11.12.2026 18:30» → момент (UTC ms). Дата без времени: начало суток, а для «конца» — конец суток. */
function parseMoment(input: string, endOfDay: boolean, nowMs: number): number | null {
  const parts = input.trim().split(/\s+/);
  if (parts.length < 1 || parts.length > 2) return null;
  const dateKey = parseDateInput(parts[0], nowMs);
  if (!dateKey) return null;
  if (parts[1]) {
    const t = parseTime(parts[1]);
    return t ? mskToUtcMs(dateKey, t) : null;
  }
  return mskToUtcMs(endOfDay ? addDaysToKey(dateKey, 1) : dateKey, "00:00");
}

/** Период из вариантов команды или из окна ввода: «последние N часов» либо свои from / to. */
function computePeriod(
  opts: { fromRaw?: string | null; toRaw?: string | null; hours?: number },
  nowMs: number
): { startMs: number; endMs: number } | { error: string } {
  const hours = opts.hours ?? DEFAULT_PERIOD_HOURS;
  let endMs = nowMs;
  if (opts.toRaw) {
    const t = parseMoment(opts.toRaw, true, nowMs);
    if (t === null) return { error: "Не понял конец периода. Пример: `11.12.2026` или `11.12.2026 18:30` (время по МСК)." };
    endMs = Math.min(t, nowMs);
  }
  let startMs = endMs - hours * 60 * MINUTE_MS;
  if (opts.fromRaw) {
    const f = parseMoment(opts.fromRaw, false, nowMs);
    if (f === null) return { error: "Не понял начало периода. Пример: `10.12.2026` или `10.12.2026 06:00` (время по МСК)." };
    startMs = f;
  }
  if (startMs >= endMs) return { error: "Начало периода должно быть раньше конца." };
  if (endMs - startMs > MAX_PERIOD_MS) return { error: "За один раз можно проверить не больше 7 суток. Выберите период покороче." };
  return { startMs, endMs };
}

function resolvePeriod(i: ChatInputCommandInteraction, nowMs: number): { startMs: number; endMs: number } | { error: string } {
  return computePeriod(
    { fromRaw: i.options.getString("from"), toRaw: i.options.getString("to"), hours: Number(i.options.getString("period") ?? DEFAULT_PERIOD_HOURS) },
    nowMs
  );
}

function formatLeft(ms: number): string {
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min} мин`;
  return `${Math.floor(min / 60)} ч ${min % 60} мин`;
}

// ===================== КОМАНДА =====================

const DISABLED_TEXT = "⛔ Автослив сейчас отключён. Пока он выключен, можно пользоваться обычным `/sliv` — логи в нём вставляются вручную.";

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!isEnabled()) {
    await interaction.reply({ content: DISABLED_TEXT, ephemeral: true });
    return;
  }

  const existingChannelId = getActiveSessionChannel(interaction.user.id);
  if (existingChannelId) {
    await interaction.reply({
      content: `У вас уже есть активная сессия: <#${existingChannelId}>. Дождитесь её завершения перед запуском новой.`,
      ephemeral: true,
    });
    return;
  }

  const left = cooldownLeftMs(interaction.user.id);
  if (left > 0) {
    await interaction.reply({
      content: `⏳ Автослив можно запускать не чаще раза в ${COOLDOWN_MS / 3_600_000} часов. Следующий запрос будет доступен через ${formatLeft(left)}.`,
      ephemeral: true,
    });
    return;
  }

  const period = resolvePeriod(interaction, Date.now());
  if ("error" in period) {
    await interaction.reply({ content: period.error, ephemeral: true });
    return;
  }

  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({ content: "Команда работает только на сервере.", ephemeral: true });
    return;
  }
  const categoryId = process.env.LOGS_CATEGORY_ID;
  if (!categoryId) {
    await interaction.reply({ content: "Бот не настроен: не задан LOGS_CATEGORY_ID в конфигурации.", ephemeral: true });
    return;
  }
  if (!process.env.WH_OWNER_ID?.trim()) {
    await interaction.reply({ content: "Бот не настроен: не задан WH_OWNER_ID (владелец, которому приходит запрос кода входа на сайт).", ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  const channel = (await guild.channels.create({
    name: `автослив-${interaction.user.username}-${Date.now().toString(36)}`,
    type: ChannelType.GuildText,
    parent: categoryId,
    topic: `Автослив · создан ${interaction.user.tag} · ${new Date().toISOString()}`,
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: interaction.user.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory],
      },
      ...(guild.members.me
        ? [
            {
              id: guild.members.me.id,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.AttachFiles,
                PermissionFlagsBits.ReadMessageHistory,
                PermissionFlagsBits.ManageMessages,
              ],
            },
          ]
        : []),
    ],
  })) as TextChannel;

  const session = createSession(channel.id, interaction.user.id, guild.id);
  await interaction.editReply({ content: `Сессия создана: ${channel}` });
  const helloText = () => `${interaction.user} сессия автослива начата. Период: **${describePeriod(period)}**. Остановить в любой момент /stopsliv`;
  const hello = await channel.send(helloText());

  const abortController = new AbortController();
  registerSessionController(channel.id, { forceClose: () => abortController.abort() });

  runAutoSession(interaction.client, channel, session, abortController.signal, period, () => hello.edit(helloText()).then(() => undefined))
    .catch(async (err) => {
      console.error(`[autosliv] Ошибка в сессии ${channel.id}:`, err);
      await channel.send("❌ Произошла ошибка при обработке. Сессия прервана — можно запустить новую командой `/autosliv`.").catch(() => {});
    })
    .finally(() => {
      endSession(channel.id);
      unregisterSessionController(channel.id);
    });
}

// ===================== ШАГИ В КАНАЛЕ =====================

const PERIOD_PRESETS: Array<{ hours: number; label: string }> = [
  { hours: 6, label: "6 часов" },
  { hours: 12, label: "12 часов" },
  { hours: 24, label: "Сутки" },
  { hours: 48, label: "2 суток" },
  { hours: 72, label: "3 суток" },
  { hours: 120, label: "5 суток" },
  { hours: 168, label: "Неделя" },
];

type Period = { startMs: number; endMs: number };

export function factionView(period: Period): { content: string; components: ActionRowBuilder<ButtonBuilder>[] } {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < SITE_FACTIONS.length; i += 5) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        SITE_FACTIONS.slice(i, i + 5).map((f) => new ButtonBuilder().setCustomId(`as_f_${f.code}`).setLabel(f.name).setStyle(ButtonStyle.Secondary))
      )
    );
  }
  rows.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("as_period").setLabel("Изменить период").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("as_cancel").setLabel("Закончить сессию").setStyle(ButtonStyle.Danger)
    )
  );
  return {
    content: `Период: **${describePeriod(period)}**\nВыберите фракцию для анализа. Если фракция не будет выбрана в течение 10 минут, сессия закроется автоматически.`,
    components: rows,
  };
}

export function periodView(period: Period): { content: string; components: ActionRowBuilder<ButtonBuilder>[] } {
  const preset = PERIOD_PRESETS.map((p) => new ButtonBuilder().setCustomId(`as_p_${p.hours}`).setLabel(p.label).setStyle(ButtonStyle.Secondary));
  return {
    content: `Текущий период: **${describePeriod(period)}**\nВыберите готовый (считается от текущего момента, до 7 суток) или задайте свой.`,
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(preset.slice(0, 5)),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...preset.slice(5),
        new ButtonBuilder().setCustomId("as_p_custom").setLabel("Свой период").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("as_p_back").setLabel("◀ Назад").setStyle(ButtonStyle.Secondary)
      ),
    ],
  };
}

/**
 * Выбор фракции кнопками. Тут же можно сменить период: готовые варианты или свои даты в окне ввода.
 * period меняется на месте; onPeriodChanged обновляет приветственное сообщение с периодом.
 */
async function selectFaction(
  channel: TextChannel,
  ownerId: string,
  signal: AbortSignal,
  period: Period,
  onPeriodChanged: () => Promise<void>
): Promise<SiteFaction | null> {
  const first = factionView(period);
  const msg = await channel.send({ content: first.content, components: first.components });

  return new Promise<SiteFaction | null>((resolve) => {
    const collector = msg.createMessageComponentCollector({
      filter: (i) => i.user.id === ownerId,
      componentType: ComponentType.Button,
      idle: FACTION_SELECT_TIMEOUT_MS,
    });
    let result: SiteFaction | null = null;
    const detachAbort = stopOnAbort(signal, () => collector.stop("force-closed"));

    const setPeriod = async (next: Period) => {
      period.startMs = next.startMs;
      period.endMs = next.endMs;
      await onPeriodChanged().catch((err) => console.error("[autosliv] Не удалось обновить сообщение с периодом:", err));
    };

    collector.on("collect", async (interaction) => {
      try {
        const id = interaction.customId;
        if (id === "as_cancel") {
          await interaction.update({ content: "Сессия закрыта по вашему запросу.", components: [] });
          collector.stop("cancelled");
          return;
        }
        if (id === "as_period") return void (await interaction.update(periodView(period)));
        if (id === "as_p_back") return void (await interaction.update(factionView(period)));
        if (id.startsWith("as_p_") && id !== "as_p_custom") {
          const hours = Number(id.slice("as_p_".length));
          if (!PERIOD_PRESETS.some((p) => p.hours === hours)) return;
          const now = Date.now();
          await setPeriod({ startMs: now - hours * 60 * MINUTE_MS, endMs: now });
          return void (await interaction.update(factionView(period)));
        }
        if (id === "as_p_custom") {
          await interaction.showModal(
            buildModal("as_p_modal", "Свой период (МСК, до 7 суток)", [
              { id: "from", label: "Начало: дд.мм.гггг или дд.мм.гггг чч:мм", value: formatDateTime(period.startMs), required: true, maxLength: 20 },
              { id: "to", label: "Конец (пусто — сейчас)", placeholder: "дд.мм.гггг или дд.мм.гггг чч:мм", maxLength: 20 },
            ])
          );
          const submit = await interaction
            .awaitModalSubmit({ time: 5 * 60_000, filter: (m) => m.customId === "as_p_modal" && m.user.id === ownerId })
            .catch(() => null);
          if (!submit) return; // окно закрыли, ничего не вводя
          const res = computePeriod({ fromRaw: submit.fields.getTextInputValue("from").trim(), toRaw: submit.fields.getTextInputValue("to").trim() || null }, Date.now());
          if ("error" in res) {
            await submit.reply({ content: `❌ ${res.error}`, ephemeral: true });
            return;
          }
          await setPeriod(res);
          if (submit.isFromMessage()) await submit.update(factionView(period));
          else await submit.reply({ content: `Период изменён: ${describePeriod(period)}`, ephemeral: true });
          return;
        }
        const faction = SITE_FACTIONS.find((f) => `as_f_${f.code}` === id);
        if (!faction) return;
        result = faction;
        await interaction.update({ content: `Фракция: **${faction.name}** · Период: **${describePeriod(period)}**`, components: [] });
        collector.stop("selected");
      } catch (err) {
        console.error("[autosliv] Не удалось обработать нажатие при выборе фракции:", err);
      }
    });

    collector.on("end", async (_c, reason) => {
      detachAbort();
      if (reason === "time" || reason === "idle") await msg.edit({ content: "⏱️ Фракция не выбрана в течение 10 минут — сессия закрыта.", components: [] }).catch(() => {});
      else if (reason === "force-closed") await msg.edit({ content: first.content, components: [] }).catch(() => {});
      resolve(result);
    });
  });
}

async function confirmStart(channel: TextChannel, ownerId: string, signal: AbortSignal, text: string): Promise<boolean> {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("as_go").setLabel("Начать скачивание").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("as_no").setLabel("Отмена").setStyle(ButtonStyle.Danger)
  );
  const msg = await channel.send({ content: text, components: [row] });
  return new Promise<boolean>((resolve) => {
    const collector = msg.createMessageComponentCollector({ filter: (i) => i.user.id === ownerId, componentType: ComponentType.Button, time: FACTION_SELECT_TIMEOUT_MS });
    let go = false;
    const detachAbort = stopOnAbort(signal, () => collector.stop("force-closed"));
    collector.on("collect", async (interaction) => {
      try {
        go = interaction.customId === "as_go";
        await interaction.update({ content: go ? `${text}\n\n▶ Запускаю.` : "Сессия закрыта по вашему запросу.", components: [] });
        collector.stop("done");
      } catch (err) {
        console.error("[autosliv] Не удалось обработать подтверждение:", err);
      }
    });
    collector.on("end", async (_c, reason) => {
      detachAbort();
      if (reason === "time") await msg.edit({ content: "⏱️ Запуск не подтверждён в течение 10 минут — сессия закрыта.", components: [] }).catch(() => {});
      else if (reason === "force-closed") await msg.edit({ content: text, components: [] }).catch(() => {});
      resolve(go);
    });
  });
}

// ===================== СЕССИЯ =====================

async function runAutoSession(
  client: Client,
  channel: TextChannel,
  session: Session,
  signal: AbortSignal,
  period: { startMs: number; endMs: number },
  onPeriodChanged: () => Promise<void>
): Promise<void> {
  const faction = await selectFaction(channel, session.ownerId, signal, period, onPeriodChanged);
  if (!faction) {
    session.step = "done";
    return;
  }
  session.faction = faction.analyzerId;
  session.step = "await_admin_name";
  if (signal.aborted) { session.step = "done"; return; }

  const adminName = await collectSingleMessage(channel, session.ownerId, signal, "Введите вашу фамилию/ник для команд наказания:");
  session.adminName = adminName || "Admin";
  if (signal.aborted) { session.step = "done"; return; }

  const ok = await confirmStart(
    channel,
    session.ownerId,
    signal,
    [
      "**Проверьте запрос**",
      `• Фракция: **${faction.name}**`,
      `• Период: **${describePeriod(period)}**`,
      `• Ник для команд наказания: **${session.adminName}**`,
      `• После запуска следующий автослив у вас будет доступен через ${COOLDOWN_MS / 3_600_000} часов (если запрос сорвётся не по вашей вине, лимит вернётся).`,
      "• Скачивание может занять от нескольких минут до часа. Если в это время сайт понадобится плановой проверке, скачивание встанет на паузу и продолжится само.",
    ].join("\n")
  );
  if (!ok || signal.aborted) {
    session.step = "done";
    return;
  }

  // Автослив могли выключить, пока шёл выбор: тогда лимит не тратим.
  if (!isEnabled()) {
    await channel.send(`${DISABLED_TEXT}\nСессия закрыта.`);
    session.step = "done";
    return;
  }

  // Лимит могли занять другим способом, пока мы ждали подтверждения.
  const left = cooldownLeftMs(session.ownerId);
  if (left > 0) {
    await channel.send(`⏳ Следующий автослив будет доступен через ${formatLeft(left)}. Сессия закрыта.`);
    session.step = "done";
    return;
  }

  const jobId = `${session.channelId}`;
  markStarted(session.ownerId);
  registerJob(jobId, { channelId: channel.id, ownerId: session.ownerId, startedAt: Date.now() });
  session.step = "downloading";

  const refund = () => resetLimit(session.ownerId);
  let statusMsg: Message | null = null;
  let lastStatus = "";
  const reporter: JobReporter = {
    async status(text) {
      if (text === lastStatus) return;
      lastStatus = text;
      if (!statusMsg) statusMsg = await channel.send(text);
      else await statusMsg.edit(text);
    },
    async notice(text) {
      await channel.send(text);
    },
  };

  try {
    const downloaded = await downloadLogs({
      jobId,
      faction,
      startMs: period.startMs,
      endMs: period.endMs,
      serverId: getSettings().siteServerId,
      signal,
      io: new ClientIO(client, process.env.WH_OWNER_ID!.trim()),
      reporter,
    });

    session.step = "processing";
    const combined = readCombinedLogs(downloaded.dir);
    if (!combined.factionLog) {
      await channel.send(
        `⚠️ В логах фракции **${faction.name}** за этот период нет ни одного «Берет/Создает» — анализировать нечего. Лимит возвращён, можно запустить заново с другим периодом.`
      );
      refund();
      session.step = "done";
      return;
    }
    if (!combined.placementLogs.length) {
      await channel.send("⚠️ В логах размещений за этот период не нашлось ни одной подходящей записи (оружие, патроны, аптечки) — анализ невозможен. Лимит возвращён.");
      refund();
      session.step = "done";
      return;
    }

    const summary = downloaded.stats.map((s) => `${s.label}: ${s.rowsRead.toLocaleString("ru-RU")} строк, нужных ${s.rowsKept.toLocaleString("ru-RU")}`).join("; ");
    await channel.send(`📦 Логи скачаны. ${summary}.`);

    const processingMsg = await channel.send("🔎 Анализирую логи... (0 сек)");
    let progress: AnalysisProgress = { stage: "faction_log", done: 0, total: 1 };
    const startedAt = Date.now();
    const renderStatus = (prefix: string) => {
      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      const pct = progress.total > 1 ? ` ${Math.round((progress.done / progress.total) * 100)}%` : "";
      return `${prefix} (${STAGE_LABELS[progress.stage]}${pct}, ${elapsed} сек)`;
    };
    const progressTimer = setInterval(() => {
      processingMsg.edit(renderStatus("🔎 Анализирую логи...")).catch(() => {});
    }, 4000);

    let result: Awaited<ReturnType<typeof runAnalysis>>;
    try {
      result = await runExclusive(async (hadToWait) => {
        if (hadToWait) await processingMsg.edit("⏳ Сейчас выполняется другой анализ — этот начнётся сразу после него...").catch(() => {});
        return runAnalysis(
          {
            factionLogContent: combined.factionLog,
            placementLogContents: combined.placementLogs,
            selectedFaction: faction.analyzerId,
            adminName: session.adminName!,
            timeWindowMinutes: TIME_WINDOW_MINUTES,
            checkedVia: "autosliv",
          },
          (info) => {
            progress = info;
          }
        );
      });
    } catch (err) {
      clearInterval(progressTimer);
      await processingMsg.edit("❌ Ошибка при анализе логов. Сессия завершена без результата. Лимит возвращён.").catch(() => {});
      console.error("[autosliv] analysis failed:", err);
      refund();
      session.step = "done";
      return;
    }
    clearInterval(progressTimer);

    await processingMsg.edit(
      result.players.length
        ? `✅ Готово. Нарушителей: **${result.players.length}**, предметов: **${result.totalItems}**` +
            (result.totalAmmo ? `, патронов: **${result.totalAmmo}**` : "") +
            (result.totalMedkits ? `, аптечек: **${result.totalMedkits}**` : "") +
            "."
        : "✅ Готово. Сливов не обнаружено."
    );
    await channel.send({ files: [{ attachment: Buffer.from(result.txtReport, "utf-8"), name: `report_${faction.analyzerId}_${Date.now()}.txt` }] });
    session.step = "done";
  } catch (err) {
    if (err instanceof JobAbortedError) {
      await channel.send("🛑 Скачивание остановлено, скачанное удалено.").catch(() => {});
    } else {
      console.error("[autosliv] Сбой скачивания:", err);
      refund();
      await channel
        .send(`❌ Не удалось собрать логи: ${describeJobError(err)}\nЛимит возвращён — можно запустить заново командой \`/autosliv\`.`)
        .catch(() => {});
    }
    session.step = "done";
  } finally {
    // Всё скачанное удаляем в любом случае: после результата, ошибки или остановки.
    removeJobData(jobId);
    unregisterJob(jobId);
  }
}

// ===================== ЗАПУСК БОТА =====================

/**
 * При старте: недокачанные файлы от прерванных заданий удаляем, а тем, кто ждал результата, пишем в канал.
 * Лимит им возвращается — бот перезапустился не по их вине.
 */
export function initAutosliv(client: Client): void {
  removeAllJobData();
  const interrupted = takeInterruptedJobs();
  if (!interrupted.length) return;
  client.once(Events.ClientReady, async () => {
    for (const job of interrupted) {
      resetLimit(job.ownerId);
      try {
        const ch = await client.channels.fetch(job.channelId);
        if (ch?.isTextBased() && "send" in ch) {
          await ch.send(
            `⚠️ Бот перезапускался, пока шло скачивание логов (с ${formatDateTime(job.startedAt)} МСК): запрос прерван, скачанное удалено. Лимит возвращён — запустите \`/autosliv\` заново.`
          );
        }
      } catch (err) {
        console.error(`[autosliv] Не удалось сообщить о прерванном задании ${job.jobId}:`, err);
      }
    }
  });
}
