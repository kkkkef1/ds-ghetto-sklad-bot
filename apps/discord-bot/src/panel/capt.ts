// ===================== ПАНЕЛЬ «КАПТЫ» (/capt) =====================
//
// Учёт каптов: сводка (доступна всем), источник забивов, серверы-получатели (канал и роль для пинга), поправки счётчика,
// модераторы. Настройки: создатель и модераторы, любой сервер; список модераторов меняет только создатель.
// Канал-источник забивов по-прежнему должен быть на главном сервере. Старые подкоманды /capt работают как раньше.

import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type Client, type ModalSubmitInteraction } from "discord.js";
import { CREATOR_ID, DAILY_ATTACK_DEFENSE_LIMIT, MAIN_GUILD_ID } from "../captTracker/config.js";
import { dayKeyFromDate, dayKeyFromDateString } from "../captTracker/parser.js";
import { buildSummaryContent } from "../captTracker/render.js";
import {
  addModerator,
  getDayCounts,
  getDestinations,
  getModerators,
  getSourceChannelId,
  isCreatorOrModerator,
  removeDestination,
  removeModerator,
  resetDay,
  setDestinationChannel,
  setDestinationRole,
  setFactionCounts,
  setSourceChannelId,
} from "../captTracker/store.js";
import { parseIds } from "../activity/util.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { channelSelectRow, checkTextChannel, toInt } from "./shared.js";
import { btn, buildModal, clip, fail, row, show, withNote, type Screen } from "./ui.js";

const ID = "cp";
const P = `pn:${ID}:`;
const ID_RE = /^\d{17,20}$/;
const back = () => btn(`${P}home`, "◀ Назад");
const NOT_ALLOWED = "Настройки каптов доступны только создателю и модераторам.";

const guildName = (client: Client, id: string): string => client.guilds.cache.get(id)?.name ?? `сервер ${id} (бота там нет?)`;

// ===================== ЭКРАНЫ =====================

function homeScreen(client: Client, userId: string): Screen {
  const summaryRow = [btn(`${P}sum`, "Сводка за сегодня"), btn(`${P}sumpub`, "Показать в канале")];
  if (!isCreatorOrModerator(userId)) {
    return { content: "📊 **Капты**\nСводка каптов за сегодня: атаки и защиты по фракциям.", components: [row(...summaryRow)] };
  }
  const dest = getDestinations();
  return {
    content: [
      "⚙️ **Капты — настройки**",
      `Источник забивов: <#${getSourceChannelId()}>`,
      `Серверов-получателей: ${dest.length}${dest.length ? ` (${dest.map((d) => guildName(client, d.guildId)).join(", ")})` : " — пока никуда не шлём"}`,
      `Модераторов: ${getModerators().length}`,
    ].join("\n"),
    components: [row(...summaryRow, btn(`${P}src`, "Источник забивов", ButtonStyle.Primary), btn(`${P}srv`, "Серверы-получатели", ButtonStyle.Primary), btn(`${P}cnt`, "Счётчик")), row(btn(`${P}mods`, "Модераторы"))],
  };
}

function srcScreen(): Screen {
  return {
    content: ["⚙️ **Капты › Источник забивов**", `Сейчас: <#${getSourceChannelId()}>`, "Канал должен быть на главном сервере."].join("\n"),
    components: [channelSelectRow(`${P}srcpick`, "Выбрать канал с забивами"), row(btn(`${P}ask:srcid`, "Ввести ID/ссылку"), back())],
  };
}

function srvScreen(client: Client): Screen {
  const dest = getDestinations();
  const components: ActionRowBuilder<any>[] = [];
  if (dest.length) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`${P}srvsel`).setPlaceholder("Открыть сервер, чтобы изменить или убрать").addOptions(dest.slice(0, 25).map((d) => ({ label: guildName(client, d.guildId).slice(0, 100), value: d.guildId })))
      )
    );
  }
  components.push(row(btn(`${P}ask:sadd`, "➕ Добавить сервер", ButtonStyle.Success), back()));
  return {
    content: ["⚙️ **Капты › Серверы-получатели** (куда шлются сообщения о каптах)", ...(dest.length ? dest.map((d) => `• **${guildName(client, d.guildId)}** — <#${d.channelId}>, роль ${d.pingRoleId ? `<@&${d.pingRoleId}>` : "не задана (без пинга)"}`) : ["Пока никуда."])].join("\n"),
    components,
  };
}

