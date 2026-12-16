// ===================== ПАНЕЛЬ «СЕТЬ СЕРВЕРОВ» (/network) =====================
//
// Связывает серверы фракций в одну инфраструктуру: управляющие серверы (каналы под назначение с видимостью
// «админский / для игроков»), фракционные серверы (фракция, роли для пинга, канал предупреждений, роль Capture,
// голосовой канал собраний) и переключатели функций. Доступ: создатель и модераторы.

import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type Client, type ModalSubmitInteraction } from "discord.js";
import { parseIds } from "../activity/util.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { syncGuildCommands } from "../network/commandSync.js";
import { channelLabel, checkRoleIn, checkTextChannelIn, checkVoiceChannelIn, everyoneSees, guildLabel, roleLabel } from "../network/checks.js";
import {
  FEATURES,
  ROUTES,
  addHub,
  addServer,
  featureOn,
  factionPingEnabled,
  featureTitle,
  getHub,
  getMaterialText,
  getServer,
  globalFeature,
  isFactionServer,
  isHub,
  listHubs,
  listServers,
  removeHub,
  removeServer,
  routeChannel,
  routeDef,
  serverByFaction,
  serverRoleIds,
  setFactionPing,
  setFactionRoles,
  setGlobalFeature,
  setMaterialText,
  setRoute,
  setServerFeature,
  updateServer,
  type FactionServer,
  type FeatureKey,
  type RouteKey,
} from "../network/store.js";
import { KNOWN_FACTIONS, getFactions } from "../warehouse/store.js";
import { factionRoleIds } from "../network/store.js";
import { shortFactionName } from "../logcheck/report.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { channelSelectRow } from "./shared.js";
import { btn, buildModal, fail, row, show, showDeferred, withNote, type Screen } from "./ui.js";
import { DEFAULT_MATERIAL_TEXT, MATERIAL_TEXT_MAX } from "../network/materialLogic.js";
import { publishPanel, refreshAllPanels } from "../network/material.js";
import { hubNickServers, runForcedNickCheck } from "../network/nickCheck.js";
import { handleNickButton } from "../network/nickActions.js";
import { sendBackupNow } from "../weeklyBackup.js";

const ID = "nw";
const P = `pn:${ID}:`;
const NONE_RE = /^(none|нет|-)$/i;
const onOff = (v: boolean): string => (v ? "✅" : "⏸");
/** Кнопка-переключатель: надпись и цвет показывают ТЕКУЩЕЕ состояние (✅ зелёная — включено, ⏸ серая — выключено), нажатие переключает. */
const toggleBtn = (customId: string, name: string, on: boolean) => btn(customId, `${onOff(on)} ${name}: ${on ? "вкл" : "выкл"}`, on ? ButtonStyle.Success : ButtonStyle.Secondary);
const featureShort = (key: FeatureKey): string => (key === "nickCheck" ? "Ники" : key === "materialRequests" ? "Материалы" : "Присутствие");
const factionName = (code: string | null): string => {
  if (!code) return "**не выбрана**";
  const f = KNOWN_FACTIONS.find((k) => k.code === code);
  return f ? shortFactionName(f.code, f.name) : code;
};

// ===================== ЭКРАНЫ =====================

function homeScreen(client: Client): Screen {
  const hubs = listHubs();
  const servers = listServers();
  const lines = [
    "🌐 **Сеть серверов**",
    `Управляющих серверов: **${hubs.length}** · Фракционных: **${servers.length}**`,
    ...(hubs.length ? [] : ["⚠️ Сначала добавьте управляющий сервер: на него приходит вся админская информация."]),
    "",
    "**Функции (общий выключатель):**",
    ...FEATURES.map((f) => `${onOff(globalFeature(f.key))} ${f.title}`),
  ];
  if (servers.length) {
    lines.push("", "**Фракционные серверы:**", ...servers.slice(0, 15).map((s) => `• ${guildLabel(client, s.guildId)} — ${factionName(s.factionCode)} → ${guildLabel(client, s.hubGuildId)}`));
  }
  return {
    content: lines.join("\n"),
    components: [row(btn(`${P}hubs`, "Управляющие серверы", ButtonStyle.Primary), btn(`${P}srvs`, "Фракционные серверы", ButtonStyle.Primary), btn(`${P}feat`, "Функции")), row(btn(`${P}backup`, "📦 Прислать архив настроек владельцу"))],
  };
}

