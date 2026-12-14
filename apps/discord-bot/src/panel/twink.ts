// ===================== ПАНЕЛЬ «ТВИНКИ» (/twink) =====================
//
// Настройки автопроверки твинков на кнопках: канал и расписание, запуск/остановка, паузы и переключатели,
// ссылки на списки участников, свои фракции. Доступ: создатель и модераторы, любой сервер.
// Старые подкоманды /twink пока работают как раньше.

import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction } from "discord.js";
import { parseTime } from "../activity/time.js";
import { parseIds } from "../activity/util.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { fmtDays, fmtTime, parseDays, renderStatus } from "../commands/twink.js";
import { describeRun, ownerId, resumeRun, startRun, stopRun } from "../twink/checker.js";
import { CATEGORY_LABEL, type Category } from "../twink/rules.js";
import { DEFAULT_LINKS, MIN_DELAY_MS, addCustomFaction, getRun, getSettings, linkFor, patchSettings, removeCustomFaction, setLink } from "../twink/store.js";
import { siteLockInfo } from "../warehouse/siteLock.js";
import { KNOWN_FACTIONS, getFactions } from "../warehouse/store.js";
import { shortFactionName } from "../logcheck/report.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { channelSelectRow, checkTextChannel, toInt } from "./shared.js";
import { btn, buildModal, clip, fail, row, show, withNote, type Screen } from "./ui.js";

const ID = "tw";
const P = `pn:${ID}:`;
const back = () => btn(`${P}home`, "◀ Назад");

// ===================== ЭКРАНЫ =====================

function homeScreen(): Screen {
  const s = getSettings();
  const lines = [
    "⚙️ **Твинки — настройки**",
    `Автопроверка: ${s.enabled ? "✅ включена" : "⏸ выключена"} · Канал: ${s.channelId ? `<#${s.channelId}>` : "**не задан**"}`,
    `Расписание: ${fmtDays(s.days) || "дни не выбраны"}, результат к ${fmtTime(s.publishMinutes)} МСК, старт за ${s.leadHours} ч`,
    `Фракции (общие со складом): ${getFactions().map((f) => shortFactionName(f.code, f.name)).join(", ") || "нет"}`,
    describeRun(),
  ];
  if (s.lastRun) lines.push(`Последняя проверка: ${s.lastRun.text.split("\n")[0].slice(0, 200)}`);
  if (!s.channelId) lines.push("⚠️ Без канала автопроверка не запускается.");
  return {
    content: lines.join("\n"),
    components: [
      row(btn(`${P}chan`, "Канал и расписание", ButtonStyle.Primary), btn(`${P}run`, "Запуск и ход", ButtonStyle.Success), btn(`${P}opts`, "Паузы и переключатели"), btn(`${P}links`, "Ссылки на списки")),
      row(btn(`${P}map`, "Свои фракции"), btn("pn:sk:fact", "Фракции (общие)"), btn(`${P}full`, "Подробный статус"), btn(`${P}toggle`, s.enabled ? "⏸ Выключить" : "▶ Включить", s.enabled ? ButtonStyle.Danger : ButtonStyle.Success)),
    ],
  };
}

function chanScreen(): Screen {
  const s = getSettings();
  const lead = (((s.publishMinutes - s.leadHours * 60) % 1440) + 1440) % 1440;
  return {
    content: [
      "⚙️ **Твинки › Канал и расписание**",
      `Канал результатов: ${s.channelId ? `<#${s.channelId}>` : "не задан"}`,
      `Дни: **${fmtDays(s.days) || "не выбраны"}** · результат к **${fmtTime(s.publishMinutes)}** МСК · проверка стартует за ${s.leadHours} ч (около ${fmtTime(lead)} МСК).`,
      "Канал с другого сервера, где есть бот, — кнопкой «Ввести ID/ссылку».",
    ].join("\n"),
    components: [channelSelectRow(`${P}chanpick`, "Выбрать канал результатов на этом сервере"), row(btn(`${P}ask:chanid`, "Ввести ID/ссылку"), btn(`${P}ask:sched`, "Изменить расписание"), btn(`${P}schedreset`, "По умолчанию"), back())],
  };
}

function factionOptions() {
  return KNOWN_FACTIONS.slice(0, 25).map((f) => ({ label: f.name.slice(0, 100), value: f.code }));
}