function srvDetailScreen(client: Client, guildId: string): Screen {
  const d = getDestinations().find((x) => x.guildId === guildId);
  if (!d) return withNote(srvScreen(client), "Этого сервера уже нет в списке.");
  return {
    content: [`⚙️ **Капты › Сервер «${guildName(client, guildId)}»**`, `Канал: <#${d.channelId}>`, `Роль для пинга при превышении лимитов: ${d.pingRoleId ? `<@&${d.pingRoleId}>` : "не задана (без пинга)"}`].join("\n"),
    components: [row(btn(`${P}ask:schan:${guildId}`, "Изменить канал", ButtonStyle.Primary), btn(`${P}ask:srole:${guildId}`, "Изменить роль"), btn(`${P}cf:srm:${guildId}`, "Убрать сервер", ButtonStyle.Danger), btn(`${P}srv`, "◀ К серверам"))],
  };
}

function cntScreen(): Screen {
  return {
    content: ["⚙️ **Капты › Счётчик**", `Лимит атак и защит за день: ${DAILY_ATTACK_DEFENSE_LIMIT}.`, "Поправить значения у фракции за день или сбросить день целиком."].join("\n"),
    components: [row(btn(`${P}ask:cset`, "Поправить счётчик", ButtonStyle.Primary), btn(`${P}ask:creset`, "Сбросить день", ButtonStyle.Danger), back())],
  };
}

function modsScreen(userId: string): Screen {
  const mods = getModerators();
  const isCreator = userId === CREATOR_ID;
  return {
    content: ["⚙️ **Капты › Модераторы**", ...(mods.length ? mods.map((id) => `• <@${id}>`) : ["Список пуст."]), isCreator ? "" : "Менять список может только создатель бота."].filter(Boolean).join("\n"),
    components: [row(btn(`${P}ask:madd`, "➕ Добавить", ButtonStyle.Success, !isCreator), btn(`${P}ask:mrm`, "Убрать", ButtonStyle.Danger, !isCreator), back())],
  };
}

function confirmScreen(text: string, yesId: string, noId: string): Screen {
  return { content: text, components: [row(btn(yesId, "Подтвердить", ButtonStyle.Danger), btn(noId, "Отмена"))] };
}

// ===================== ДЕЙСТВИЯ =====================

const parseMention = (input: string, kind: "role" | "channel"): string | null => {
  const mention = kind === "role" ? /^<@&(\d{17,20})>$/ : /^<#(\d{17,20})>$/;
  const id = (input.trim().match(mention)?.[1] ?? input.trim()).trim();
  return ID_RE.test(id) ? id : null;
};

function resolveGuildId(client: Client, input: string): string | undefined {
  const value = input.trim();
  const byId = client.guilds.cache.get(value);
  if (byId) return byId.id;
  const lower = value.toLowerCase();
  return [...client.guilds.cache.values()].find((g) => g.name.toLowerCase() === lower)?.id;
}