function featuresScreen(): Screen {
  return {
    content: ["🌐 **Сеть › Функции** (общий выключатель; на каждом фракционном сервере функции ещё включаются отдельно). Кнопка показывает текущее состояние, нажатие переключает:", ...FEATURES.map((f) => `${onOff(globalFeature(f.key))} ${f.title}`)].join("\n"),
    components: [
      row(...FEATURES.map((f) => toggleBtn(`${P}ftoggle:${f.key}`, `Общий: ${featureShort(f.key)}`, globalFeature(f.key)))),
      row(btn(`${P}ask:mtext:x`, "Текст «Запрос материалов»", ButtonStyle.Primary), btn(`${P}home`, "◀ Назад")),
    ],
  };
}

const guildSelect = (customId: string, placeholder: string, options: { id: string; name: string }[]) =>
  new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).addOptions(options.slice(0, 25).map((o) => ({ label: o.name.slice(0, 100), value: o.id })))
  );

/** Серверы бота, которых ещё нет в сети. */
const freeGuilds = (client: Client) => [...client.guilds.cache.values()].filter((g) => !isHub(g.id) && !isFactionServer(g.id)).map((g) => ({ id: g.id, name: g.name }));

function hubsScreen(client: Client): Screen {
  const hubs = listHubs();
  const components: ActionRowBuilder<any>[] = [];
  if (hubs.length) components.push(guildSelect(`${P}hubsel`, "Открыть управляющий сервер", hubs.map((h) => ({ id: h.guildId, name: guildLabel(client, h.guildId) }))));
  const free = freeGuilds(client);
  if (free.length) components.push(guildSelect(`${P}hubadd`, "Добавить сервер как управляющий", free));
  components.push(row(btn(`${P}home`, "◀ Назад")));
  return {
    content: ["🌐 **Сеть › Управляющие серверы**", hubs.length ? hubs.map((h) => `• **${guildLabel(client, h.guildId)}** — фракционных серверов: ${listServers(h.guildId).length}`).join("\n") : "Пока нет.", free.length ? "" : "Все серверы бота уже в сети (или бот добавлен только на один сервер)."].filter(Boolean).join("\n"),
    components,
  };
}

function hubScreen(client: Client, gid: string): Screen {
  const hub = getHub(gid);
  if (!hub) return withNote(hubsScreen(client), "Такого управляющего сервера уже нет.");
  const lines = [`🌐 **Сеть › Управляющий «${guildLabel(client, gid)}»**`, `Фракционных серверов: ${listServers(gid).length}`, "", "**Каналы по назначению:**"];
  const components: ActionRowBuilder<any>[] = [];
  for (const r of ROUTES) {
    lines.push(`• **${r.title}** (${r.visibility === "admin" ? "🔒 админский" : "👥 для игроков"}): ${channelLabel(client, hub.routes[r.key])}`, `  _${r.hint}_`);
    components.push(channelSelectRow(`${P}rpick:${gid}:${r.key}`, `${r.title}: выбрать канал`));
  }
  lines.push("", "Выпадающий список показывает каналы сервера, где открыта панель. Админские каналы бот проверяет: если канал виден всем (@everyone), он предупредит.");
  components.push(row(btn(`${P}fcs:${gid}`, "Фракции и роли", ButtonStyle.Primary), btn(`${P}nickrunhub:${gid}`, "🔍 Проверить ники всех серверов", ButtonStyle.Primary), btn(`${P}cf:hrm:${gid}`, "Убрать из сети", ButtonStyle.Danger), btn(`${P}hubs`, "◀ К списку")));
  return { content: lines.join("\n"), components };
}

const rolesLabel = (client: Client, hub: string, ids: string[]): string => (ids.length ? ids.map((id) => roleLabel(client, hub, id)).join(", ") : "роль не задана");

/** Одна строка о фракции: название — роль — сервер. */
function factionLine(client: Client, hub: string, code: string): string {
  const srv = serverByFaction(hub, code);
  return `**${factionName(code)}** — ${rolesLabel(client, hub, factionRoleIds(hub, code))} — ${srv ? guildLabel(client, srv.guildId) : "сервер не привязан"}`;
}