function runScreen(): Screen {
  const lock = siteLockInfo();
  const run = getRun();
  const select = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`${P}fsel`).setPlaceholder("Запустить проверку только для одной фракции…").addOptions(factionOptions())
  );
  return {
    content: [
      "⚙️ **Твинки › Запуск и ход проверки**",
      describeRun(),
      lock.holder ? `Сайт сейчас: «${lock.holder}»${lock.waiting.length ? `, в очереди: ${lock.waiting.join(", ")}` : ""}` : "Сайт свободен.",
      "Проверка долгая (несколько часов). Ход и результат приходят в канал результатов.",
    ].join("\n"),
    components: [select, row(btn(`${P}cf:force:all`, "Запустить все активные", ButtonStyle.Success, !!run), btn(`${P}stop`, "Остановить", ButtonStyle.Danger, !run), btn(`${P}resume`, "Продолжить", ButtonStyle.Primary, !run), back())],
  };
}

/** Проверки перед ручным запуском — те же, что у /twink → «Запуск и ход». null — всё в порядке. */
function forceProblem(only: string | null): string | null {
  const s = getSettings();
  if (getRun()) return "Проверка твинков уже идёт или стоит на паузе. Продолжите или остановите её.";
  if (!ownerId()) return "Не задан WH_OWNER_ID в .env — боту некуда присылать запрос кода входа.";
  if (!s.channelId) return "Не задан канал для результатов.";
  const factions = only ? KNOWN_FACTIONS.filter((f) => f.code === only) : getFactions();
  if (!factions.length) return "Не выбрано ни одной фракции (кнопка «Фракции» здесь или в `/sklad`).";
  const noLink = factions.filter((f) => !linkFor(f.code));
  if (noLink.length) return `Нет ссылки на список участников для: ${noLink.map((f) => f.name).join(", ")} (раздел «Ссылки на списки»).`;
  return null;
}

function forceConfirm(only: string | null): Screen {
  const s = getSettings();
  const factions = only ? KNOWN_FACTIONS.filter((f) => f.code === only) : getFactions();
  const lock = siteLockInfo();
  return {
    content:
      `**Запустить проверку твинков сейчас?**\n${only ? "Только фракция" : "Фракции"}: ${factions.map((f) => f.name).join(", ")}.\n` +
      `Проверка долгая (пауза ${s.delayMs} мс перед каждым нажатием — это несколько часов). Ход и результат придут в <#${s.channelId}>.` +
      (lock.holder ? `\nСейчас на сайте работает «${lock.holder}» — проверка встанет в очередь и стартует сразу после неё.` : ""),
    components: [row(btn(`${P}do:force:${only ?? "all"}`, "Подтвердить", ButtonStyle.Danger), btn(`${P}run`, "Отмена"))],
  };
}

function optsScreen(): Screen {
  const s = getSettings();
  return {
    content: [
      "⚙️ **Твинки › Паузы и переключатели**",
      `Пауза перед каждым нажатием «(ч)»: ${s.delayMs} мс + случайно до ${s.jitterMs} мс (меньше ${MIN_DELAY_MS} мс нельзя). Ожидание окна: ${s.waitModalMs} мс. Действует и на идущую проверку.`,
      `После «by» в строках offwarn: **${s.nickname}**`,
      `Пропуск уже встреченных ID: ${s.skipSeen ? "да (быстрее)" : "нет"} · Результат в блоке кода: ${s.codeBlock ? "да" : "нет"}`,
      `Сообщение о ходе проверки обновляется раз в ${s.progressSeconds} с.`,
    ].join("\n"),
    components: [
      row(btn(`${P}skip`, s.skipSeen ? "Пропуск ID: да ✅" : "Пропуск ID: нет ❌"), btn(`${P}code`, s.codeBlock ? "Блок кода: да ✅" : "Блок кода: нет ❌")),
      row(btn(`${P}ask:delay`, "Паузы…"), btn(`${P}ask:nick`, "Ник после by…"), btn(`${P}ask:prog`, "Обновление хода…"), back()),
    ],
  };
}