/** Канал и/или роль сервера-получателя: сначала проверяем всё, потом применяем. */
async function applyServer(client: Client, guildInput: string, channelInput: string | null, roleInput: string | null): Promise<{ ok: boolean; text: string; guildId?: string }> {
  const guildId = resolveGuildId(client, guildInput);
  if (!guildId) return { ok: false, text: "Не нашёл такой сервер среди серверов бота. Укажите его ID или точное название." };
  if (channelInput === null && roleInput === null) return { ok: false, text: "Укажите канал и/или роль." };
  let guild;
  try {
    guild = await client.guilds.fetch(guildId);
  } catch {
    return { ok: false, text: "Не удалось получить сервер. Бот точно состоит на нём?" };
  }
  let channelId: string | null = null;
  if (channelInput !== null) {
    channelId = parseMention(channelInput, "channel");
    if (!channelId) return { ok: false, text: "Это не похоже на ID канала." };
    const check = await checkTextChannel(client, channelId);
    if (!check.ok) return { ok: false, text: check.text };
    if (check.guildId !== guild.id) return { ok: false, text: `Канал <#${channelId}> находится не на сервере «${guild.name}».` };
  }
  let roleId: string | null | undefined;
  if (roleInput !== null) {
    if (/^(none|нет|-)$/i.test(roleInput.trim())) roleId = null;
    else {
      const parsed = parseMention(roleInput, "role");
      if (!parsed) return { ok: false, text: "Это не похоже на ID роли или упоминание роли." };
      const role = await guild.roles.fetch(parsed).catch(() => null);
      if (!role) return { ok: false, text: `Роль с ID ${parsed} не найдена на сервере «${guild.name}».` };
      roleId = role.id;
    }
  }
  if (channelId) setDestinationChannel(guildId, channelId);
  const done: string[] = [];
  if (channelId) done.push(`сообщения о каптах теперь идут в <#${channelId}>`);
  if (roleId !== undefined) {
    if (!setDestinationRole(guildId, roleId)) return { ok: false, text: `Для сервера «${guild.name}» ещё не задан канал — укажите канал вместе с ролью.` };
    done.push(roleId ? `роль для пинга: <@&${roleId}>` : "роль убрана, пинга не будет");
  }
  return { ok: true, guildId, text: `Сервер «${guild.name}»: ${done.join("; ")}.` };
}

async function applySource(client: Client, channelId: string): Promise<{ ok: boolean; text: string }> {
  const res = await checkTextChannel(client, channelId);
  if (!res.ok) return res;
  if (res.guildId !== MAIN_GUILD_ID) return { ok: false, text: "Канал-источник должен быть на главном сервере." };
  setSourceChannelId(res.id);
  return { ok: true, text: `Забивы теперь читаются из <#${res.id}>.` };
}

// ===================== МАРШРУТИЗАЦИЯ =====================

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1, a2] = args;
  // Обычному пользователю доступна только сводка; всё остальное — создателю и модераторам (проверяется при каждом нажатии).
  if (!["home", "sum", "sumpub"].includes(action) && !isCreatorOrModerator(interaction.user.id)) return void (await fail(interaction, NOT_ALLOWED));
  if (action === "m") return handleModal(interaction as ModalSubmitInteraction, a1, a2);
  if (action === "ask") return handleAsk(interaction as ButtonInteraction, a1, a2);
  const client = interaction.client;

  if (action === "srcpick" && interaction.isChannelSelectMenu()) {
    const res = await applySource(client, interaction.values[0]);
    return res.ok ? show(interaction, withNote(srcScreen(), `✅ ${res.text}`)) : fail(interaction, res.text);
  }
  if (action === "srvsel" && interaction.isStringSelectMenu()) return show(interaction, srvDetailScreen(client, interaction.values[0]));

  switch (action) {
    case "home":
      return show(interaction, homeScreen(client, interaction.user.id));
    case "sum": {
      const dayKey = dayKeyFromDate(new Date());
      return void (await (interaction as ButtonInteraction).reply({ content: clip(buildSummaryContent(dayKey, getDayCounts(dayKey))), ephemeral: true, allowedMentions: { parse: [] } }));
    }
    case "sumpub": {
      // Сводку видят все в канале (как раньше у /capt); если писать в канал нельзя — покажем только нажавшему.
      const i = interaction as ButtonInteraction;
      const dayKey = dayKeyFromDate(new Date());
      const content = clip(buildSummaryContent(dayKey, getDayCounts(dayKey)));
      const channel = i.channel;
      if (channel && "send" in channel) {
        try {
          await channel.send({ content, allowedMentions: { parse: [] } });
          return void (await i.reply({ content: "Сводка отправлена в канал.", ephemeral: true }));
        } catch {
          /* нет прав писать в канал — ниже покажем скрыто */
        }
      }
      return void (await i.reply({ content: `${content}\n\n(Не удалось написать в канал — показано только вам.)`.slice(0, 1990), ephemeral: true, allowedMentions: { parse: [] } }));
    }
    case "src":
      return show(interaction, srcScreen());
    case "srv":
      return show(interaction, srvScreen(client));
    case "cnt":
      return show(interaction, cntScreen());
    case "mods":
      return show(interaction, modsScreen(interaction.user.id));
    case "cf":
      if (a1 === "srm") return show(interaction, confirmScreen(`**Перестать слать сообщения о каптах на сервер «${guildName(client, a2)}»?**\nНастройки канала и роли этого сервера будут удалены.`, `${P}do:srm:${a2}`, `${P}srvd:${a2}`));
      if (a1 === "creset") return show(interaction, confirmScreen(`**Сбросить счётчик каптов за ${a2} у всех фракций?**\nЗначения атак и защит за этот день обнулятся.`, `${P}do:creset:${a2}`, `${P}cnt`));
      return;
    case "srvd":
      return show(interaction, srvDetailScreen(client, a1));
    case "do":
      if (a1 === "srm") return show(interaction, withNote(srvScreen(client), removeDestination(a2) ? "✅ На этот сервер бот больше не шлёт сообщения о каптах." : "Этот сервер не был в списке получателей."));
      if (a1 === "creset") {
        resetDay(a2);
        return show(interaction, withNote(cntScreen(), `✅ Счётчик каптов за ${a2} сброшен.`));
      }
      return;
  }
}