function factionsScreen(client: Client, hub: string): Screen {
  if (!getHub(hub)) return withNote(hubsScreen(client), "Такого управляющего сервера уже нет.");
  const active = new Set(getFactions().map((f) => f.code));
  const shown = KNOWN_FACTIONS.filter((f) => active.has(f.code) || factionRoleIds(hub, f.code).length || serverByFaction(hub, f.code));
  return {
    content: [
      `🌐 **Сеть › «${guildLabel(client, hub)}» › Фракции** (название — роль — сервер)`,
      ...(shown.length ? shown.map((f) => `• ${factionLine(client, hub, f.code)}${active.has(f.code) ? "" : " _(не в списке активных)_"}`) : ["Нет активных фракций. Их выбирают в /sklad → «Фракции»."]),
      "",
      "Роль можно задать заранее, сервер привяжется позже (в карточке фракционного сервера выбирается его фракция).",
    ].join("\n"),
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`${P}fcsel:${hub}`).setPlaceholder("Открыть фракцию").addOptions(KNOWN_FACTIONS.slice(0, 25).map((f) => ({ label: `${f.name}${active.has(f.code) ? " ✅" : ""}`.slice(0, 100), value: f.code })))
      ),
      row(btn(`${P}hubsel_back:${hub}`, "◀ Назад")),
    ],
  };
}

function factionScreen(client: Client, hub: string, code: string): Screen {
  const srv = serverByFaction(hub, code);
  const roles = factionRoleIds(hub, code);
  return {
    content: [
      `🌐 **Сеть › «${guildLabel(client, hub)}» › Фракция ${factionName(code)}**`,
      `Роль на управляющем сервере: ${rolesLabel(client, hub, roles)} · Пинг: ${onOff(factionPingEnabled(hub, code))}`,
      `Сервер фракции: ${srv ? `**${guildLabel(client, srv.guildId)}**` : "не привязан"}`,
      "",
      "Первая роль в списке считается ролью собрания. По ней бот назначает и пингует собрания этой фракции.",
      ...(srv ? [] : ["Сервер привязывается в его карточке: Фракционные серверы → выбрать сервер → «Фракция этого сервера»."]),
    ].join("\n"),
    components: [
      row(btn(`${P}ask:froles:${hub}:${code}`, "Роли", ButtonStyle.Primary), toggleBtn(`${P}fptoggle:${hub}:${code}`, "Пинг", factionPingEnabled(hub, code)), ...(srv ? [btn(`${P}srvsel_btn:${srv.guildId}`, "Открыть сервер")] : [])),
      row(btn(`${P}fcs:${hub}`, "◀ К фракциям")),
    ],
  };
}

function serversScreen(client: Client): Screen {
  const servers = listServers();
  const components: ActionRowBuilder<any>[] = [];
  if (servers.length) components.push(guildSelect(`${P}srvsel`, "Открыть фракционный сервер", servers.map((s) => ({ id: s.guildId, name: `${guildLabel(client, s.guildId)} — ${factionName(s.factionCode).replace(/\*/g, "")}` }))));
  const free = freeGuilds(client);
  if (free.length) components.push(guildSelect(`${P}srvadd`, "Добавить фракционный сервер", free));
  components.push(row(btn(`${P}home`, "◀ Назад")));
  return {
    content: ["🌐 **Сеть › Фракционные серверы**", servers.length ? servers.map((s) => `• **${guildLabel(client, s.guildId)}** — ${factionName(s.factionCode)} → ${guildLabel(client, s.hubGuildId)}`).join("\n") : "Пока нет.", free.length ? "" : "Нет серверов бота, которые можно добавить: пригласите бота на сервер фракции."].filter(Boolean).join("\n"),
    components,
  };
}

function pickHubScreen(client: Client, guildId: string): Screen {
  return {
    content: `🌐 **К какому управляющему серверу привязать «${guildLabel(client, guildId)}»?**`,
    components: [guildSelect(`${P}sethub:${guildId}`, "Управляющий сервер", listHubs().map((h) => ({ id: h.guildId, name: guildLabel(client, h.guildId) }))), row(btn(`${P}srvs`, "◀ Отмена"))],
  };
}

/** Чего не хватает включённым функциям сервера. */
function problems(s: FactionServer): string[] {
  const out: string[] = [];
  if (featureOn("nickCheck", s.guildId)) {
    if (!s.captureRoleId) out.push("проверка ников: не задана роль Capture");
    if (!s.warnChannelId) out.push("проверка ников: не задан канал предупреждений на этом сервере");
    if (!routeChannel(s.hubGuildId, "nickReview")) out.push(`проверка ников: на управляющем сервере не выбран канал «${routeDef("nickReview")!.title}»`);
  }
  if (featureOn("meetingPresence", s.guildId)) {
    if (!s.meetingVoiceChannelId) out.push("присутствие: не задан голосовой канал собраний");
    if (!s.factionCode) out.push("присутствие: не выбрана фракция");
    if (s.factionCode && !serverRoleIds(s).length) out.push("присутствие: у фракции не задана роль (Сеть › управляющий › Фракции и роли): по ней бот понимает, какое собрание проходит в этом канале");
  }
  if (featureOn("materialRequests", s.guildId)) {
    if (!s.requestChannelId) out.push("запрос материалов: не задан канал запросов");
    if (!s.adminRoleIds.length) out.push("запрос материалов: не заданы роли администрации (они пингуются и решают запросы)");
    if (s.requestChannelId && !s.requestPanelMessageId) out.push("запрос материалов: сообщение с кнопкой ещё не отправлено в канал");
  }
  return out;
}