function linksScreen(): Screen {
  const select = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`${P}lsel`).setPlaceholder("Выбрать фракцию, чтобы посмотреть или изменить ссылку").addOptions(factionOptions())
  );
  const missing = KNOWN_FACTIONS.filter((f) => !linkFor(f.code)).map((f) => f.name);
  return {
    content: ["⚙️ **Твинки › Ссылки на списки участников**", missing.length ? `⚠️ Нет ссылки у: ${missing.join(", ")}` : "Ссылки есть у всех известных фракций."].join("\n"),
    components: [select, row(back())],
  };
}

function linkScreen(code: string): Screen {
  const name = KNOWN_FACTIONS.find((f) => f.code === code)?.name ?? code;
  const def = DEFAULT_LINKS[code];
  return {
    content: [`⚙️ **Твинки › Ссылка «${name}»**`, `Сейчас: ${linkFor(code) ?? "не задана"}`, def ? `По умолчанию: ${def}` : "Ссылки по умолчанию для этой фракции нет."].join("\n"),
    components: [row(btn(`${P}ask:link:${code}`, "Изменить ссылку", ButtonStyle.Primary), btn(`${P}linkreset:${code}`, "По умолчанию"), btn(`${P}links`, "◀ К ссылкам"))],
  };
}

function mapScreen(): Screen {
  const entries = Object.entries(getSettings().customFactions);
  const components: ActionRowBuilder<any>[] = [];
  if (entries.length) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`${P}mrm`).setPlaceholder("Убрать добавленную фракцию").addOptions(entries.slice(0, 25).map(([n, f]) => ({ label: n.slice(0, 100), value: n.slice(0, 100), description: `${CATEGORY_LABEL[f.category]}, код ${f.code}`.slice(0, 100) })))
      )
    );
  }
  components.push(row(btn(`${P}ask:madd`, "➕ Добавить фракцию", ButtonStyle.Success), back()));
  return {
    content: [
      "⚙️ **Твинки › Свои фракции** (неизвестные боту: к какой категории отнести)",
      ...(entries.length ? entries.map(([n, f]) => `• ${n} — ${CATEGORY_LABEL[f.category]}, код ${f.code}`) : ["Своих фракций нет — только встроенные списки."]),
    ].join("\n"),
    components,
  };
}

// ===================== МАРШРУТИЗАЦИЯ =====================

async function applyChannel(client: ButtonInteraction["client"], channelId: string): Promise<{ ok: boolean; text: string }> {
  const res = await checkTextChannel(client, channelId);
  if (!res.ok) return res;
  patchSettings({ guildId: res.guildId, channelId: res.id });
  return { ok: true, text: `Результаты проверки твинков теперь приходят в <#${res.id}> (сервер «${res.guildName}»).` };
}

