// ===================== ПРОВЕРКА НИКОВ КАПТЕРОВ: ПРИНУДИТЕЛЬНЫЙ ЗАПУСК =====================
//
// Берёт всех участников фракционного сервера с ролью Capture, проверяет серверный ник по правилу из
// nickRule.ts и отправляет отчёт в канал «Проверка ников каптеров» управляющего сервера. Запускается кнопкой
// в панели /network («Проверить ники» у фракционного сервера или у управляющего — сразу по всем его серверам).
// Игрокам при этом ничего не пишется, никого не выгоняют: это только проверка и отчёт для админов.

import { escapeMarkdown, type Client } from "discord.js";
import { checkNick } from "./nickRule.js";
import { featureOn, getServer, listServers, routeChannel, type FactionServer } from "./store.js";

export interface NickIssue {
  userId: string;
  username: string;
  nickname: string | null;
  text: string;
}

export interface NickScan {
  server: FactionServer;
  guildName: string;
  roleName: string;
  checked: number;
  ok: number;
  /** Ник не по форме. */
  bad: NickIssue[];
  /** Ник по форме верен, но есть лишняя приписка (cpt и подобное): некритично. */
  soft: NickIssue[];
}

export type ScanResult = { ok: true; scan: NickScan } | { ok: false; text: string };

/** Не чаще раза в минуту на сервер: загрузка списка участников упирается в лимиты Discord. */
const COOLDOWN_MS = 60_000;
const running = new Set<string>();
const lastRun = new Map<string, number>();

const SOFT_TEXT = "ник по форме верен, но есть лишняя приписка (cpt и т. п.): её нужно убрать";

