// ===================== СЕТЬ СЕРВЕРОВ: УПРАВЛЯЮЩИЕ И ФРАКЦИОННЫЕ =====================
//
// У каждой фракции свой Discord-сервер. Бот связывает их в одну инфраструктуру:
//   • УПРАВЛЯЮЩИЙ сервер (hub): куда приходит вся админская информация и где работают админы бота.
//     У него есть «маршруты» — каналы под назначение, у каждого своя видимость:
//     «админский» (игроки не должны его видеть) или «для игроков».
//   • ФРАКЦИОННЫЙ сервер: привязан к одному управляющему и к фракции. Здесь бот следит за голосовым каналом
//     собраний (автоподтверждение присутствия) и за никами игроков с ролью Capture.
//
// Файл: data/network.json (NETWORK_DATA_FILE). Пишется атомарно и попадает в суточные бэкапы (storage.ts).
// Каждая функция включается и выключается отдельно: глобально и на каждом фракционном сервере.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

// ---------------- маршруты каналов управляющего сервера ----------------

export type Visibility = "admin" | "public";

export interface RouteDef {
  key: RouteKey;
  title: string;
  visibility: Visibility;
  hint: string;
}

/** Куда бот пишет на управляющем сервере. Новые виды публикаций добавляются сюда. */
export const ROUTES = [
  {
    key: "nickReview",
    title: "Проверка ников каптеров",
    visibility: "admin",
    hint: "Сюда приходят сообщения «ник не соответствует форме» с кнопками. Только для админов.",
  },
] as const satisfies readonly RouteDef[];

export type RouteKey = "nickReview";
export const routeDef = (key: string): RouteDef | undefined => ROUTES.find((r) => r.key === key);

// ---------------- функции, которые можно включать и выключать ----------------

export const FEATURES = [
  { key: "meetingPresence", title: "Автоподтверждение присутствия на собрании" },
  { key: "nickCheck", title: "Проверка ников каптеров (роль Capture)" },
  { key: "materialRequests", title: "Запрос материалов (кнопка, форма, одобрение администрацией)" },
] as const;
export type FeatureKey = (typeof FEATURES)[number]["key"];
export const featureTitle = (key: FeatureKey): string => FEATURES.find((f) => f.key === key)!.title;

// ---------------- данные ----------------

export interface HubConfig {
  guildId: string;
  /** Маршрут → ID канала на этом сервере. */
  routes: Partial<Record<RouteKey, string>>;
}

export interface FactionServer {
  guildId: string;
  /** Управляющий сервер, куда идёт информация с этого. */
  hubGuildId: string;
  /** Код фракции из KNOWN_FACTIONS (F_GANG_BLOODS…); null — ещё не выбрана. */
  factionCode: string | null;
  /** Канал НА ЭТОМ (фракционном) сервере: туда бот пишет игроку «установите ник по форме». */
  warnChannelId: string | null;
  /** Роль Capture на этом сервере. */
  captureRoleId: string | null;
  /** Голосовой канал собраний на этом сервере. */
  meetingVoiceChannelId: string | null;
  /** Канал НА ЭТОМ сервере, где лежит сообщение «Запрос материалов» и появляются запросы. */
  requestChannelId: string | null;
  /** Сообщение с текстом и кнопкой «Сделать запрос» в этом канале (бот правит его при смене текста). */
  requestPanelMessageId: string | null;
  /** Роли администрации ЭТОГО сервера (игровой): их пингуют запросы, и только они одобряют и отказывают. */
  adminRoleIds: string[];
  features: Record<FeatureKey, boolean>;
}

/**
 * Фракция на управляющем сервере: название (код) → роль → сервер. Роль может быть задана, пока сервера ещё нет.
 * По этой роли бот пингует и понимает, чьё это собрание.
 */
export interface HubFaction {
  hubGuildId: string;
  /** Код фракции из KNOWN_FACTIONS. */
  code: string;
  /** Роли УПРАВЛЯЮЩЕГО сервера: пингуются в сообщениях о фракции; первая — роль собрания. */
  roleIds: string[];
  /** Пинг ролей можно выключить, не стирая сами роли. */
  pingEnabled: boolean;
}

