// ===================== ПАНЕЛЬ «МП» (/mp panel) =====================
//
// Расписание мероприятий и настройки активити по серверам: каналы N1/N2, роли админов, МП (добавить,
// изменить, включить/выключить, пропустить дату, перенести, удалить). Доступ — создатель и модераторы.
// Сервер выбирается кнопкой «Сменить сервер» (по умолчанию — тот, где открыта панель).
// Старые подкоманды /mp пока работают как раньше.

import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type Client, type Guild, type ModalSubmitInteraction } from "discord.js";
import { cancelOccurrence, startTimesFor } from "../activity/service.js";
import { addEvent, getEvent, getGuildSettings, listEvents, listOccurrences, persist, removeEvent, updateGuildSettings, type ActivityEvent, type GuildSettings } from "../activity/store.js";
import { formatDateKey, formatDays, mskDateKey, mskToUtcMs, parseDateInput, parseDays, parseTime } from "../activity/time.js";
import { parseIds, resolveGuildId } from "../activity/util.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { channelSelectRow, checkTextChannel, toInt } from "./shared.js";
import { btn, buildModal, clip, fail, row, show, withNote, type Screen } from "./ui.js";

const ID = "mp";
const P = `pn:${ID}:`;
const NONE_RE = /^(none|нет|-)$/i;

// ===================== ВСПОМОГАТЕЛЬНОЕ =====================

/** Отменяет предстоящие проведения МП, которых больше нет в расписании (или всё, если МП выключен/удалён). */
async function cancelStale(eventId: string): Promise<number> {
  const event = getEvent(eventId);
  const now = Date.now();
  let count = 0;
  for (const occ of listOccurrences()) {
    if (occ.eventId !== eventId || occ.canceled || occ.startAt <= now) continue;
    let keep = false;
    if (event?.enabled) {
      const dateKey = mskDateKey(occ.startAt);
      keep = startTimesFor(event, dateKey).some((t) => mskToUtcMs(dateKey, t) === occ.startAt);
    }
    if (!keep) {
      await cancelOccurrence(occ);
      count++;
    }
  }
  return count;
}

function describeEvent(e: ActivityEvent): string {
  const state = e.enabled ? "" : " — **отключено**";
  const role = e.pingRoleId ? `<@&${e.pingRoleId}>` : "без пинга";
  let line = `**${e.name}**${state}: ${formatDays(e.weekdays)} в ${e.startTime} МСК, в игре за ${e.prepMinutes} мин, анонс в ${e.postTime}, пинг: ${role}`;
  const today = mskDateKey(Date.now());
  const skips = e.skipDates.filter((d) => d >= today).sort();
  const extras = e.extraDates.filter((x) => x.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  if (skips.length) line += `\nПропуски: ${skips.map(formatDateKey).join(", ")}`;
  if (extras.length) line += `\nПереносы: ${extras.map((x) => `${formatDateKey(x.date)} в ${x.startTime}`).join(", ")}`;
  return line;
}

const guildName = (client: Client, id: string): string => client.guilds.cache.get(id)?.name ?? id;
const ch = (id: string | null) => (id ? `<#${id}>` : "**не задан**");

// ===================== ЭКРАНЫ =====================

function homeScreen(client: Client, gid: string): Screen {
  const s = getGuildSettings(gid);
  const events = listEvents(gid);
  const lines = [
    `⚙️ **МП — сервер «${guildName(client, gid)}»**`,
    `N1 «Активити МП»: ${ch(s.announceChannelId)} · N2 (отметки): ${ch(s.reportChannelId)}`,
    `Роли админов: ${s.adminRoleIds.length ? s.adminRoleIds.map((id) => `<@&${id}>`).join(", ") : "**не заданы**"} · Старший админ: ${s.seniorRoleId ? `<@&${s.seniorRoleId}>` : "**не задан**"}`,
    `МП (${events.length}):`,
    ...events.slice(0, 12).map((e) => `• ${e.name}${e.enabled ? "" : " (отключено)"} — ${formatDays(e.weekdays)} в ${e.startTime}`),
    events.length > 12 ? `…и ещё ${events.length - 12}` : "",
    !s.announceChannelId ? "⚠️ Канал N1 не задан — анонсы не пойдут." : "",
  ].filter(Boolean);
  return {
    content: lines.join("\n"),
    components: [row(btn(`${P}setup:${gid}`, "Каналы и роли", ButtonStyle.Primary), btn(`${P}evs:${gid}`, `МП (${events.length})`, ButtonStyle.Primary), btn(`${P}srv`, "Сменить сервер"))],
  };
}

function srvScreen(client: Client): Screen {
  const guilds = [...client.guilds.cache.values()].slice(0, 25);
  return {
    content: "⚙️ **МП › Выбор сервера**",
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId(`${P}srvsel`).setPlaceholder("Выбрать сервер").addOptions(guilds.map((g) => ({ label: g.name.slice(0, 100), value: g.id })))),
    ],
  };
}