function parseCategory(raw: string): Category | null {
  const t = raw.trim().toLowerCase();
  if (/^(crime|крим|криминал)/.test(t)) return "crime";
  if (/^(state|гос)/.test(t)) return "state";
  if (/^(special|особ)/.test(t)) return "special";
  return null;
}

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1] = args;
  if (action === "m") return handleModal(interaction as ModalSubmitInteraction, a1, args[2]);
  if (action === "ask") return handleAsk(interaction as ButtonInteraction, a1, args[2]);

  if (action === "chanpick" && interaction.isChannelSelectMenu()) {
    const res = await applyChannel(interaction.client, interaction.values[0]);
    return res.ok ? show(interaction, withNote(chanScreen(), `✅ ${res.text}`)) : fail(interaction, res.text);
  }
  if (interaction.isStringSelectMenu()) {
    const v = interaction.values[0];
    if (action === "fsel") {
      const problem = forceProblem(v);
      return problem ? fail(interaction, problem) : show(interaction, forceConfirm(v));
    }
    if (action === "lsel") return show(interaction, linkScreen(v));
    if (action === "mrm") return show(interaction, withNote(mapScreen(), removeCustomFaction(v) ? `✅ «${v}» убрана из добавленных.` : "Такой добавленной фракции нет."));
    return;
  }

  switch (action) {
    case "home":
      return show(interaction, homeScreen());
    case "full":
      return show(interaction, { content: renderStatus(), components: [row(back())] });
    case "toggle": {
      const enable = !getSettings().enabled;
      patchSettings({ enabled: enable });
      return show(interaction, withNote(homeScreen(), enable ? "✅ Автопроверка твинков включена." : `⏸ Автопроверка выключена.${getRun() ? " Идущая проверка доработает до конца." : ""} Ручной запуск остаётся.`));
    }
    case "chan":
      return show(interaction, chanScreen());
    case "schedreset":
      patchSettings({ days: [3, 0], publishMinutes: 540, leadHours: 3 });
      return show(interaction, withNote(chanScreen(), "✅ Расписание по умолчанию: ср и вс, результат к 09:00, старт за 3 часа."));
    case "run":
      return show(interaction, runScreen());
    case "cf": {
      const only = args[2] === "all" ? null : args[2];
      const problem = forceProblem(only);
      return problem ? fail(interaction, problem) : show(interaction, forceConfirm(only));
    }
    case "do": {
      const only = args[2] === "all" ? null : args[2];
      const problem = forceProblem(only);
      if (problem) return fail(interaction, problem);
      const res = startRun(interaction.client, { kind: "manual", runId: `manual-${Date.now()}`, startedBy: interaction.user.id, onlyFactions: only ? [only] : undefined });
      return show(interaction, withNote(runScreen(), res.ok ? `✅ Запустил. Ход проверки — в <#${getSettings().channelId}>.` : `❌ ${res.reason}`));
    }
    case "stop": {
      const res = await stopRun(interaction.client);
      return show(interaction, withNote(runScreen(), res.ok ? `✅ ${res.text}` : `❌ ${res.reason}`));
    }
    case "resume": {
      const res = resumeRun(interaction.client);
      return show(interaction, withNote(runScreen(), res.ok ? "✅ Продолжаю проверку с того же места. Если сайт попросит код Google Authenticator, бот напишет владельцу в личку." : `❌ ${res.reason}`));
    }
    case "opts":
      return show(interaction, optsScreen());
    case "skip":
      patchSettings({ skipSeen: !getSettings().skipSeen });
      return show(interaction, optsScreen());
    case "code":
      patchSettings({ codeBlock: !getSettings().codeBlock });
      return show(interaction, optsScreen());
    case "links":
      return show(interaction, linksScreen());
    case "linkreset": {
      setLink(a1, null);
      return show(interaction, withNote(linkScreen(a1), DEFAULT_LINKS[a1] ? "✅ Возвращена ссылка по умолчанию." : "Ссылки по умолчанию нет — задайте свою."));
    }
    case "map":
      return show(interaction, mapScreen());
  }
}

async function handleAsk(i: ButtonInteraction, kind: string, arg: string): Promise<void> {
  const s = getSettings();
  switch (kind) {
    case "chanid":
      return void (await i.showModal(buildModal(`${P}m:chanid`, "Канал результатов по ID", [{ id: "value", label: "ID канала или ссылка на него", placeholder: "можно с другого сервера, где есть бот", required: true }])));
    case "sched":
      return void (
        await i.showModal(
          buildModal(`${P}m:sched`, "Расписание твинков (МСК)", [
            { id: "days", label: "Дни недели (пн вт ср чт пт сб вс)", value: s.days.length ? fmtDays(s.days).replace(/, /g, " ") : "", placeholder: "ср вс", required: true },
            { id: "time", label: "Результат готов к (чч:мм)", value: fmtTime(s.publishMinutes), required: true, maxLength: 5 },
            { id: "lead", label: "За сколько часов начинать (1–12)", value: String(s.leadHours), required: true, maxLength: 2 },
          ])
        )
      );
    case "delay":
      return void (
        await i.showModal(
          buildModal(`${P}m:delay`, "Паузы проверки", [
            { id: "delay", label: `Пауза перед нажатием, мс (≥${MIN_DELAY_MS})`, value: String(s.delayMs), required: true, maxLength: 5 },
            { id: "jitter", label: "Случайная добавка, мс (0–10000)", value: String(s.jitterMs), required: true, maxLength: 5 },
            { id: "wait", label: "Ожидание окна, мс (500–15000)", value: String(s.waitModalMs), required: true, maxLength: 5 },
          ])
        )
      );
    case "nick":
      return void (await i.showModal(buildModal(`${P}m:nick`, "Что писать после «by»", [{ id: "name", label: "Например: фамилия", value: s.nickname, required: true, maxLength: 40 }])));
    case "prog":
      return void (await i.showModal(buildModal(`${P}m:prog`, "Обновление хода проверки", [{ id: "sec", label: "Раз в сколько секунд (10–3600)", value: String(s.progressSeconds), required: true, maxLength: 4 }])));
    case "link":
      return void (await i.showModal(buildModal(`${P}m:link:${arg}`, "Ссылка на список участников", [{ id: "url", label: "https://gta5rp.com/mi?act=faction_members…", value: linkFor(arg) ?? "", required: true, long: true, maxLength: 400 }])));
    case "madd":
      return void (
        await i.showModal(
          buildModal(`${P}m:madd`, "Добавить фракцию", [
            { id: "name", label: "Название точно как на сайте", required: true, maxLength: 60 },
            { id: "cat", label: "Категория: криминальная / государственная / особая", required: true, maxLength: 20 },
            { id: "code", label: "Короткий код в выводе (например TRD)", required: true, maxLength: 12 },
          ])
        )
      );
  }
}