const factionKey = (hubGuildId: string, code: string): string => `${hubGuildId}|${code}`;

interface NetworkData {
  hubs: Record<string, HubConfig>;
  servers: Record<string, FactionServer>;
  factions: Record<string, HubFaction>;
  /** Текст сообщения «Запрос материалов» (один для всех фракций); null — стандартный. */
  materialText: string | null;
  /** Общие выключатели: функция работает на сервере, только если включена и здесь, и у самого сервера. */
  features: Record<FeatureKey, boolean>;
}

const DATA_FILE = process.env.NETWORK_DATA_FILE || `${process.cwd()}/data/network.json`;
export const NETWORK_FILE = DATA_FILE;
registerStoreFile(DATA_FILE);

const allFeatures = (value: boolean): Record<FeatureKey, boolean> => Object.fromEntries(FEATURES.map((f) => [f.key, value])) as Record<FeatureKey, boolean>;

function emptyStore(): NetworkData {
  return { hubs: {}, servers: {}, factions: {}, materialText: null, features: allFeatures(true) };
}

function mergeFeatures(raw: unknown, fallback: boolean): Record<FeatureKey, boolean> {
  const out = allFeatures(fallback);
  if (raw && typeof raw === "object") {
    for (const f of FEATURES) {
      const v = (raw as Record<string, unknown>)[f.key];
      if (typeof v === "boolean") out[f.key] = v;
    }
  }
  return out;
}

function load(): NetworkData {
  const base = emptyStore();
  try {
    if (!hasStoreFile(DATA_FILE)) return base;
    const raw = JSON.parse(readStoreFile(DATA_FILE));
    const hubs: Record<string, HubConfig> = {};
    for (const [id, h] of Object.entries<any>(raw.hubs ?? {})) {
      hubs[id] = { guildId: id, routes: h && typeof h.routes === "object" && h.routes ? h.routes : {} };
    }
    const servers: Record<string, FactionServer> = {};
    const factions: Record<string, HubFaction> = {};
    for (const f of Object.values<any>(raw.factions ?? {})) {
      if (!f || typeof f.hubGuildId !== "string" || typeof f.code !== "string") continue;
      factions[factionKey(f.hubGuildId, f.code)] = {
        hubGuildId: f.hubGuildId,
        code: f.code,
        roleIds: Array.isArray(f.roleIds) ? f.roleIds.filter((x: unknown) => typeof x === "string") : [],
        pingEnabled: typeof f.pingEnabled === "boolean" ? f.pingEnabled : true,
      };
    }
    for (const [id, s] of Object.entries<any>(raw.servers ?? {})) {
      if (!s || typeof s.hubGuildId !== "string") continue;
      servers[id] = {
        guildId: id,
        hubGuildId: s.hubGuildId,
        factionCode: typeof s.factionCode === "string" ? s.factionCode : null,
        warnChannelId: typeof s.warnChannelId === "string" ? s.warnChannelId : null,
        captureRoleId: typeof s.captureRoleId === "string" ? s.captureRoleId : null,
        meetingVoiceChannelId: typeof s.meetingVoiceChannelId === "string" ? s.meetingVoiceChannelId : null,
        requestChannelId: typeof s.requestChannelId === "string" ? s.requestChannelId : null,
        requestPanelMessageId: typeof s.requestPanelMessageId === "string" ? s.requestPanelMessageId : null,
        adminRoleIds: Array.isArray(s.adminRoleIds) ? s.adminRoleIds.filter((x: unknown) => typeof x === "string") : [],
        features: mergeFeatures(s.features, true),
      };
    }
    // Старый формат: роли хранились на самом сервере. Переносим их на фракцию (если уже есть своя запись — не трогаем).
    for (const [id, s] of Object.entries<any>(raw.servers ?? {})) {
      const server = servers[id];
      if (!server?.factionCode) continue;
      const key = factionKey(server.hubGuildId, server.factionCode);
      if (factions[key]) continue;
      const roleIds: string[] = Array.isArray(s.pingRoleIds) ? s.pingRoleIds.filter((x: unknown) => typeof x === "string") : [];
      if (roleIds.length || s.pingEnabled === false) factions[key] = { hubGuildId: server.hubGuildId, code: server.factionCode, roleIds, pingEnabled: s.pingEnabled !== false };
    }
    return { hubs, servers, factions, materialText: typeof raw.materialText === "string" ? raw.materialText : null, features: mergeFeatures(raw.features, true) };
  } catch (err) {
    console.error("[network] Не удалось прочитать файл сети серверов, начинаю с пустого:", err);
    return base;
  }
}