function setupScreen(client: Client, gid: string): Screen {
  const s = getGuildSettings(gid);
  return {
    content: [
      `⚙️ **МП › Каналы и роли — «${guildName(client, gid)}»**`,
      `N1 «Активити МП» (анонсы, напоминания, итоги): ${ch(s.announceChannelId)}`,
      `N2 (отметки админов и проверка присутствия): ${ch(s.reportChannelId)}`,
      `Роли админов: ${s.adminRoleIds.length ? s.adminRoleIds.map((id) => `<@&${id}>`).join(", ") : "не заданы"}`,
      `Старший админ (подтверждает «был / не был»): ${s.seniorRoleId ? `<@&${s.seniorRoleId}>` : "не задан"}`,
      "Выпадающие списки показывают каналы сервера, где открыта панель; для другого сервера сначала смените сервер или пользуйтесь вводом по ID в «Роли админов».",
    ].join("\n"),
    components: [channelSelectRow(`${P}n1pick:${gid}`, "N1: канал для анонсов"), channelSelectRow(`${P}n2pick:${gid}`, "N2: канал для отметок"), row(btn(`${P}ask:roles:${gid}`, "Роли админов"), btn(`${P}ask:senior:${gid}`, "Старший админ"), btn(`${P}home:${gid}`, "◀ Назад"))],
  };
}

function evsScreen(client: Client, gid: string): Screen {
  const events = listEvents(gid).slice(0, 25);
  const components: ActionRowBuilder<any>[] = [];
  if (events.length) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`${P}evsel`).setPlaceholder("Открыть МП, чтобы изменить").addOptions(events.map((e) => ({ label: e.name.slice(0, 100), value: e.id, description: `${formatDays(e.weekdays)} в ${e.startTime}${e.enabled ? "" : " · отключено"}`.slice(0, 100) })))
      )
    );
  }
  components.push(row(btn(`${P}ask:eadd:${gid}`, "➕ Добавить МП", ButtonStyle.Success), btn(`${P}home:${gid}`, "◀ Назад")));
  return { content: [`⚙️ **МП › Список — «${guildName(client, gid)}»**`, events.length ? "Выберите МП из списка." : "МП пока нет."].join("\n"), components };
}

function evScreen(client: Client, id: string): Screen {
  const e = getEvent(id);
  if (!e) return { content: "Такого МП уже нет.", components: [row(btn(`${P}srv`, "Сменить сервер"))] };
  return {
    content: `⚙️ **МП › ${e.name}** (${guildName(client, e.guildId)})\n${describeEvent(e)}`,
    components: [
      row(btn(`${P}ask:eedit:${id}`, "Расписание", ButtonStyle.Primary), btn(`${P}ask:erole:${id}`, "Роль для пинга"), btn(`${P}etoggle:${id}`, e.enabled ? "⏸ Отключить" : "▶ Включить", e.enabled ? ButtonStyle.Secondary : ButtonStyle.Success), btn(`${P}ask:eskip:${id}`, "Пропуск даты"), btn(`${P}ask:emove:${id}`, "Перенос")),
      row(btn(`${P}cf:erm:${id}`, "Удалить МП", ButtonStyle.Danger), btn(`${P}evs:${e.guildId}`, "◀ К списку")),
    ],
  };
}