function serverScreen(client: Client, gid: string): Screen {
  const s = getServer(gid);
  if (!s) return withNote(serversScreen(client), "Такого фракционного сервера уже нет.");
  const probs = problems(s);
  const lines = [
    `🌐 **Сеть › Фракционный сервер «${guildLabel(client, gid)}»**`,
    `Фракция: ${factionName(s.factionCode)} · Управляющий: **${guildLabel(client, s.hubGuildId)}**`,
    `Роль фракции (на управляющем): ${s.factionCode ? rolesLabel(client, s.hubGuildId, serverRoleIds(s)) : "сначала выберите фракцию"} · Пинг: ${onOff(s.factionCode ? factionPingEnabled(s.hubGuildId, s.factionCode) : true)}`,
    `Канал предупреждений игрокам: ${channelLabel(client, s.warnChannelId)}`,
    `Роль Capture: ${roleLabel(client, gid, s.captureRoleId)}`,
    `Голосовой канал собраний: ${channelLabel(client, s.meetingVoiceChannelId)}`,
    `Канал запросов материалов: ${channelLabel(client, s.requestChannelId)} · сообщение с кнопкой: ${s.requestPanelMessageId ? "отправлено" : "нет"}`,
    `Роли администрации (этого сервера): ${s.adminRoleIds.length ? s.adminRoleIds.map((id) => roleLabel(client, gid, id)).join(", ") : "не заданы"}`,
    "",
    "**Функции на этом сервере** (кнопка показывает текущее состояние, нажатие переключает):",
    ...FEATURES.map((f) => `${onOff(s.features[f.key])} ${f.title}${globalFeature(f.key) ? "" : " ⚠️ **выключено глобально** (Сеть › Функции): автоматически не работает"}`),
    ...(probs.length ? ["", "⚠️ **Не хватает:**", ...probs.map((p) => `• ${p}`)] : []),
  ];
  const factionSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`${P}fsel:${gid}`)
      .setPlaceholder("Фракция этого сервера")
      .addOptions(KNOWN_FACTIONS.map((f) => ({ label: f.name, value: f.code, default: f.code === s.factionCode })))
  );
  return {
    content: lines.join("\n"),
    components: [
      factionSelect,
      row(
        btn(`${P}ask:roles:${gid}`, "Роль фракции", ButtonStyle.Primary),
        toggleBtn(`${P}ptoggle:${gid}`, "Пинг", s.factionCode ? factionPingEnabled(s.hubGuildId, s.factionCode) : true),
        btn(`${P}ask:warn:${gid}`, "Канал предупреждений"),
        btn(`${P}ask:cap:${gid}`, "Роль Capture"),
        btn(`${P}ask:voice:${gid}`, "Голосовой канал")
      ),
      row(...FEATURES.map((f) => toggleBtn(`${P}stoggle:${f.key}:${gid}`, featureShort(f.key), s.features[f.key])), btn(`${P}nickrun:${gid}`, "🔍 Проверить ники", ButtonStyle.Primary)),
      row(btn(`${P}ask:reqch:${gid}`, "Канал запросов"), btn(`${P}ask:admroles:${gid}`, "Роли администрации"), btn(`${P}pubpanel:${gid}`, "📨 Сообщение запросов", ButtonStyle.Primary)),
      row(btn(`${P}cf:srm:${gid}`, "Убрать из сети", ButtonStyle.Danger), btn(`${P}srvs`, "◀ К списку")),
    ],
  };
}

function confirmScreen(text: string, yesId: string, noId: string): Screen {
  return { content: text, components: [row(btn(yesId, "Подтвердить", ButtonStyle.Danger), btn(noId, "Отмена"))] };
}

// ===================== ДЕЙСТВИЯ =====================