/** Проверяет ники всех, у кого на фракционном сервере есть роль Capture. */
export async function scanNicks(client: Client, serverGuildId: string): Promise<ScanResult> {
  const server = getServer(serverGuildId);
  if (!server) return { ok: false, text: "Такого фракционного сервера нет в сети." };
  const name = client.guilds.cache.get(serverGuildId)?.name ?? serverGuildId;
  if (!featureOn("nickCheck", serverGuildId)) {
    return { ok: false, text: `«${name}»: проверка ников выключена (глобально или на этом сервере). Включите её кнопкой «Ники».` };
  }
  if (!server.captureRoleId) return { ok: false, text: `«${name}»: не задана роль Capture.` };
  if (running.has(serverGuildId)) return { ok: false, text: `«${name}»: проверка уже идёт.` };
  const wait = (lastRun.get(serverGuildId) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return { ok: false, text: `«${name}»: ники только что проверялись. Повторить можно через ${Math.ceil(wait / 1000)} сек.` };

  running.add(serverGuildId);
  lastRun.set(serverGuildId, Date.now());
  try {
    const guild = client.guilds.cache.get(serverGuildId) ?? (await client.guilds.fetch(serverGuildId).catch(() => null));
    if (!guild) return { ok: false, text: `Бот не на сервере ${serverGuildId}.` };
    try {
      await guild.members.fetch();
    } catch (err) {
      console.error(`[network] Не удалось загрузить участников сервера ${serverGuildId}:`, err);
      return { ok: false, text: `«${guild.name}»: не удалось загрузить список участников (нужен интент Server Members, либо сервер слишком большой и Discord не ответил вовремя).` };
    }
    const role = guild.roles.cache.get(server.captureRoleId);
    if (!role) return { ok: false, text: `«${guild.name}»: роль Capture не найдена на сервере. Задайте её заново.` };

    const scan: NickScan = { server, guildName: guild.name, roleName: role.name, checked: 0, ok: 0, bad: [], soft: [] };
    for (const member of guild.members.cache.values()) {
      if (member.user.bot || !member.roles.cache.has(role.id)) continue;
      scan.checked++;
      const verdict = checkNick(member.nickname);
      const base = { userId: member.id, username: member.user.username, nickname: member.nickname };
      if (!verdict.ok) scan.bad.push({ ...base, text: verdict.text });
      else if (verdict.soft) scan.soft.push({ ...base, text: SOFT_TEXT });
      else scan.ok++;
    }
    const byName = (a: NickIssue, b: NickIssue) => a.username.localeCompare(b.username, "ru");
    scan.bad.sort(byName);
    scan.soft.sort(byName);
    return { ok: true, scan };
  } finally {
    running.delete(serverGuildId);
  }
}

// ---- отчёт ----

const MESSAGE_LIMIT = 1900;
const MAX_MESSAGES = 8;

function issueLine(issue: NickIssue, soft: boolean): string {
  const nick = issue.nickname ? `«${escapeMarkdown(issue.nickname)}»` : "ника нет";
  return `${soft ? "⚠️" : "❌"} <@${issue.userId}> (${escapeMarkdown(issue.username)}), ${nick}: ${issue.text}`;
}

/** Текст отчёта, разбитый на сообщения. */
export function buildNickReport(scan: NickScan, startedBy: string): string[] {
  const header = [
    `🔎 **Проверка ников каптеров** (принудительная, запустил <@${startedBy}>)`,
    `Сервер: **${escapeMarkdown(scan.guildName)}** · роль Capture: **${escapeMarkdown(scan.roleName)}**`,
    `Проверено: **${scan.checked}** · по форме: **${scan.ok}** · не по форме: **${scan.bad.length}** · некритично (приписка): **${scan.soft.length}**`,
  ].join("\n");
  const lines = [...scan.bad.map((i) => issueLine(i, false)), ...scan.soft.map((i) => issueLine(i, true))];
  if (!lines.length) return [`${header}\n\n✅ Все ники по форме.`];

  const messages: string[] = [];
  let current = header + "\n";
  let used = 0;
  for (const line of lines) {
    if (current.length + line.length + 1 > MESSAGE_LIMIT && current.trim()) {
      messages.push(current.trimEnd());
      current = "";
      if (messages.length >= MAX_MESSAGES) break;
    }
    current += `\n${line}`;
    used++;
  }
  if (messages.length < MAX_MESSAGES && current.trim()) messages.push(current.trimEnd());
  if (used < lines.length) messages[messages.length - 1] += `\n… и ещё ${lines.length - used} (не поместилось в отчёт).`;
  return messages;
}

export type PublishResult = { ok: true; channelId: string } | { ok: false; text: string };

/** Отправляет отчёт в канал «Проверка ников каптеров» управляющего сервера. */
export async function publishNickReport(client: Client, scan: NickScan, startedBy: string): Promise<PublishResult> {
  const channelId = routeChannel(scan.server.hubGuildId, "nickReview");
  if (!channelId) return { ok: false, text: "на управляющем сервере не выбран канал «Проверка ников каптеров»" };
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased() || !channel.isSendable()) {
    return { ok: false, text: "канал «Проверка ников каптеров» недоступен боту" };
  }
  try {
    for (const content of buildNickReport(scan, startedBy)) {
      await channel.send({ content, allowedMentions: { parse: [] } });
    }
  } catch (err) {
    console.error("[network] Не удалось отправить отчёт о никах:", err);
    return { ok: false, text: "не удалось отправить отчёт в канал (проверьте права бота)" };
  }
  return { ok: true, channelId };
}

// ---- для панели ----

/** Проверяет ники на одном или нескольких фракционных серверах и отправляет отчёты. Возвращает строки для панели. */
export async function runForcedNickCheck(client: Client, serverGuildIds: string[], startedBy: string): Promise<string[]> {
  const out: string[] = [];
  for (const gid of serverGuildIds) {
    const res = await scanNicks(client, gid);
    if (!res.ok) {
      out.push(`❌ ${res.text}`);
      continue;
    }
    const { scan } = res;
    const stats = `проверено ${scan.checked}, не по форме ${scan.bad.length}, некритично ${scan.soft.length}`;
    const pub = await publishNickReport(client, scan, startedBy);
    out.push(pub.ok ? `✅ «${scan.guildName}»: ${stats}. Отчёт: <#${pub.channelId}>.` : `⚠️ «${scan.guildName}»: ${stats}. Отчёт не отправлен: ${pub.text}.`);
  }
  return out;
}

/** Фракционные серверы управляющего сервера, на которых проверку можно запустить (функция включена, роль Capture задана). */
export const hubNickServers = (hubGuildId: string): string[] =>
  listServers(hubGuildId)
    .filter((s) => featureOn("nickCheck", s.guildId) && s.captureRoleId)
    .map((s) => s.guildId);