function confirmScreen(text: string, yesId: string, noId: string): Screen {
  return { content: text, components: [row(btn(yesId, "Подтвердить", ButtonStyle.Danger), btn(noId, "Отмена"))] };
}

// ===================== ДЕЙСТВИЯ =====================

async function fetchGuild(client: Client, gid: string): Promise<Guild | null> {
  return client.guilds.fetch(gid).catch(() => null);
}

/** Канал N1/N2: проверка и сохранение. */
async function applyChannel(client: Client, gid: string, which: "announce" | "report", channelId: string): Promise<{ ok: boolean; text: string }> {
  const res = await checkTextChannel(client, channelId);
  if (!res.ok) return res;
  if (res.guildId !== gid) return { ok: false, text: `Канал <#${res.id}> находится на другом сервере («${res.guildName}»), а настраивается «${guildName(client, gid)}».` };
  updateGuildSettings(gid, which === "announce" ? { announceChannelId: res.id } : { reportChannelId: res.id });
  return { ok: true, text: `${which === "announce" ? "N1 «Активити МП»" : "N2 (отметки и присутствие)"} — <#${res.id}>.` };
}

async function resolveRole(guild: Guild, raw: string): Promise<string | null> {
  const id = parseIds(raw)[0];
  const role = id ? await guild.roles.fetch(id).catch(() => null) : null;
  return role?.id ?? null;
}

// ===================== МАРШРУТИЗАЦИЯ =====================

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1, a2] = args;
  const client = interaction.client;
  if (action === "m") return handleModal(interaction as ModalSubmitInteraction, a1, a2);
  if (action === "ask") return handleAsk(interaction as ButtonInteraction, a1, a2);

  if (interaction.isChannelSelectMenu()) {
    const gid = a1;
    const which = action === "n1pick" ? "announce" : action === "n2pick" ? "report" : null;
    if (!which) return;
    const res = await applyChannel(client, gid, which, interaction.values[0]);
    return res.ok ? show(interaction, withNote(setupScreen(client, gid), `✅ ${res.text}`)) : fail(interaction, res.text);
  }
  if (interaction.isStringSelectMenu()) {
    const v = interaction.values[0];
    if (action === "srvsel") return show(interaction, homeScreen(client, v));
    if (action === "evsel") return show(interaction, evScreen(client, v));
    return;
  }

  switch (action) {
    case "home":
      return show(interaction, homeScreen(client, a1));
    case "srv":
      return show(interaction, srvScreen(client));
    case "setup":
      return show(interaction, setupScreen(client, a1));
    case "evs":
      return show(interaction, evsScreen(client, a1));
    case "ev":
      return show(interaction, evScreen(client, a1));
    case "etoggle": {
      const e = getEvent(a1);
      if (!e) return show(interaction, evScreen(client, a1));
      e.enabled = !e.enabled;
      persist();
      const canceled = await cancelStale(e.id);
      return show(interaction, withNote(evScreen(client, e.id), `✅ МП ${e.enabled ? "включено" : "отключено"}.${canceled ? ` Отменено предстоящих анонсов: ${canceled}.` : ""}`));
    }
    case "cf": {
      const e = getEvent(a2);
      if (a1 !== "erm" || !e) return show(interaction, evScreen(client, a2));
      return show(interaction, confirmScreen(`**Удалить МП «${e.name}» (${guildName(client, e.guildId)}) насовсем?**\nПредстоящие анонсы этого МП будут отменены. Вернуть удалённое МП нельзя, только создать заново.`, `${P}do:erm:${e.id}`, `${P}ev:${e.id}`));
    }
    case "do": {
      const e = getEvent(a2);
      if (a1 !== "erm" || !e) return show(interaction, srvScreen(client));
      const gid = e.guildId;
      e.enabled = false;
      const canceled = await cancelStale(e.id);
      removeEvent(e.id);
      return show(interaction, withNote(evsScreen(client, gid), `✅ МП «${e.name}» удалено.${canceled ? ` Отменено предстоящих анонсов: ${canceled}.` : ""}`));
    }
  }
}

