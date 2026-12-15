// ===================== ПРИСУТСТВИЕ НА СОБРАНИИ ПО ГОЛОСОВОМУ КАНАЛУ =====================
//
// Фракционный сервер (network/store.ts) хранит «Голосовой канал собраний» — это может быть обычный
// голосовой канал или трибуна. Пока идёт собрание, планировщик (service.ts) каждый тик смотрит, кто в этом
// канале, и копит время каждого человека. Кто пробыл в канале не меньше VOICE_MIN_MS, тот в проверке
// присутствия автоматически помечается «был». Старший админ по-прежнему может поменять любое решение.
// «Не был» бот сам никогда не ставит: отсутствие в канале ещё не значит, что человека не было на собрании.

import type { Client } from "discord.js";
import { factionRoleIds, featureOn, listServers } from "../network/store.js";
import type { Occurrence } from "./store.js";
import { MINUTE_MS } from "./time.js";

/** За сколько до начала собрания бот начинает считать время в канале (люди заходят заранее). */
export const VOICE_WINDOW_BEFORE_MS = 10 * MINUTE_MS;
/** Сколько после начала собрания время в канале ещё считается. */
export const VOICE_WINDOW_AFTER_MS = 60 * MINUTE_MS;
/** Сколько минут в канале нужно набрать (суммарно), чтобы бот сам поставил «был». */
export const VOICE_MIN_MS = 5 * MINUTE_MS;
/** Больше этого за один замер не засчитывается (бот перезапускался или тик задержался). */
const MAX_SAMPLE_GAP_MS = 2 * MINUTE_MS;

export interface VoiceTarget {
  guildId: string;
  channelId: string;
}

/**
 * Голосовой канал этого собрания. Собрание регистрируется на управляющем сервере с ролью фракции;
 * фракционный сервер — тот, чья фракция (панель сети) имеет эту роль.
 * null — канал не определён или функция «присутствие» на том сервере выключена.
 */
export function meetingVoiceTarget(occ: Occurrence): VoiceTarget | null {
  if (occ.kind !== "meeting" || !occ.pingRoleId) return null;
  const server = listServers(occ.guildId).find(
    (s) => s.meetingVoiceChannelId && !!s.factionCode && factionRoleIds(s.hubGuildId, s.factionCode).includes(occ.pingRoleId!) && featureOn("meetingPresence", s.guildId)
  );
  return server ? { guildId: server.guildId, channelId: server.meetingVoiceChannelId! } : null;
}

/** Сейчас идёт окно, в котором время в канале считается. */
export function inVoiceWindow(occ: Occurrence, now: number): boolean {
  return now >= occ.startAt - VOICE_WINDOW_BEFORE_MS && now <= occ.startAt + VOICE_WINDOW_AFTER_MS;
}

/** Кто сейчас в канале (по кэшу голосовых состояний; нужен интент GuildVoiceStates). null — сервер недоступен. */
export function readVoiceMembers(client: Client, target: VoiceTarget): string[] | null {
  const guild = client.guilds.cache.get(target.guildId);
  if (!guild) return null;
  const ids: string[] = [];
  for (const state of guild.voiceStates.cache.values()) {
    if (state.channelId !== target.channelId) continue;
    if (state.member?.user.bot) continue;
    ids.push(state.id);
  }
  return ids;
}

/** Записывает замер: каждому, кто был в канале, добавляется время с прошлого замера. Возвращает true, если данные изменились. */
export function recordVoice(occ: Occurrence, memberIds: string[], now: number): boolean {
  const elapsed = occ.voiceSampledAt !== undefined ? Math.min(Math.max(now - occ.voiceSampledAt, 0), MAX_SAMPLE_GAP_MS) : 0;
  occ.voiceSampledAt = now;
  occ.voice ??= {};
  for (const id of memberIds) {
    const entry = occ.voice[id] ?? { ms: 0, lastSeenAt: now };
    entry.ms += elapsed;
    entry.lastSeenAt = now;
    occ.voice[id] = entry;
  }
  return true;
}

/** Набрал ли человек достаточно времени в канале. */
export const voiceEnough = (occ: Occurrence, userId: string): boolean => (occ.voice?.[userId]?.ms ?? 0) >= VOICE_MIN_MS;

/** Минуты в канале, округлённые вниз; null — бот не вёл замеры этого собрания. */
export function voiceMinutes(occ: Occurrence, userId: string): number | null {
  if (occ.voiceSampledAt === undefined) return null;
  return Math.floor((occ.voice?.[userId]?.ms ?? 0) / MINUTE_MS);
}

/**
 * Кого из списка проверки пора автоматически пометить «был»: набрал время в канале, решения старшего ещё нет
 * и бот этого человека раньше не помечал (если старший снял отметку, она сама не вернётся).
 */
export function voiceNewlyPresent(occ: Occurrence): string[] {
  if (!occ.adminIds) return [];
  return occ.adminIds.filter((id) => !occ.confirm[id] && !occ.voiceApplied?.[id] && voiceEnough(occ, id));
}