async function handleAsk(i: ButtonInteraction, kind: string, gid: string, code?: string): Promise<void> {
  if (kind === "froles") {
    if (!getHub(gid) || !code) return void (await fail(i, "Управляющий сервер не найден."));
    return void (await i.showModal(buildModal(`${P}m:froles:${gid}:${code}`, `Роль: ${factionName(code).replace(/\*/g, "")}`.slice(0, 45), [{ id: "roles", label: "ID или @роли управляющего сервера; none — очистить", value: factionRoleIds(gid, code).join(" "), required: true, long: true }])));
  }
  if (kind === "mtext") {
    return void (await i.showModal(buildModal(`${P}m:mtext:x`, "Текст «Запрос материалов»", [{ id: "text", label: "Текст сообщения (none — стандартный)", value: getMaterialText() ?? DEFAULT_MATERIAL_TEXT, required: true, long: true, maxLength: MATERIAL_TEXT_MAX }])));
  }
  const s = getServer(gid);
  if (!s) return void (await fail(i, "Такого фракционного сервера уже нет."));
  switch (kind) {
    case "reqch":
      return void (await i.showModal(buildModal(`${P}m:reqch:${gid}`, "Канал запросов материалов", [{ id: "ch", label: "ID канала ЭТОГО сервера; none — убрать", value: s.requestChannelId ?? "", required: true }])));
    case "admroles":
      return void (await i.showModal(buildModal(`${P}m:admroles:${gid}`, "Роли администрации", [{ id: "roles", label: "ID или @роли ЭТОГО сервера; none — очистить", value: s.adminRoleIds.join(" "), required: true, long: true }])));
    case "roles":
      if (!s.factionCode) return void (await fail(i, "Сначала выберите фракцию этого сервера."));
      return void (await i.showModal(buildModal(`${P}m:roles:${gid}`, "Роль фракции", [{ id: "roles", label: "ID или @роли управляющего сервера; none — очистить", value: serverRoleIds(s).join(" "), required: true, long: true }])));
    case "warn":
      return void (await i.showModal(buildModal(`${P}m:warn:${gid}`, "Канал предупреждений", [{ id: "ch", label: "ID канала ЭТОГО фракционного сервера; none — убрать", value: s.warnChannelId ?? "", required: true }])));
    case "cap":
      return void (await i.showModal(buildModal(`${P}m:cap:${gid}`, "Роль Capture", [{ id: "role", label: "ID роли Capture этого сервера; none — убрать", value: s.captureRoleId ?? "", required: true }])));
    case "voice":
      return void (await i.showModal(buildModal(`${P}m:voice:${gid}`, "Голосовой канал собраний", [{ id: "ch", label: "ID голосового канала этого сервера; none — убрать", value: s.meetingVoiceChannelId ?? "", required: true }])));
  }
}

type SaveRes = { ok: true; note: string } | { ok: false; text: string };

/** Проверяет роли на управляющем сервере и записывает их фракции. */
async function saveFactionRoles(client: Client, hub: string, code: string, raw: string): Promise<SaveRes> {
  if (NONE_RE.test(raw)) {
    setFactionRoles(hub, code, []);
    return { ok: true, note: "✅ Роль фракции очищена." };
  }
  const ids = parseIds(raw);
  if (!ids.length) return { ok: false, text: "Не нашёл ни одного ID. Укажите ID или @упоминания через пробел." };
  for (const id of ids) {
    const res = await checkRoleIn(client, hub, id);
    if (!res.ok) return { ok: false, text: `${res.text} Роли берутся с управляющего сервера. Ничего не изменено.` };
  }
  const res = setFactionRoles(hub, code, ids);
  if (!res.ok) return { ok: false, text: res.text };
  return { ok: true, note: `✅ Роль фракции: ${ids.map((id) => roleLabel(client, hub, id)).join(", ")}.` };
}

async function handleMaterialTextModal(i: ModalSubmitInteraction): Promise<void> {
  const raw = i.fields.getTextInputValue("text").trim();
  if (NONE_RE.test(raw)) setMaterialText(null);
  else if (!raw) return void (await fail(i, "Текст пустой. Ничего не изменено."));
  else setMaterialText(raw);
  await i.deferUpdate().catch(() => {});
  const res = await refreshAllPanels(i.client);
  const note = `✅ Текст сохранён. Обновлено сообщений на серверах: ${res.updated}${res.failed.length ? `. ⚠️ Не удалось обновить: ${res.failed.join(", ")}` : ""}.`;
  await showDeferred(i, withNote(featuresScreen(), note));
}

async function handleFactionRolesModal(i: ModalSubmitInteraction, hub: string, code: string): Promise<void> {
  if (!getHub(hub)) return void (await fail(i, "Управляющий сервер не найден."));
  const res = await saveFactionRoles(i.client, hub, code, i.fields.getTextInputValue("roles").trim());
  return res.ok ? show(i, withNote(factionScreen(i.client, hub, code), res.note)) : void (await fail(i, res.text));
}

