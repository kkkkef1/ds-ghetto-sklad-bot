// ===================== ПАНЕЛЬ «СКЛАД» (/sklad panel) =====================
//
// Все настройки автопроверки склада на кнопках: канал и расписание, действующие фракции, пороги (правила),
// исключения, подсчёт и вид отчёта, ручные проверки. Доступ: создатель и модераторы, любой сервер.
// Старые подкоманды /sklad пока работают как раньше.

import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
} from "discord.js";
import { addDaysToKey, formatDateTime, mskToUtcMs, parseDateInput, parseTime } from "../activity/time.js";
import { parseIds } from "../activity/util.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { shortFactionName } from "../logcheck/report.js";
import { describePeriod, formatSchedule, lastCompletedPeriod, type Period } from "../warehouse/periods.js";
import {
  DATE_CHECK_MAX_HOURS,
  ID_PATTERN,
  RULE_ID_PATTERN,
  describeRule,
  parseScheduleInput,
  renderStatus,
} from "../warehouse/skladView.js";
import {
  DEFAULT_SCHEDULE_MINUTES,
  GANG_CODES,
  KNOWN_FACTIONS,
  MAX_ACTIVE_FACTIONS,
  addExclusion,
  addRule,
  findRule,
  getExclusions,
  getFactions,
  getRules,
  getSettings,
  removeExclusion,
  removeRule,
  resetRules,
  setChannel,
  setDetailedReport,
  setEnabled,
  setFactions,
  setKitCooldown,
  setNetReturns,
  setSchedule,
  updateRule,
  type Rule,
} from "../warehouse/store.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { runForce, runManual } from "./skladRun.js";
import { btn, buildModal, clip, fail, row, show, withNote, type Screen } from "./ui.js";

const ID = "sk";
const P = `pn:${ID}:`;
const RULES_PER_PAGE = 6;
const EXCL_PER_PAGE = 10;

const back = (): ReturnType<typeof btn> => btn(`${P}home`, "◀ Назад");

// ===================== ЭКРАНЫ =====================

function homeScreen(): Screen {
  const s = getSettings();
  const lines = [
    "⚙️ **Склад — настройки**",
    `Автопроверка: ${s.enabled ? "✅ включена" : "⏸ выключена"} · Канал отчётов: ${s.channelId ? `<#${s.channelId}>` : "**не задан**"}`,
    `Расписание: ${formatSchedule(s.scheduleMinutes)} МСК · Проверено до: ${s.lastCheckedUntilMs ? `${formatDateTime(s.lastCheckedUntilMs)} МСК` : "нет данных"}`,
    `Действующие фракции: ${getFactions().map((f) => shortFactionName(f.code, f.name)).join(", ") || "нет"}`,
  ];
  if (s.lastRunSummary) {
    lines.push(`Последняя проверка (${s.lastRunSummary.ok ? "успешно" : "с ошибками"}): ${s.lastRunSummary.text.split("\n")[0].slice(0, 200)}`);
  }
  if (!s.channelId) lines.push("⚠️ Без канала отчётов автопроверка не запускается.");
  return {
    content: lines.join("\n"),
    components: [
      row(btn(`${P}chan`, "Канал и расписание", ButtonStyle.Primary), btn(`${P}fact`, "Фракции"), btn(`${P}rules:0`, "Правила"), btn(`${P}excl:0`, "Исключения")),
      row(btn(`${P}calc`, "Подсчёт и отчёт"), btn(`${P}run:0`, "Проверить сейчас", ButtonStyle.Success), btn(`${P}full`, "Подробный статус")),
      row(btn(`${P}toggle`, s.enabled ? "⏸ Выключить автопроверку" : "▶ Включить автопроверку", s.enabled ? ButtonStyle.Danger : ButtonStyle.Success)),
    ],
  };
}

function fullScreen(): Screen {
  return { content: renderStatus(), components: [row(back())] };
}