async function handleAsk(i: ButtonInteraction, kind: string, arg: string): Promise<void> {
  const e = ["eedit", "erole", "eskip", "emove"].includes(kind) ? getEvent(arg) : undefined;
  if (["eedit", "erole", "eskip", "emove"].includes(kind) && !e) return void (await fail(i, "Такого МП уже нет."));
  switch (kind) {
    case "roles":
      return void (await i.showModal(buildModal(`${P}m:roles:${arg}`, "Роли админов", [{ id: "roles", label: "ID или @роли через пробел; none — очистить", value: getGuildSettings(arg).adminRoleIds.join(" "), required: true, long: true }])));
    case "senior":
      return void (await i.showModal(buildModal(`${P}m:senior:${arg}`, "Старший админ", [{ id: "role", label: "ID роли, @роль или none (убрать)", value: getGuildSettings(arg).seniorRoleId ?? "", required: true }])));
    case "eadd":
      return void (
        await i.showModal(
          buildModal(`${P}m:eadd:${arg}`, "Новое МП", [
            { id: "name", label: "Название, например BLACKOUT", required: true, maxLength: 60 },
            { id: "days", label: "Дни: вт, пн ср пт или «все»", required: true },
            { id: "time", label: "Время начала по МСК (чч:мм)", required: true, maxLength: 5 },
            { id: "post", label: "Анонс в (чч:мм, пусто — 09:00)", maxLength: 5 },
            { id: "prep", label: "Быть в игре за N минут (пусто — 10)", maxLength: 3 },
          ])
        )
      );
    case "eedit": {
      const days = formatDays(e!.weekdays);
      return void (
        await i.showModal(
          buildModal(`${P}m:eedit:${arg}`, "Расписание МП", [
            { id: "name", label: "Название", value: e!.name, required: true, maxLength: 60 },
            { id: "days", label: "Дни: вт, пн ср пт или «все»", value: days === "каждый день" ? "все" : days, required: true },
            { id: "time", label: "Время начала по МСК (чч:мм)", value: e!.startTime, required: true, maxLength: 5 },
            { id: "post", label: "Анонс в (чч:мм)", value: e!.postTime, required: true, maxLength: 5 },
            { id: "prep", label: "Быть в игре за N минут", value: String(e!.prepMinutes), required: true, maxLength: 3 },
          ])
        )
      );
    }
    case "erole":
      return void (await i.showModal(buildModal(`${P}m:erole:${arg}`, "Роль для пинга", [{ id: "role", label: "ID роли, @роль или none (без пинга)", value: e!.pingRoleId ?? "", required: true }])));
    case "eskip":
      return void (await i.showModal(buildModal(`${P}m:eskip:${arg}`, "Пропуск даты", [{ id: "date", label: "Дата ДД.ММ или ДД.ММ.ГГГГ (повтор — вернуть)", required: true, maxLength: 10 }])));
    case "emove":
      return void (
        await i.showModal(
          buildModal(`${P}m:emove:${arg}`, "Перенос МП (разово)", [
            { id: "from", label: "Какую дату переносим (ДД.ММ)", required: true, maxLength: 10 },
            { id: "to", label: "На какую дату (ДД.ММ)", required: true, maxLength: 10 },
            { id: "time", label: "Новое время по МСК (пусто — обычное)", maxLength: 5 },
          ])
        )
      );
  }
}