async function handleModal(i: ModalSubmitInteraction, kind: string, gid: string): Promise<void> {
  const client = i.client;
  const s = getServer(gid);
  if (!s) return void (await fail(i, "Такого фракционного сервера уже нет."));
  const get = (id: string): string => i.fields.getTextInputValue(id).trim();
  const done = (note: string) => show(i, withNote(serverScreen(client, gid), note));

  if (kind === "roles") {
    if (!s.factionCode) return void (await fail(i, "Сначала выберите фракцию этого сервера."));
    const res = await saveFactionRoles(client, s.hubGuildId, s.factionCode, get("roles"));
    return res.ok ? done(res.note) : void (await fail(i, res.text));
  }
  if (kind === "reqch") {
    const raw = get("ch");
    if (NONE_RE.test(raw)) {
      updateServer(gid, { requestChannelId: null, requestPanelMessageId: null });
      return done("✅ Канал запросов убран.");
    }
    const id = parseIds(raw)[0];
    if (!id) return void (await fail(i, "Не нашёл ID канала. Скопируйте ID правой кнопкой (режим разработчика) или вставьте #канал."));
    const res = await checkTextChannelIn(client, gid, id);
    if (!res.ok) return void (await fail(i, res.text));
    // Другой канал: старое сообщение с кнопкой там остаётся, для нового канала бот отправит новое.
    updateServer(gid, id === s.requestChannelId ? {} : { requestChannelId: res.id, requestPanelMessageId: null });
    return done(`✅ Канал запросов материалов: #${res.name}. Нажмите «Сообщение запросов», чтобы отправить в него сообщение с кнопкой.`);
  }
  if (kind === "admroles") {
    const raw = get("roles");
    if (NONE_RE.test(raw)) {
      updateServer(gid, { adminRoleIds: [] });
      return done("✅ Роли администрации очищены.");
    }
    const ids = parseIds(raw);
    if (!ids.length) return void (await fail(i, "Не нашёл ни одного ID. Укажите ID или @упоминания через пробел."));
    for (const id of ids) {
      const res = await checkRoleIn(client, gid, id);
      if (!res.ok) return void (await fail(i, `${res.text} Роли берутся с ЭТОГО фракционного сервера. Ничего не изменено.`));
    }
    updateServer(gid, { adminRoleIds: ids });
    return done(`✅ Роли администрации: ${ids.map((id) => roleLabel(client, gid, id)).join(", ")}.`);
  }
  if (kind === "warn" || kind === "voice") {
    const raw = get("ch");
    const save = (value: string | null) => updateServer(gid, kind === "warn" ? { warnChannelId: value } : { meetingVoiceChannelId: value });
    if (NONE_RE.test(raw)) {
      save(null);
      return done("✅ Канал убран.");
    }
    const id = parseIds(raw)[0];
    if (!id) return void (await fail(i, "Не нашёл ID канала. Скопируйте ID правой кнопкой (режим разработчика) или вставьте #канал."));
    const res = kind === "warn" ? await checkTextChannelIn(client, gid, id) : await checkVoiceChannelIn(client, gid, id);
    if (!res.ok) return void (await fail(i, res.text));
    save(res.id);
    return done(`✅ ${kind === "warn" ? "Канал предупреждений" : "Голосовой канал собраний"}: #${res.name}.`);
  }
  if (kind === "cap") {
    const raw = get("role");
    if (NONE_RE.test(raw)) {
      updateServer(gid, { captureRoleId: null });
      return done("✅ Роль Capture убрана.");
    }
    const id = parseIds(raw)[0];
    if (!id) return void (await fail(i, "Не нашёл ID роли."));
    const res = await checkRoleIn(client, gid, id);
    if (!res.ok) return void (await fail(i, res.text));
    updateServer(gid, { captureRoleId: res.id });
    return done(`✅ Роль Capture: @${res.name}.`);
  }
}

/** Привязка сервера к управляющему и переход на его карточку. */
/** Приводит команды сервера в порядок в фоне (фракционный: убрать все; обычный: вернуть); о сбое сообщает отдельно. */
function syncCommandsLater(i: PanelInteraction, guildId: string): void {
  syncGuildCommands(i.client, guildId).catch((err) => {
    console.error(`[network] Не удалось обновить команды сервера ${guildId}:`, err);
    void i.followUp({ content: `⚠️ Не удалось обновить команды на сервере «${guildLabel(i.client, guildId)}». Запустите \`deploy-commands\`: он приведёт все серверы в порядок.`, ephemeral: true }).catch(() => {});
  });
}