function chanScreen(): Screen {
  const s = getSettings();
  const select = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(`${P}chanpick`)
      .setPlaceholder("Выбрать канал отчётов на этом сервере")
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setMinValues(1)
      .setMaxValues(1)
  );
  return {
    content: [
      "⚙️ **Склад › Канал и расписание**",
      `Канал отчётов: ${s.channelId ? `<#${s.channelId}>` : "не задан"}`,
      `Расписание (МСК): **${formatSchedule(s.scheduleMinutes)}** — ${s.scheduleMinutes.length} периодов в сутки, проверка идёт через ~2 минуты после конца периода.`,
      "Пороги в «Правилах» действуют на один период: при смене расписания поправьте их под длину периода.",
      "Канал с другого сервера, где есть бот, — кнопкой «Ввести ID/ссылку».",
    ].join("\n"),
    components: [
      select,
      row(btn(`${P}ask:chanid`, "Ввести ID/ссылку"), btn(`${P}ask:sched`, "Изменить расписание"), btn(`${P}schedreset`, "Расписание по умолчанию"), back()),
    ],
  };
}

function factScreen(): Screen {
  const selected = new Set(getFactions().map((f) => f.code));
  const full = selected.size >= MAX_ACTIVE_FACTIONS;
  return {
    content: [
      `⚙️ **Склад › Действующие фракции** — выбрано ${selected.size} из ${MAX_ACTIVE_FACTIONS} (можно от 0 до ${MAX_ACTIVE_FACTIONS})`,
      "Настройка общая: склад, твинки и сводка по логам. Нажатие сохраняется сразу.",
      full ? "Чтобы заменить фракцию, сначала снимите одну из выбранных." : "",
      selected.size === 0 ? "⚠️ Без фракций склад, твинки и сводка по логам проверять ничего не будут." : "",
    ]
      .filter(Boolean)
      .join("\n"),
    components: [
      row(
        ...GANG_CODES.map((code) => {
          const on = selected.has(code);
          return btn(`${P}ft:${code}`, `${on ? "✅ " : ""}${shortFactionName(code, code)}`, on ? ButtonStyle.Success : ButtonStyle.Secondary, !on && full);
        })
      ),
      row(back()),
    ],
  };
}

function calcScreen(): Screen {
  const s = getSettings();
  return {
    content: [
      "⚙️ **Склад › Подсчёт и вид отчёта**",
      `Возвраты на склад: ${s.netReturns ? "вычитаются из взятого" : "не учитываются (считается только «взял»)"}`,
      `Вид отчёта: ${s.detailedReport ? "подробный (взял, вернул, наборы, пороги)" : "короткий (только превышенное)"}`,
      `Перезарядка наборов: ${s.kitCooldownCheck ? `проверка включена, подозрительно от ${s.kitCooldownViolations} нарушений` : "проверка выключена"}`,
    ].join("\n"),
    components: [
      row(
        btn(`${P}nr`, s.netReturns ? "Возвраты: вычитаются ✅" : "Возвраты: не учитываются ❌"),
        btn(`${P}dt`, s.detailedReport ? "Отчёт: подробный" : "Отчёт: короткий"),
        btn(`${P}kc`, s.kitCooldownCheck ? "Перезарядка: проверка ✅" : "Перезарядка: выкл ❌")
      ),
      row(btn(`${P}ask:kv`, `Порог нарушений: ${s.kitCooldownViolations}`), back()),
    ],
  };
}