async function handleModal(i: ModalSubmitInteraction, kind: string, arg: string): Promise<void> {
  const get = (id: string): string => i.fields.getTextInputValue(id).trim();
  const client = i.client;

  if (kind === "roles" || kind === "senior" || kind === "eadd") {
    const guild = await fetchGuild(client, arg);
    if (!guild) return void (await fail(i, "Не удалось получить сервер. Бот точно состоит на нём?"));
    if (kind === "roles") {
      const raw = get("roles");
      if (NONE_RE.test(raw)) {
        updateGuildSettings(arg, { adminRoleIds: [] });
        return show(i, withNote(setupScreen(client, arg), "✅ Роли админов очищены."));
      }
      const ids = parseIds(raw);
      if (!ids.length) return void (await fail(i, "Не нашёл ни одного ID. Укажите ID или @упоминания через пробел."));
      const missing: string[] = [];
      for (const id of ids) if (!(await guild.roles.fetch(id).catch(() => null))) missing.push(id);
      if (missing.length) return void (await fail(i, `Не нашёл на сервере «${guild.name}» роли ${missing.join(", ")}. Ничего не изменено.`));
      updateGuildSettings(arg, { adminRoleIds: ids });
      return show(i, withNote(setupScreen(client, arg), `✅ Роли админов: ${ids.map((id) => `<@&${id}>`).join(", ")}.`));
    }
    if (kind === "senior") {
      const raw = get("role");
      if (NONE_RE.test(raw)) {
        updateGuildSettings(arg, { seniorRoleId: null });
        return show(i, withNote(setupScreen(client, arg), "✅ Старший админ убран."));
      }
      const roleId = await resolveRole(guild, raw);
      if (!roleId) return void (await fail(i, `Роль не найдена на сервере «${guild.name}».`));
      updateGuildSettings(arg, { seniorRoleId: roleId });
      return show(i, withNote(setupScreen(client, arg), `✅ Старший админ: <@&${roleId}>.`));
    }
    // eadd
    const days = parseDays(get("days"));
    if (!days) return void (await fail(i, "Не понял дни недели. Примеры: «вт», «пн ср пт», «все»."));
    const startTime = parseTime(get("time"));
    if (!startTime) return void (await fail(i, "Не понял время начала. Формат: 18:00."));
    const postRaw = get("post");
    const postTime = postRaw ? parseTime(postRaw) : "09:00";
    if (!postTime) return void (await fail(i, "Не понял время анонса. Формат: 09:00."));
    const prepRaw = get("prep");
    const prep = prepRaw ? toInt(prepRaw, 0, 180) : 10;
    if (prep === null) return void (await fail(i, "«Быть в игре за» — число минут от 0 до 180."));
    const event = addEvent({ guildId: guild.id, name: get("name"), weekdays: days, startTime, prepMinutes: prep, postTime, pingRoleId: null });
    const warn = getGuildSettings(guild.id).announceChannelId ? "" : "\n⚠️ Канал N1 для этого сервера ещё не задан — анонсы не пойдут.";
    return show(i, withNote(evScreen(client, event.id), `✅ МП добавлено на «${guild.name}».${warn}\nРоль для пинга задаётся кнопкой «Роль для пинга».`));
  }

  const event = getEvent(arg);
  if (!event) return void (await fail(i, "Такого МП уже нет."));

  switch (kind) {
    case "eedit": {
      const days = parseDays(get("days"));
      if (!days) return void (await fail(i, "Не понял дни недели. Примеры: «вт», «пн ср пт», «все»."));
      const startTime = parseTime(get("time"));
      if (!startTime) return void (await fail(i, "Не понял время начала. Формат: 18:00."));
      const postTime = parseTime(get("post"));
      if (!postTime) return void (await fail(i, "Не понял время анонса. Формат: 09:00."));
      const prep = toInt(get("prep"), 0, 180);
      if (prep === null) return void (await fail(i, "«Быть в игре за» — число минут от 0 до 180."));
      Object.assign(event, { name: get("name"), weekdays: days, startTime, postTime, prepMinutes: prep });
      persist();
      const canceled = await cancelStale(event.id);
      return show(i, withNote(evScreen(client, event.id), `✅ МП обновлено.${canceled ? ` Отменено предстоящих анонсов, которые не подходят под новое расписание: ${canceled}.` : ""} Уже опубликованный анонс не переписывается.`));
    }
    case "erole": {
      const raw = get("role");
      if (NONE_RE.test(raw)) event.pingRoleId = null;
      else {
        const guild = await fetchGuild(client, event.guildId);
        const roleId = guild ? await resolveRole(guild, raw) : null;
        if (!roleId) return void (await fail(i, `Роль для пинга не найдена на сервере «${guildName(client, event.guildId)}».`));
        event.pingRoleId = roleId;
      }
      persist();
      return show(i, withNote(evScreen(client, event.id), event.pingRoleId ? `✅ Роль для пинга: <@&${event.pingRoleId}>.` : "✅ Пинг убран."));
    }
    case "eskip": {
      const dateKey = parseDateInput(get("date"));
      if (!dateKey) return void (await fail(i, "Не понял дату. Формат: ДД.ММ или ДД.ММ.ГГГГ."));
      if (dateKey < mskDateKey(Date.now())) return void (await fail(i, "Эта дата уже прошла."));
      if (event.skipDates.includes(dateKey)) {
        event.skipDates = event.skipDates.filter((d) => d !== dateKey);
        persist();
        return show(i, withNote(evScreen(client, event.id), `✅ Пропуск ${formatDateKey(dateKey)} снят: МП снова по расписанию.`));
      }
      event.skipDates.push(dateKey);
      persist();
      const canceled = await cancelStale(event.id);
      return show(i, withNote(evScreen(client, event.id), `✅ МП пропущено ${formatDateKey(dateKey)}.${canceled ? " Уже вышедший анонс помечен как отменённый." : ""}`));
    }
    case "emove": {
      const from = parseDateInput(get("from"));
      const to = parseDateInput(get("to"));
      if (!from || !to) return void (await fail(i, "Не понял дату. Формат: ДД.ММ или ДД.ММ.ГГГГ."));
      const timeRaw = get("time");
      const time = timeRaw ? parseTime(timeRaw) : event.startTime;
      if (!time) return void (await fail(i, "Не понял время. Формат: 18:00."));
      if (mskToUtcMs(to, time) <= Date.now()) return void (await fail(i, "Новая дата и время уже прошли."));
      if (!event.skipDates.includes(from)) event.skipDates.push(from);
      event.extraDates = event.extraDates.filter((x) => x.date !== from);
      if (!event.extraDates.some((x) => x.date === to && x.startTime === time)) event.extraDates.push({ date: to, startTime: time });
      persist();
      await cancelStale(event.id);
      return show(i, withNote(evScreen(client, event.id), `✅ МП перенесено: ${formatDateKey(from)} → ${formatDateKey(to)} в ${time} МСК. Анонс выйдет в обычное время поста.`));
    }
  }
}

const panel: Panel = {
  id: ID,
  allowed: (userId) => isCreatorOrModerator(userId),
  denyText: "Панель МП доступна только создателю и модераторам.",
  async open(interaction: ChatInputCommandInteraction) {
    const screen = homeScreen(interaction.client, interaction.guildId ?? "");
    await interaction.reply({ ...screen, content: clip(screen.content), ephemeral: true, allowedMentions: { parse: [] } });
  },
  handle,
};

registerPanel(panel);
void resolveGuildId;
void (null as unknown as GuildSettings);