const data: NetworkData = load();
let saveScheduled = false;

function persist(): void {
  if (saveScheduled) return;
  saveScheduled = true;
  queueMicrotask(() => {
    saveScheduled = false;
    try {
      mkdirSync(dirname(DATA_FILE), { recursive: true });
      writeStoreFile(DATA_FILE, JSON.stringify(data, null, 2));
    } catch (err) {
      console.error("[network] Не удалось сохранить файл сети серверов:", err);
    }
  });
}

// ---------------- чтение ----------------

export const listHubs = (): HubConfig[] => Object.values(data.hubs);
export const getHub = (guildId: string): HubConfig | null => data.hubs[guildId] ?? null;
export const isHub = (guildId: string | null | undefined): boolean => !!guildId && !!data.hubs[guildId];

export const listServers = (hubGuildId?: string): FactionServer[] => Object.values(data.servers).filter((s) => !hubGuildId || s.hubGuildId === hubGuildId);
export const getServer = (guildId: string): FactionServer | null => data.servers[guildId] ?? null;
export const isFactionServer = (guildId: string | null | undefined): boolean => !!guildId && !!data.servers[guildId];
export const serverByFaction = (hubGuildId: string, factionCode: string): FactionServer | null =>
  listServers(hubGuildId).find((s) => s.factionCode === factionCode) ?? null;

export const globalFeature = (key: FeatureKey): boolean => data.features[key];

/** Функция работает на фракционном сервере, только если она включена и глобально, и для самого сервера. */
export function featureOn(key: FeatureKey, serverGuildId: string): boolean {
  const s = data.servers[serverGuildId];
  return !!s && data.features[key] && s.features[key];
}

/** Канал маршрута на управляющем сервере. */
export const routeChannel = (hubGuildId: string, key: RouteKey): string | null => data.hubs[hubGuildId]?.routes[key] ?? null;

export const listHubFactions = (hubGuildId: string): HubFaction[] => Object.values(data.factions).filter((f) => f.hubGuildId === hubGuildId);
export const getHubFaction = (hubGuildId: string, code: string): HubFaction | null => data.factions[factionKey(hubGuildId, code)] ?? null;
/** Роли фракции на управляющем сервере (пусто, если не заданы). Первая — роль собрания. */
export const factionRoleIds = (hubGuildId: string, code: string): string[] => data.factions[factionKey(hubGuildId, code)]?.roleIds ?? [];
/** Роли фракции, к которой привязан сервер. */
export const serverRoleIds = (server: FactionServer): string[] => (server.factionCode ? factionRoleIds(server.hubGuildId, server.factionCode) : []);
export const factionPingEnabled = (hubGuildId: string, code: string): boolean => data.factions[factionKey(hubGuildId, code)]?.pingEnabled ?? true;

/** Пинг ролей для сообщения об этом сервере: пустая строка, если пинг выключен или ролей нет. */
export function pingText(server: FactionServer): string {
  if (!server.factionCode || !factionPingEnabled(server.hubGuildId, server.factionCode)) return "";
  return serverRoleIds(server).map((id) => `<@&${id}>`).join(" ");
}

// ---------------- изменение ----------------

export type Result = { ok: true } | { ok: false; text: string };

export function addHub(guildId: string): Result {
  if (data.hubs[guildId]) return { ok: false, text: "Этот сервер уже управляющий." };
  if (data.servers[guildId]) return { ok: false, text: "Этот сервер уже подключён как фракционный. Сначала уберите его оттуда." };
  data.hubs[guildId] = { guildId, routes: {} };
  persist();
  return { ok: true };
}