async function handleAsk(i: ButtonInteraction, kind: string, arg: string): Promise<void> {
  const creatorOnly = (kind === "madd" || kind === "mrm") && i.user.id !== CREATOR_ID;
  if (creatorOnly) return void (await fail(i, "Список модераторов меняет только создатель бота."));
  switch (kind) {
    case "srcid":
      return void (await i.showModal(buildModal(`${P}m:srcid`, "Источник забивов по ID", [{ id: "value", label: "ID канала или ссылка (на главном сервере)", required: true }])));
    case "sadd":
      return void (
        await i.showModal(
          buildModal(`${P}m:sadd`, "Добавить сервер-получатель", [
            { id: "server", label: "ID сервера или его точное название", required: true },
            { id: "channel", label: "Канал для сообщений: ID или #упоминание", required: true },
            { id: "role", label: "Роль для пинга: ID, @роль или none", required: false },
          ])
        )
      );
    case "schan":
      return void (await i.showModal(buildModal(`${P}m:schan:${arg}`, "Канал сообщений о каптах", [{ id: "channel", label: "ID канала или #упоминание", required: true }])));
    case "srole":
      return void (await i.showModal(buildModal(`${P}m:srole:${arg}`, "Роль для пинга", [{ id: "role", label: "ID роли, @роль или none (убрать)", required: true }])));
    case "cset":
      return void (
        await i.showModal(
          buildModal(`${P}m:cset`, "Поправить счётчик каптов", [
            { id: "faction", label: "Фракция (как в отчёте)", required: true, maxLength: 60 },
            { id: "attacks", label: "Новое значение атак (пусто — не менять)", maxLength: 4 },
            { id: "defenses", label: "Новое значение защит (пусто — не менять)", maxLength: 4 },
            { id: "day", label: "Дата ДД.ММ.ГГГГ (пусто — сегодня)", maxLength: 10 },
          ])
        )
      );
    case "creset":
      return void (await i.showModal(buildModal(`${P}m:creset`, "Сбросить счётчик за день", [{ id: "day", label: "Дата ДД.ММ.ГГГГ (пусто — сегодня)", maxLength: 10 }])));
    case "madd":
      return void (await i.showModal(buildModal(`${P}m:madd`, "Добавить модератора", [{ id: "id", label: "Discord ID пользователя", required: true, maxLength: 20 }])));
    case "mrm":
      return void (await i.showModal(buildModal(`${P}m:mrm`, "Убрать модератора", [{ id: "id", label: "Discord ID пользователя", required: true, maxLength: 20 }])));
  }
}