async function handleModal(i: ModalSubmitInteraction, kind: string, arg: string): Promise<void> {
  const get = (id: string): string => i.fields.getTextInputValue(id).trim();
  switch (kind) {
    case "chanid": {
      const id = parseIds(get("value")).at(-1);
      if (!id) return void (await fail(i, "Не нашёл ID канала. Вставьте число или ссылку вида discord.com/channels/…/…"));
      const res = await applyChannel(i.client, id);
      return res.ok ? show(i, withNote(chanScreen(), `✅ ${res.text}`)) : fail(i, res.text);
    }
    case "sched": {
      const days = parseDays(get("days"));
      if (!days) return void (await fail(i, "Не разобрал дни. Пример: `ср вс` или `пн ср пт`."));
      const t = parseTime(get("time"));
      if (!t) return void (await fail(i, "Не разобрал время. Формат: чч:мм, например 09:00 (МСК)."));
      const lead = toInt(get("lead"), 1, 12);
      if (lead === null) return void (await fail(i, "За сколько часов начинать — число от 1 до 12."));
      const [h, m] = t.split(":").map(Number);
      patchSettings({ days, publishMinutes: h * 60 + m, leadHours: lead });
      return show(i, withNote(chanScreen(), "✅ Расписание обновлено."));
    }
    case "delay": {
      const delay = toInt(get("delay"), MIN_DELAY_MS, 60_000);
      const jitter = toInt(get("jitter"), 0, 10_000);
      const wait = toInt(get("wait"), 500, 15_000);
      if (delay === null || jitter === null || wait === null) return void (await fail(i, `Пауза ${MIN_DELAY_MS}–60000 мс, добавка 0–10000 мс, ожидание окна 500–15000 мс — только числа.`));
      patchSettings({ delayMs: delay, jitterMs: jitter, waitModalMs: wait });
      return show(i, withNote(optsScreen(), "✅ Паузы обновлены (действуют и на идущую проверку)."));
    }
    case "nick":
      patchSettings({ nickname: get("name") });
      return show(i, withNote(optsScreen(), "✅ Ник после «by» обновлён."));
    case "prog": {
      const sec = toInt(get("sec"), 10, 3600);
      if (sec === null) return void (await fail(i, "Нужно число секунд от 10 до 3600."));
      patchSettings({ progressSeconds: sec });
      return show(i, withNote(optsScreen(), "✅ Частота обновления хода сохранена."));
    }
    case "link": {
      const url = get("url");
      if (!/^https:\/\/gta5rp\.com\/mi\?[^\s]*act=faction_members[^\s]*$/.test(url)) return void (await fail(i, "Ссылка должна быть вида https://gta5rp.com/mi?act=faction_members&sid=17&faction=…"));
      setLink(arg, url);
      return show(i, withNote(linkScreen(arg), "✅ Ссылка обновлена."));
    }
    case "madd": {
      const category = parseCategory(get("cat"));
      if (!category) return void (await fail(i, "Категория: «криминальная», «государственная» или «особая»."));
      const code = get("code").toUpperCase();
      if (!/^[A-ZА-Я0-9_-]{1,12}$/.test(code)) return void (await fail(i, "Код — до 12 символов: буквы, цифры, - и _."));
      addCustomFaction(get("name"), category, code);
      return show(i, withNote(mapScreen(), `✅ Добавлено: «${get("name")}» — ${CATEGORY_LABEL[category]}, код ${code}.`));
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