function rulesScreen(page: number): Screen {
  const rules = getRules();
  const pages = Math.max(1, Math.ceil(rules.length / RULES_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = rules.slice(p * RULES_PER_PAGE, (p + 1) * RULES_PER_PAGE);
  const components: ActionRowBuilder<any>[] = [];
  if (slice.length) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${P}rsel`)
          .setPlaceholder("Открыть правило, чтобы изменить или удалить")
          .addOptions(slice.map((r) => ({ label: `${r.label}`.slice(0, 100), value: r.id, description: `${r.id} · лимит ${r.limit}${r.kind === "kit" ? " · набор" : ""}`.slice(0, 100) })))
      )
    );
  }
  components.push(
    row(
      btn(`${P}rules:${p - 1}`, "◀", ButtonStyle.Secondary, p === 0),
      btn(`${P}rules:${p + 1}`, "▶", ButtonStyle.Secondary, p >= pages - 1),
      btn(`${P}ask:radd`, "➕ Добавить", ButtonStyle.Success),
      btn(`${P}cf:rreset`, "Сбросить все"),
      back()
    )
  );
  return {
    content: [`⚙️ **Склад › Пороги за период** — страница ${p + 1}/${pages}`, ...slice.map(describeRule)].join("\n"),
    components,
  };
}

function ruleScreen(id: string): Screen {
  const rule = findRule(id);
  if (!rule) return withNote(rulesScreen(0), "Такого правила уже нет.");
  const universal = rule.match.includes("*");
  return {
    content: [`⚙️ **Склад › Правило «${rule.label}»**`, describeRule(rule), universal ? "Универсальное правило нельзя удалить, только менять пороги." : ""].filter(Boolean).join("\n"),
    components: [row(btn(`${P}ask:redit:${rule.id}`, "Изменить пороги", ButtonStyle.Primary), btn(`${P}cf:rdel:${rule.id}`, "Удалить", ButtonStyle.Danger, universal), btn(`${P}rules:0`, "◀ К правилам"))],
  };
}

function exclScreen(page: number): Screen {
  const items = getExclusions();
  const pages = Math.max(1, Math.ceil(items.length / EXCL_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = items.slice(p * EXCL_PER_PAGE, (p + 1) * EXCL_PER_PAGE);
  const components: ActionRowBuilder<any>[] = [];
  if (slice.length) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${P}erm`)
          .setPlaceholder("Вернуть игрока в проверку (убрать из исключений)")
          .addOptions(slice.map((e) => ({ label: `${e.characterId}${e.note ? ` — ${e.note}` : ""}`.slice(0, 100), value: e.characterId })))
      )
    );
  }
  components.push(row(btn(`${P}excl:${p - 1}`, "◀", ButtonStyle.Secondary, p === 0), btn(`${P}excl:${p + 1}`, "▶", ButtonStyle.Secondary, p >= pages - 1), btn(`${P}ask:eadd`, "➕ Добавить игрока", ButtonStyle.Success), back()));
  return {
    content: [
      `⚙️ **Склад › Исключения** (кого не проверять) — ${items.length}, страница ${p + 1}/${pages}`,
      ...(slice.length ? slice.map((e) => `• ${e.characterId}${e.note ? ` — ${e.note}` : ""}`) : ["Список пуст."]),
    ].join("\n"),
    components,
  };
}

function runScreen(post: boolean): Screen {
  const s = getSettings();
  const flag = post ? 1 : 0;
  return {
    content: [
      "⚙️ **Склад › Проверить сейчас**",
      `Результат: ${post ? "📣 в канал отчётов" : "👤 только вам"} (переключается кнопкой слева).`,
      "• **С последней проверки** — от момента «проверено до» (не больше 24 ч). Если результат идёт в канал и всё прочитано, проверка засчитывается.",
      "• **Последний период** и остальные — разовые, «проверено до» не двигают.",
      `Проверено до: ${s.lastCheckedUntilMs ? `${formatDateTime(s.lastCheckedUntilMs)} МСК` : "нет данных"}.`,
      "Если сайт попросит код Google Authenticator, бот напишет владельцу в личку. Результат придёт отдельным скрытым сообщением.",
    ].join("\n"),
    components: [
      row(btn(`${P}run:${post ? 0 : 1}`, post ? "Результат: в канал 📣" : "Результат: только мне 👤", ButtonStyle.Primary)),
      row(
        btn(`${P}go:force:${flag}`, "С последней проверки", ButtonStyle.Success),
        btn(`${P}go:last:${flag}`, "Последний период"),
        btn(`${P}ask:hours:${flag}`, "За последние N часов"),
        btn(`${P}ask:date:${flag}`, "За дату…")
      ),
      row(back()),
    ],
  };
}

