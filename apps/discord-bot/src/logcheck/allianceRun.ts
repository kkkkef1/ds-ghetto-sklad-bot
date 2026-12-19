// ===================== СОЮЗЫ ФРАКЦИЙ: ОБНОВЛЕНИЕ СООБЩЕНИЯ =====================
//
// Вызывается после почасовой докачки общего лога (live.ts) и кнопкой в панели. Читает строки про «союз» из файлов
// суток (rawlog.ts), добавляет новые события, пересчитывает состояние и обновляет ОДНО сообщение в канале союзов.
// Если сообщение не изменилось (тот же отпечаток), Discord не трогаем.

import type { Client, TextBasedChannel } from "discord.js";
import { computeState, parseAllianceRow, type AllianceEvent } from "./alliances.js";
import { buildAllianceEmbed, embedHash } from "./allianceEmbed.js";
import { addAllianceEvents, getAllianceEvents, getAllianceSettings, markAllianceBackfilled, setAllianceMessage } from "./allianceStore.js";
import { listDayKeys, readDayRows } from "./rawlog.js";
import { KNOWN_FACTIONS, getFactions } from "../warehouse/store.js";

const DISCORD_UNKNOWN_MESSAGE = 10008;
let busy = false;

export type AllianceUpdate =
  | { status: "no-channel" | "unchanged" | "created" | "updated" | "busy"; newEvents: number }
  | { status: "error"; newEvents: number; error: string };

/** Названия своих фракций (выбранных в боте), как они пишутся в логах. */
function ownNames(): Set<string> {
  const byCode = new Map(KNOWN_FACTIONS.map((k) => [k.code, k.name]));
  return new Set(getFactions().map((f) => byCode.get(f.code) ?? f.name));
}

async function scanDays(dayKeys: string[]): Promise<number> {
  const found: AllianceEvent[] = [];
  for (const day of dayKeys) {
    for await (const row of readDayRows(day)) {
      if (!/союз/i.test(row.text)) continue;
      const e = parseAllianceRow(row.faction, row.text, row.time);
      if (e) found.push(e);
    }
  }
  return addAllianceEvents(found);
}

async function publish(client: Client, embed: ReturnType<typeof buildAllianceEmbed>, hash: string): Promise<"created" | "updated"> {
  const s = getAllianceSettings();
  const channel = (await client.channels.fetch(s.channelId!).catch(() => null)) as TextBasedChannel | null;
  if (!channel || !("send" in channel)) throw new Error("канал союзов недоступен");
  const payload = { embeds: [embed], allowedMentions: { parse: [] as never[] } };
  if (s.messageId && s.messageChannelId === s.channelId) {
    try {
      const msg = await channel.messages.fetch(s.messageId);
      await msg.edit({ content: "", ...payload });
      setAllianceMessage(s.channelId!, s.messageId, hash);
      return "updated";
    } catch (err) {
      // Сообщение удалили вручную — отправим новое. Любая другая ошибка (сеть, права) — сбой, дубль не плодим.
      if ((err as { code?: number }).code !== DISCORD_UNKNOWN_MESSAGE) throw err;
    }
  }
  const sent = await channel.send(payload);
  setAllianceMessage(s.channelId!, sent.id, hash);
  return "created";
}

/**
 * dayKeys — сутки, которые только что докачаны. force — отправить/обновить сообщение, даже если оно не менялось
 * (после удаления сообщения вручную и т. п.).
 */
export async function updateAlliances(client: Client, dayKeys: string[], opts: { force?: boolean } = {}): Promise<AllianceUpdate> {
  if (busy) return { status: "busy", newEvents: 0 };
  busy = true;
  let newEvents = 0;
  try {
    // Первый запуск: читаем все файлы общего лога, что уже лежат на диске, а не только последние сутки.
    const backfill = !getAllianceSettings().backfilled;
    const days = backfill ? [...new Set([...listDayKeys(), ...dayKeys])].sort() : dayKeys;
    newEvents = await scanDays(days);
    if (backfill) markAllianceBackfilled();

    const s = getAllianceSettings();
    if (!s.channelId) return { status: "no-channel", newEvents };

    const known = KNOWN_FACTIONS.map((k) => k.name);
    const embed = buildAllianceEmbed(computeState([...getAllianceEvents()]), { own: ownNames(), known });
    const hash = embedHash(embed);
    if (!opts.force && s.messageId && s.messageChannelId === s.channelId && s.hash === hash) return { status: "unchanged", newEvents };
    const status = await publish(client, embed, hash);
    return { status, newEvents };
  } catch (err) {
    return { status: "error", newEvents, error: err instanceof Error ? err.message : String(err) };
  } finally {
    busy = false;
  }
}