async function attach(client: Client, i: PanelInteraction, guildId: string, hubId: string): Promise<void> {
  const res = addServer(guildId, hubId);
  if (!res.ok) return fail(i, res.text);
  await show(i, withNote(serverScreen(client, guildId), "✅ Сервер добавлен. Команды бота на нём убираются. Выберите фракцию и заполните настройки ниже."));
  syncCommandsLater(i, guildId);
}

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1, a2] = args;
  const client = interaction.client;
  if (action === "m" && a1 === "mtext") return handleMaterialTextModal(interaction as ModalSubmitInteraction);
  if (action === "m" && a1 === "froles") return handleFactionRolesModal(interaction as ModalSubmitInteraction, a2, args[3]);
  if (action === "m") return handleModal(interaction as ModalSubmitInteraction, a1, a2);
  if (action === "ask") return handleAsk(interaction as ButtonInteraction, a1, a2, args[3]);
  // Кнопки под сообщениями о никах (Предупредить / Снять роль / Кикнуть / Пропустить): a1 — id случая, a2 — этап, args[3] — действие.
  if (action === "nick") return handleNickButton(interaction as ButtonInteraction, a1, a2, args[3]);

  if (interaction.isChannelSelectMenu()) {
    if (action !== "rpick") return;
    const gid = a1;
    const key = a2 as RouteKey;
    const def = routeDef(key);
    if (!def || !getHub(gid)) return void (await fail(interaction, "Управляющий сервер или маршрут не найден."));
    const res = await checkTextChannelIn(client, gid, interaction.values[0]);
    if (!res.ok) return void (await fail(interaction, res.text));
    setRoute(gid, key, res.id);
    let note = `✅ «${def.title}» — #${res.name}.`;
    if (def.visibility === "admin" && (await everyoneSees(client, res.id))) note += "\n⚠️ Этот канал виден всем (@everyone), а информация в нём админская. Закройте канал от игроков в правах Discord.";
    return show(interaction, withNote(hubScreen(client, gid), note));
  }

  if (interaction.isStringSelectMenu()) {
    const v = interaction.values[0];
    switch (action) {
      case "hubsel":
        return show(interaction, hubScreen(client, v));
      case "hubadd": {
        const res = addHub(v);
        return res.ok ? show(interaction, withNote(hubScreen(client, v), "✅ Сервер добавлен как управляющий. Выберите каналы ниже.")) : fail(interaction, res.text);
      }
      case "srvsel":
        return show(interaction, serverScreen(client, v));
      case "fcsel":
        return show(interaction, factionScreen(client, a1, v));
      case "srvadd": {
        const hubs = listHubs();
        if (!hubs.length) return void (await fail(interaction, "Сначала добавьте управляющий сервер (кнопка «Управляющие серверы»)."));
        if (hubs.length === 1) return attach(client, interaction, v, hubs[0].guildId);
        return show(interaction, pickHubScreen(client, v));
      }
      case "sethub":
        return attach(client, interaction, a1, v);
      case "fsel": {
        const res = updateServer(a1, { factionCode: v });
        return res.ok ? show(interaction, withNote(serverScreen(client, a1), `✅ Фракция: ${factionName(v)}.`)) : fail(interaction, res.text);
      }
    }
    return;
  }

  switch (action) {
    case "home":
      return show(interaction, homeScreen(client));
    case "backup": {
      // Отправка в личку занимает пару секунд: подтверждаем нажатие и потом перерисовываем экран.
      const btnI = interaction as ButtonInteraction;
      await btnI.deferUpdate();
      const result = await sendBackupNow(client);
      return showDeferred(btnI, withNote(homeScreen(client), result.text));
    }
    case "hubs":
      return show(interaction, hubsScreen(client));
    case "srvs":
      return show(interaction, serversScreen(client));
    case "feat":
      return show(interaction, featuresScreen());
    case "ftoggle": {
      const key = a1 as FeatureKey;
      if (!FEATURES.some((f) => f.key === key)) return;
      setGlobalFeature(key, !globalFeature(key));
      return show(interaction, withNote(featuresScreen(), `${onOff(globalFeature(key))} ${featureTitle(key)}: ${globalFeature(key) ? "включено" : "выключено"} (глобально).`));
    }
    case "stoggle": {
      const key = a1 as FeatureKey;
      const s = getServer(a2);
      if (!s || !FEATURES.some((f) => f.key === key)) return void (await fail(interaction, "Сервер или функция не найдены."));
      setServerFeature(a2, key, !s.features[key]);
      return show(interaction, withNote(serverScreen(client, a2), `${onOff(getServer(a2)!.features[key])} ${featureTitle(key)} на этом сервере: ${getServer(a2)!.features[key] ? "включено" : "выключено"}.`));
    }
    case "nickrun":
    case "nickrunhub": {
      // Долгое действие (загрузка участников): сначала подтверждаем нажатие, потом перерисовываем панель.
      const btnI = interaction as ButtonInteraction;
      const forHub = action === "nickrunhub";
      const ids = forHub ? hubNickServers(a1) : [a1];
      if (forHub && !getHub(a1)) return void (await fail(interaction, "Управляющий сервер не найден."));
      if (!forHub && !getServer(a1)) return void (await fail(interaction, "Фракционный сервер не найден."));
      if (!ids.length) return void (await fail(interaction, "Нет серверов, где можно запустить проверку: ни у одного фракционного сервера не задана роль Capture."));
      await btnI.deferUpdate();
      const lines = await runForcedNickCheck(client, ids.slice(0, 15), interaction.user.id);
      if (ids.length > 15) lines.push(`… и ещё серверов: ${ids.length - 15} (запустите их по одному).`);
      const back = forHub ? hubScreen(client, a1) : serverScreen(client, a1);
      return showDeferred(btnI, withNote(back, ["🔍 **Принудительная проверка ников**", ...lines].join("\n")));
    }
    case "ptoggle": {
      const s = getServer(a1);
      if (!s) return void (await fail(interaction, "Сервер не найден."));
      if (!s.factionCode) return void (await fail(interaction, "Сначала выберите фракцию этого сервера."));
      const on = !factionPingEnabled(s.hubGuildId, s.factionCode);
      setFactionPing(s.hubGuildId, s.factionCode, on);
      return show(interaction, withNote(serverScreen(client, a1), `${onOff(on)} Пинг роли фракции: ${on ? "включён" : "выключен"}.`));
    }
    case "fcs":
      return show(interaction, factionsScreen(client, a1));
    case "pubpanel": {
      if (!getServer(a1)) return void (await fail(interaction, "Сервер не найден."));
      const btnI = interaction as ButtonInteraction;
      await btnI.deferUpdate();
      const res = await publishPanel(client, a1);
      return showDeferred(btnI, withNote(serverScreen(client, a1), res.ok ? `✅ Сообщение запроса материалов ${res.action}.` : `⚠️ ${res.text}`));
    }
    case "fptoggle": {
      if (!getHub(a1)) return void (await fail(interaction, "Управляющий сервер не найден."));
      const on = !factionPingEnabled(a1, a2);
      setFactionPing(a1, a2, on);
      return show(interaction, withNote(factionScreen(client, a1, a2), `${onOff(on)} Пинг роли фракции: ${on ? "включён" : "выключен"}.`));
    }
    case "srvsel_btn":
      return show(interaction, serverScreen(client, a1));
    case "cf": {
      if (a1 === "hrm") return show(interaction, confirmScreen(`**Убрать «${guildLabel(client, a2)}» из управляющих?** Выбранные каналы будут забыты. Сделать можно, только если к нему не привязано фракционных серверов.`, `${P}do:hrm:${a2}`, `${P}hubsel_back:${a2}`));
      if (a1 === "srm") return show(interaction, confirmScreen(`**Убрать «${guildLabel(client, a2)}» из сети фракционных серверов?** Настройки сервера (фракция, роли, каналы) будут забыты; проверки ников и присутствия на нём прекратятся.`, `${P}do:srm:${a2}`, `${P}srv_back:${a2}`));
      return;
    }
    case "hubsel_back":
      return show(interaction, hubScreen(client, a1));
    case "srv_back":
      return show(interaction, serverScreen(client, a1));
    case "do": {
      if (a1 === "hrm") {
        const res = removeHub(a2);
        return res.ok ? show(interaction, withNote(hubsScreen(client), "✅ Управляющий сервер убран из сети.")) : show(interaction, withNote(hubScreen(client, a2), `⚠️ ${res.text}`));
      }
      if (a1 === "srm") {
        const res = removeServer(a2);
        if (!res.ok) return fail(interaction, res.text);
        await show(interaction, withNote(serversScreen(client), "✅ Сервер убран из сети. Команды бота на нём возвращаются."));
        return syncCommandsLater(interaction, a2);
      }
      return;
    }
  }
}

const panel: Panel = {
  id: ID,
  allowed: (userId) => isCreatorOrModerator(userId),
  denyText: "Это доступно только создателю и модераторам бота.",
  async open(interaction: ChatInputCommandInteraction) {
    await interaction.reply({ ...homeScreen(interaction.client), ephemeral: true, allowedMentions: { parse: [] } });
  },
  handle,
};

registerPanel(panel);