function confirmScreen(text: string, yesId: string, noId: string): Screen {
  return { content: text, components: [row(btn(yesId, "Подтвердить", ButtonStyle.Danger), btn(noId, "Отмена"))] };
}

// ===================== ДЕЙСТВИЯ =====================

async function applyChannel(client: Client, channelId: string): Promise<{ ok: boolean; text: string }> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased()) {
    return { ok: false, text: `Текстовый канал с ID ${channelId} не найден. Бот должен быть на сервере, где этот канал находится.` };
  }
  const me = await channel.guild.members.fetchMe();
  const perms = channel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    return { ok: false, text: `У бота нет прав «Просмотр канала» и «Отправка сообщений» в <#${channel.id}> (сервер «${channel.guild.name}»).` };
  }
  setChannel(channel.guild.id, channel.id);
  return { ok: true, text: `Отчёты о складе теперь приходят в <#${channel.id}> (сервер «${channel.guild.name}»).` };
}

const toInt = (raw: string | undefined, min: number, max: number): number | null => {
  const t = (raw ?? "").trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
};

function resolveFaction(raw: string): string | null {
  const q = raw.trim().toLowerCase();
  if (!q) return null;
  const f = KNOWN_FACTIONS.find((k) => k.code.toLowerCase() === q || k.name.toLowerCase() === q || shortFactionName(k.code, k.name).toLowerCase() === q);
  return f?.code ?? null;
}

// ===================== МАРШРУТИЗАЦИЯ =====================

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1, a2] = args;

  // ---------- окна ----------
  if (action === "m") return handleModal(interaction as ModalSubmitInteraction, a1, a2, args[3]);
  if (action === "ask") return handleAsk(interaction as ButtonInteraction, a1, a2);

  // ---------- выпадающие списки ----------
  if (action === "chanpick" && interaction.isChannelSelectMenu()) {
    const res = await applyChannel(interaction.client, interaction.values[0]);
    return res.ok ? show(interaction, withNote(chanScreen(), `✅ ${res.text}`)) : fail(interaction, res.text);
  }
  if (action === "rsel" && interaction.isStringSelectMenu()) return show(interaction, ruleScreen(interaction.values[0]));
  if (action === "erm" && interaction.isStringSelectMenu()) {
    const id = interaction.values[0];
    return show(interaction, withNote(exclScreen(0), removeExclusion(id) ? `✅ Игрок ${id} снова проверяется.` : "Его уже нет в исключениях."));
  }

  // ---------- кнопки ----------
  switch (action) {
    case "home":
      return show(interaction, homeScreen());
    case "toggle": {
      const enable = !getSettings().enabled;
      setEnabled(enable);
      const note = enable
        ? "✅ Автопроверка включена. Если после последнего периода прошло меньше 3 часов и он не проверен, бот проверит его сам — может прийти запрос кода в личку."
        : "⏸ Автопроверка выключена: по расписанию бот на сайт не заходит. Ручные проверки работают.";
      return show(interaction, withNote(homeScreen(), note));
    }
    case "full":
      return show(interaction, fullScreen());
    case "chan":
      return show(interaction, chanScreen());
    case "schedreset":
      setSchedule(DEFAULT_SCHEDULE_MINUTES);
      return show(interaction, withNote(chanScreen(), "✅ Расписание по умолчанию: 00:00, 06:00, 12:00, 18:00."));
    case "fact":
      return show(interaction, factScreen());
    case "ft": {
      const code = a1;
      const now = new Set(getFactions().map((f) => f.code));
      if (now.has(code)) now.delete(code);
      else if (now.size < MAX_ACTIVE_FACTIONS) now.add(code);
      else return fail(interaction, `Можно выбрать не больше ${MAX_ACTIVE_FACTIONS} фракций — сначала снимите одну.`);
      setFactions([...now]);
      return show(interaction, factScreen());
    }
    case "calc":
      return show(interaction, calcScreen());
    case "nr":
      setNetReturns(!getSettings().netReturns);
      return show(interaction, calcScreen());
    case "dt":
      setDetailedReport(!getSettings().detailedReport);
      return show(interaction, calcScreen());
    case "kc":
      setKitCooldown(!getSettings().kitCooldownCheck, undefined);
      return show(interaction, calcScreen());
    case "rules":
      return show(interaction, rulesScreen(Number(a1) || 0));
    case "rule":
      return show(interaction, ruleScreen(a1));
    case "cf":
      if (a1 === "rreset") {
        return show(interaction, confirmScreen("**Вернуть все пороги склада к значениям по умолчанию?**\nВсе ваши изменения порогов и добавленные правила пропадут.", `${P}do:rreset`, `${P}rules:0`));
      }
      if (a1 === "rdel") {
        const rule = findRule(a2);
        if (!rule) return show(interaction, withNote(rulesScreen(0), "Такого правила уже нет."));
        return show(interaction, confirmScreen(`**Удалить правило «${rule.label}» (${rule.id})?**`, `${P}do:rdel:${rule.id}`, `${P}rule:${rule.id}`));
      }
      return;
    case "do":
      if (a1 === "rreset") {
        resetRules();
        return show(interaction, withNote(rulesScreen(0), "✅ Все пороги возвращены к значениям по умолчанию."));
      }
      if (a1 === "rdel") {
        const ok = removeRule(a2);
        return show(interaction, withNote(rulesScreen(0), ok ? "✅ Правило удалено." : "Не удалось: такого правила нет или оно универсальное."));
      }
      return;
    case "excl":
      return show(interaction, exclScreen(Number(a1) || 0));
    case "run":
      return show(interaction, runScreen(a1 === "1"));
    case "go": {
      const post = a2 === "1";
      if (a1 === "force") return void (await runForce(interaction as ButtonInteraction, post));
      if (a1 === "last") {
        const period = lastCompletedPeriod(Date.now());
        return void (await runManual(interaction as ButtonInteraction, period, post));
      }
      return;
    }
  }
}