export function removeHub(guildId: string): Result {
  if (!data.hubs[guildId]) return { ok: false, text: "Такого управляющего сервера нет." };
  const attached = listServers(guildId).length;
  if (attached) return { ok: false, text: `К нему привязано фракционных серверов: ${attached}. Сначала уберите их или привяжите к другому.` };
  delete data.hubs[guildId];
  for (const [k, f] of Object.entries(data.factions)) if (f.hubGuildId === guildId) delete data.factions[k];
  persist();
  return { ok: true };
}

export function setRoute(hubGuildId: string, key: RouteKey, channelId: string | null): Result {
  const hub = data.hubs[hubGuildId];
  if (!hub) return { ok: false, text: "Управляющий сервер не найден." };
  if (channelId) hub.routes[key] = channelId;
  else delete hub.routes[key];
  persist();
  return { ok: true };
}

export function addServer(guildId: string, hubGuildId: string): Result {
  if (!data.hubs[hubGuildId]) return { ok: false, text: "Управляющий сервер не найден." };
  if (guildId === hubGuildId) return { ok: false, text: "Сервер не может быть привязан сам к себе." };
  if (data.hubs[guildId]) return { ok: false, text: "Этот сервер уже управляющий. Один сервер не может быть и тем и другим." };
  if (data.servers[guildId]) return { ok: false, text: "Этот сервер уже подключён как фракционный." };
  data.servers[guildId] = {
    guildId,
    hubGuildId,
    factionCode: null,
    warnChannelId: null,
    captureRoleId: null,
    meetingVoiceChannelId: null,
    requestChannelId: null,
    requestPanelMessageId: null,
    adminRoleIds: [],
    features: allFeatures(true),
  };
  persist();
  return { ok: true };
}

export function updateServer(guildId: string, patch: Partial<Omit<FactionServer, "guildId" | "features">>): Result {
  const s = data.servers[guildId];
  if (!s) return { ok: false, text: "Фракционный сервер не найден." };
  if (patch.factionCode) {
    const other = Object.values(data.servers).find((x) => x.guildId !== guildId && x.hubGuildId === s.hubGuildId && x.factionCode === patch.factionCode);
    if (other) return { ok: false, text: `Эта фракция уже привязана к другому серверу (ID ${other.guildId}). Сначала освободите её там.` };
  }
  Object.assign(s, patch);
  persist();
  return { ok: true };
}

export function setFactionRoles(hubGuildId: string, code: string, roleIds: string[]): Result {
  if (!data.hubs[hubGuildId]) return { ok: false, text: "Управляющий сервер не найден." };
  const key = factionKey(hubGuildId, code);
  const f = data.factions[key] ?? (data.factions[key] = { hubGuildId, code, roleIds: [], pingEnabled: true });
  f.roleIds = roleIds;
  persist();
  return { ok: true };
}

export function setFactionPing(hubGuildId: string, code: string, on: boolean): Result {
  if (!data.hubs[hubGuildId]) return { ok: false, text: "Управляющий сервер не найден." };
  const key = factionKey(hubGuildId, code);
  const f = data.factions[key] ?? (data.factions[key] = { hubGuildId, code, roleIds: [], pingEnabled: true });
  f.pingEnabled = on;
  persist();
  return { ok: true };
}

export function removeServer(guildId: string): Result {
  if (!data.servers[guildId]) return { ok: false, text: "Такого фракционного сервера нет." };
  delete data.servers[guildId];
  persist();
  return { ok: true };
}

export function setServerFeature(guildId: string, key: FeatureKey, value: boolean): Result {
  const s = data.servers[guildId];
  if (!s) return { ok: false, text: "Фракционный сервер не найден." };
  s.features[key] = value;
  persist();
  return { ok: true };
}

export const getMaterialText = (): string | null => data.materialText;
export function setMaterialText(text: string | null): void {
  data.materialText = text;
  persist();
}

export function setGlobalFeature(key: FeatureKey, value: boolean): void {
  data.features[key] = value;
  persist();
}