async function handleModal(i: ModalSubmitInteraction, kind: string, arg: string): Promise<void> {
  const get = (id: string): string => i.fields.getTextInputValue(id).trim();
  const client = i.client;
  switch (kind) {
    case "srcid": {
      const id = parseIds(get("value")).at(-1);
      if (!id) return void (await fail(i, "Не нашёл ID канала."));
      const res = await applySource(client, id);
      return res.ok ? show(i, withNote(srcScreen(), `✅ ${res.text}`)) : fail(i, res.text);
    }
    case "sadd": {
      const res = await applyServer(client, get("server"), get("channel"), get("role") || null);
      return res.ok ? show(i, withNote(srvScreen(client), `✅ ${res.text}`)) : fail(i, res.text);
    }
    case "schan":
    case "srole": {
      const res = await applyServer(client, arg, kind === "schan" ? get("channel") : null, kind === "srole" ? get("role") : null);
      return res.ok ? show(i, withNote(srvDetailScreen(client, arg), `✅ ${res.text}`)) : fail(i, res.text);
    }
    case "cset": {
      const dayInput = get("day");
      const dayKey = dayInput ? dayKeyFromDateString(dayInput) : dayKeyFromDate(new Date());
      if (!dayKey) return void (await fail(i, "Некорректная дата. Формат: ДД.ММ.ГГГГ."));
      const attacksRaw = get("attacks");
      const defensesRaw = get("defenses");
      const attacks = attacksRaw ? toInt(attacksRaw, 0, 9999) : undefined;
      const defenses = defensesRaw ? toInt(defensesRaw, 0, 9999) : undefined;
      if (attacks === null || defenses === null) return void (await fail(i, "Атаки и защиты — целые числа от 0."));
      if (attacks === undefined && defenses === undefined) return void (await fail(i, "Укажите хотя бы одно значение: атаки или защиты."));
      const updated = setFactionCounts(dayKey, get("faction"), attacks, defenses);
      return show(i, withNote(cntScreen(), `✅ Счётчик «${get("faction")}» за ${dayKey}: атаки ${updated.attacks} / защиты ${updated.defenses}${updated.attacks > DAILY_ATTACK_DEFENSE_LIMIT || updated.defenses > DAILY_ATTACK_DEFENSE_LIMIT ? " (превышение лимита)" : ""}.`));
    }
    case "creset": {
      const dayInput = get("day");
      const dayKey = dayInput ? dayKeyFromDateString(dayInput) : dayKeyFromDate(new Date());
      if (!dayKey) return void (await fail(i, "Некорректная дата. Формат: ДД.ММ.ГГГГ."));
      return show(i, confirmScreen(`**Сбросить счётчик каптов за ${dayKey} у всех фракций?**\nЗначения атак и защит за этот день обнулятся.`, `${P}do:creset:${dayKey}`, `${P}cnt`));
    }
    case "madd":
    case "mrm": {
      if (i.user.id !== CREATOR_ID) return void (await fail(i, "Список модераторов меняет только создатель бота."));
      const id = get("id");
      if (!ID_RE.test(id)) return void (await fail(i, "Это не похоже на корректный Discord ID."));
      const note =
        kind === "madd" ? (addModerator(id) ? `✅ <@${id}> добавлен(а) в модераторы.` : `<@${id}> уже в списке модераторов.`) : removeModerator(id) ? `✅ <@${id}> удалён(а) из модераторов.` : `<@${id}> не найден(а) в списке модераторов.`;
      return show(i, withNote(modsScreen(i.user.id), note));
    }
  }
}

const panel: Panel = {
  id: ID,
  allowed: () => true, // сводка открыта всем; настройки проверяются при каждом нажатии
  denyText: "",
  async open(interaction: ChatInputCommandInteraction) {
    const screen = homeScreen(interaction.client, interaction.user.id);
    await interaction.reply({ ...screen, content: clip(screen.content), ephemeral: true, allowedMentions: { parse: [] } });
  },
  handle,
};

registerPanel(panel);