/** Кнопки, которые открывают окно ввода. */
async function handleAsk(interaction: ButtonInteraction, kind: string, arg: string): Promise<void> {
  const s = getSettings();
  switch (kind) {
    case "chanid":
      return void (await interaction.showModal(buildModal(`${P}m:chanid`, "Канал отчётов по ID", [{ id: "value", label: "ID канала или ссылка на него", placeholder: "можно с другого сервера, где есть бот", required: true }])));
    case "sched":
      return void (
        await interaction.showModal(
          buildModal(`${P}m:sched`, "Расписание проверок (МСК)", [{ id: "times", label: "Время окончания периодов", value: formatSchedule(s.scheduleMinutes).replace(/, /g, " "), placeholder: "0 6 12 18   или   02:00 14:30", required: true }])
        )
      );
    case "kv":
      return void (await interaction.showModal(buildModal(`${P}m:kv`, "Порог нарушений перезарядки", [{ id: "n", label: "Сколько нарушений считать подозрительным (1–50)", value: String(s.kitCooldownViolations), required: true, maxLength: 3 }])));
    case "radd":
      return void (
        await interaction.showModal(
          buildModal(`${P}m:radd`, "Новое правило", [
            { id: "id", label: "Короткое имя латиницей (rifle)", required: true, maxLength: 24 },
            { id: "title", label: "Название в отчёте", required: true, maxLength: 40 },
            { id: "match", label: "Часть названия через запятую", placeholder: "карабин, rifle", required: true },
            { id: "limit", label: "Лимит за период (0 — не проверять)", value: "10", required: true, maxLength: 6 },
            { id: "kit", label: "Это набор? (да — набор, пусто — предмет)", required: false, maxLength: 3 },
          ])
        )
      );
    case "redit": {
      const rule = findRule(arg);
      if (!rule) return void (await fail(interaction, "Такого правила уже нет."));
      return void (
        await interaction.showModal(
          buildModal(`${P}m:redit:${rule.id}`, `Пороги: ${rule.label}`.slice(0, 45), [
            { id: "limit", label: "Лимит за период (0 — не проверять)", value: String(rule.limit), required: true, maxLength: 6 },
            { id: "bc", label: "Всплеск: сколько штук (0 — выключить)", value: String(rule.burstCount), required: true, maxLength: 5 },
            { id: "bm", label: "Всплеск: за сколько минут (1–120)", value: String(rule.burstMinutes || 3), required: true, maxLength: 3 },
          ])
        )
      );
    }
    case "eadd":
      return void (
        await interaction.showModal(
          buildModal(`${P}m:eadd`, "Не проверять игрока", [
            { id: "id", label: "ID персонажа (число в скобках в логах)", required: true, maxLength: 12 },
            { id: "note", label: "Заметка: кто это", required: false, maxLength: 80 },
          ])
        )
      );
    case "hours":
      return void (await interaction.showModal(buildModal(`${P}m:hours:${arg}`, "Проверка за последние часы", [{ id: "h", label: "За сколько последних часов (1–24)", value: "6", required: true, maxLength: 2 }])));
    case "date":
      return void (
        await interaction.showModal(
          buildModal(`${P}m:date:${arg}`, "Проверка за дату", [
            { id: "date", label: "Дата начала (дд.мм.гггг)", required: true, maxLength: 10 },
            { id: "from", label: "Время начала МСК (чч:мм, пусто — 00:00)", maxLength: 5 },
            { id: "to", label: "Время конца МСК (чч:мм, пусто — 00:00)", maxLength: 5 },
            { id: "end", label: "Дата конца, если окно больше суток", maxLength: 10 },
            { id: "faction", label: "Только эта фракция (пусто — все)", placeholder: "например Bloods", maxLength: 40 },
          ])
        )
      );
  }
}

/** Отправка окон ввода. */
async function handleModal(i: ModalSubmitInteraction, kind: string, arg: string, arg2: string): Promise<void> {
  const get = (id: string): string => i.fields.getTextInputValue(id).trim();
  switch (kind) {
    case "chanid": {
      const id = parseIds(get("value")).at(-1);
      if (!id) return void (await fail(i, "Не нашёл ID канала. Вставьте число или ссылку вида discord.com/channels/…/…"));
      const res = await applyChannel(i.client, id);
      return res.ok ? show(i, withNote(chanScreen(), `✅ ${res.text}`)) : fail(i, res.text);
    }
    case "sched": {
      const parsed = parseScheduleInput(get("times"));
      if (!parsed) return void (await fail(i, "Не разобрал время. Пример: `0 6 12 18` или `02:00, 14:30` (часы 0–23, минуты 0–59, МСК)."));
      setSchedule(parsed);
      return show(i, withNote(chanScreen(), `✅ Расписание: ${formatSchedule(getSettings().scheduleMinutes)} МСК.`));
    }
    case "kv": {
      const n = toInt(get("n"), 1, 50);
      if (n === null) return void (await fail(i, "Нужно число от 1 до 50."));
      setKitCooldown(undefined, n);
      return show(i, withNote(calcScreen(), `✅ Порог нарушений перезарядки: ${n}.`));
    }
    case "radd": {
      const id = get("id").toLowerCase();
      if (!RULE_ID_PATTERN.test(id)) return void (await fail(i, "Короткое имя: 2–24 символа, латиница, цифры, - и _."));
      const match = get("match").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!match.length) return void (await fail(i, "Укажите хотя бы одну часть названия."));
      const limit = toInt(get("limit"), 0, 100000);
      if (limit === null) return void (await fail(i, "Лимит — число от 0 до 100000."));
      const kit = /^(да|д|yes|y|1|набор)$/i.test(get("kit"));
      const rule: Rule = { id, label: get("title").slice(0, 40), kind: kit ? "kit" : "item", match, limit, burstCount: 0, burstMinutes: 0 };
      if (!addRule(rule)) return void (await fail(i, "Правило с таким именем уже есть."));
      return show(i, withNote(ruleScreen(id), "✅ Правило добавлено (проверяется раньше универсального «прочее»). Всплеск можно задать кнопкой «Изменить пороги»."));
    }
    case "redit": {
      const rule = findRule(arg);
      if (!rule) return void (await fail(i, "Такого правила уже нет."));
      const limit = toInt(get("limit"), 0, 100000);
      const bc = toInt(get("bc"), 0, 10000);
      const bm = toInt(get("bm"), 1, 120);
      if (limit === null || bc === null || bm === null) return void (await fail(i, "Лимит 0–100000, всплеск (штук) 0–10000, всплеск (минут) 1–120 — только числа."));
      updateRule(rule.id, { limit, burstCount: bc, burstMinutes: bc > 0 ? bm : 0 });
      return show(i, withNote(ruleScreen(rule.id), "✅ Пороги обновлены."));
    }
    case "eadd": {
      const id = get("id");
      if (!ID_PATTERN.test(id)) return void (await fail(i, "ID персонажа — число (то, что в скобках после ника в логах)."));
      const added = addExclusion(id, get("note").slice(0, 80));
      return show(i, withNote(exclScreen(0), added ? `✅ Игрок ${id} больше не проверяется.` : "Он уже в исключениях."));
    }
    case "hours": {
      const h = toInt(get("h"), 1, 24);
      if (h === null) return void (await fail(i, "Нужно число часов от 1 до 24."));
      const now = Date.now();
      return void (await runManual(i, { key: `manual-${now}`, startMs: now - h * 3_600_000, endMs: now }, arg === "1"));
    }
    case "date": {
      const now = Date.now();
      const startKey = parseDateInput(get("date"), now);
      if (!startKey) return void (await fail(i, "Не разобрал дату. Формат: дд.мм.гггг, например 12.11.2026."));
      const from = parseTime(get("from") || "00:00");
      const to = parseTime(get("to") || "00:00");
      if (!from || !to) return void (await fail(i, "Не разобрал время. Формат: чч:мм, например 18:00."));
      const endRaw = get("end");
      const endKey = endRaw ? parseDateInput(endRaw, now) : null;
      if (endRaw && !endKey) return void (await fail(i, "Не разобрал дату конца. Формат: дд.мм.гггг."));
      const factionRaw = get("faction");
      const faction = factionRaw ? resolveFaction(factionRaw) : null;
      if (factionRaw && !faction) return void (await fail(i, `Не знаю такую фракцию: «${factionRaw}». Пишите название как в списке (например Bloods, Мексиканская Мафия).`));

      const startMs = mskToUtcMs(startKey, from);
      let endMs = mskToUtcMs(endKey ?? startKey, to);
      if (endMs <= startMs) {
        if (endKey) return void (await fail(i, "Конец окна раньше или равен началу."));
        endMs = mskToUtcMs(addDaysToKey(startKey, 1), to);
      }
      if (startMs >= now) return void (await fail(i, "Это время ещё не наступило — логов за него нет."));
      const notes: string[] = [];
      if (endMs > now) {
        endMs = now;
        notes.push("Конец окна в будущем — проверяю до текущего момента.");
      }
      if (endMs - startMs > DATE_CHECK_MAX_HOURS * 3_600_000) return void (await fail(i, `Окно слишком большое (максимум ${DATE_CHECK_MAX_HOURS} ч). Разбейте на несколько проверок.`));
      const period: Period = { key: `date-${now}`, startMs, endMs };
      return void (await runManual(i, period, arg === "1", { onlyFactions: faction ? [faction] : undefined, notes }));
    }
  }
  void arg2;
}

// ===================== РЕГИСТРАЦИЯ =====================

const panel: Panel = {
  id: ID,
  allowed: (userId) => isCreatorOrModerator(userId),
  denyText: "Эта панель доступна только создателю и модераторам.",
  async open(interaction: ChatInputCommandInteraction) {
    await interaction.reply({ ...homeScreen(), content: clip(homeScreen().content), ephemeral: true, allowedMentions: { parse: [] } });
  },
  handle,
};

registerPanel(panel);
void describePeriod;
