// ===================== ПРОВЕРКА НИКОВ КАПТЕРОВ =====================
//
// Принудительная проверка запускается кнопкой в панели /network («Проверить ники» у фракционного сервера или у
// управляющего — сразу по всем его серверам). Бот берёт всех участников с ролью Capture, проверяет серверный ник
// по правилу из nickRule.ts и в канал «Проверка ников каптеров» управляющего сервера отправляет:
//   • шапку отчёта (с пингом ролей для пинга этого фракционного сервера) и
//   • по сообщению на каждого нарушителя с кнопками «Предупредить / Снять роль / Кикнуть / Пропустить»
//     (действия — в nickActions.ts).
// Через 12 часов после предупреждения №1 бот проверяет ник ещё раз и, если он всё ещё не по форме (какие бы действия
// ни были сделаны, кроме снятия роли и кика), присылает предупреждение №2 (см. processRechecks).
// Выключатели функции «Ники» принудительную проверку не блокируют: они нужны для автоматических проверок.

import { Events, type Client, type Guild } from "discord.js";
import { checkNick } from "./nickRule.js";
import { getServer, listServers, pingText, routeChannel, serverRoleIds, type FactionServer } from "./store.js";
import { addCase, newCase, openCasesOf, listCases, persistCases, pruneCases, openCaseFor, type NickCase, type NickCaseMessage } from "./nickCases.js";
import { closeCase, editCaseMessage, sendCaseMessage, serverName } from "./nickMessages.js";

export interface NickIssue {
  userId: string;
  username: string;
  avatarUrl?: string;
  nickname: string | null;
  text: string;
  /** Только приписка (cpt и т. п.). */
  soft: boolean;
}

export interface NickScan {
  server: FactionServer;
  guildName: string;
  roleName: string;
  checked: number;
  ok: number;
  /** Ники по форме (для закрытия старых случаев). */
  okIds: Set<string>;
  /** Все, у кого сейчас есть роль Capture. */
  capturerIds: Set<string>;
  /** Нарушения: сначала не по форме, потом приписки. */
  issues: NickIssue[];
}

export type ScanResult = { ok: true; scan: NickScan } | { ok: false; text: string };

/** Не чаще раза в минуту на сервер: загрузка списка участников упирается в лимиты Discord. */
const COOLDOWN_MS = 60_000;
/** Сколько новых сообщений по игрокам бот отправляет за одну проверку одного сервера (остальные — при следующем запуске). */
export const MAX_CASES_PER_RUN = 50;
const SEND_DELAY_MS = 400;
const running = new Set<string>();
const lastRun = new Map<string, number>();

export const SOFT_TEXT = "лишняя приписка (cpt и т. п.), её нужно убрать";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const discordErrorCode = (err: unknown): number | undefined => (typeof err === "object" && err !== null && "code" in err ? Number((err as { code: unknown }).code) : undefined);

/** Проверяет ники всех, у кого на фракционном сервере есть роль Capture. */
export async function scanNicks(client: Client, serverGuildId: string): Promise<ScanResult> {
  const server = getServer(serverGuildId);
  if (!server) return { ok: false, text: "Такого фракционного сервера нет в сети." };
  const name = serverName(client, serverGuildId);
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

    const scan: NickScan = { server, guildName: guild.name, roleName: role.name, checked: 0, ok: 0, okIds: new Set(), capturerIds: new Set(), issues: [] };
    const bad: NickIssue[] = [];
    const soft: NickIssue[] = [];
    for (const member of guild.members.cache.values()) {
      if (member.user.bot || !member.roles.cache.has(role.id)) continue;
      scan.checked++;
      scan.capturerIds.add(member.id);
      const verdict = checkNick(member.nickname);
      const base = { userId: member.id, username: member.user.username, avatarUrl: member.user.displayAvatarURL({ size: 64 }), nickname: member.nickname };
      if (!verdict.ok) bad.push({ ...base, text: verdict.text, soft: false });
      else if (verdict.soft) soft.push({ ...base, text: SOFT_TEXT, soft: true });
      else {
        scan.ok++;
        scan.okIds.add(member.id);
      }
    }
    const byName = (a: NickIssue, b: NickIssue) => a.username.localeCompare(b.username, "ru");
    scan.issues = [...bad.sort(byName), ...soft.sort(byName)];
    return { ok: true, scan };
  } finally {
    running.delete(serverGuildId);
  }
}

// ---- отправка отчёта ----

type ReportChannel = { send: (options: any) => Promise<{ id: string }> };

async function reviewChannel(client: Client, hubGuildId: string): Promise<{ id: string; channel: ReportChannel } | { text: string }> {
  const channelId = routeChannel(hubGuildId, "nickReview");
  if (!channelId) return { text: "на управляющем сервере не выбран канал «Проверка ников каптеров»" };
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased() || !channel.isSendable()) return { text: "канал «Проверка ников каптеров» недоступен боту" };
  return { id: channelId, channel: channel as unknown as ReportChannel };
}

/** Шапка отчёта с пингом ролей для пинга фракционного сервера (если пинг включён и роли заданы). */
async function sendHeader(channel: ReportChannel, server: FactionServer, lines: string[], withPing: boolean): Promise<void> {
  const ping = withPing ? pingText(server) : "";
  await channel.send({
    content: [ping, ...lines].filter(Boolean).join("\n").slice(0, 1990),
    allowedMentions: { parse: [], roles: ping ? serverRoleIds(server) : [] },
  });
}

export type PublishResult = { ok: true; channelId: string; created: number; alreadyOpen: number; overflow: number } | { ok: false; text: string };

/** Закрывает случаи, по которым картина изменилась, и отправляет шапку и сообщения по новым нарушителям. */
export async function publishNickReport(client: Client, scan: NickScan, startedBy: string): Promise<PublishResult> {
  const target = await reviewChannel(client, scan.server.hubGuildId);
  if ("text" in target) return { ok: false, text: target.text };
  const gid = scan.server.guildId;

  // Старые открытые случаи: ник уже исправлен или человек больше не каптер — закрываем.
  for (const c of openCasesOf(gid)) {
    if (!scan.capturerIds.has(c.userId)) await closeCase(client, c, "игрок больше не каптер (роли Capture нет или он вышел с сервера)");
    else if (scan.okIds.has(c.userId)) await closeCase(client, c, "ник исправлен");
  }

  const fresh = scan.issues.filter((i) => !openCaseFor(gid, i.userId));
  const alreadyOpen = scan.issues.length - fresh.length;
  const batch = fresh.slice(0, MAX_CASES_PER_RUN);
  const overflow = fresh.length - batch.length;

  const header = [
    `🔎 **Проверка ников каптеров** (принудительная, запустил <@${startedBy}>)`,
    `Сервер: **${serverName(client, gid)}** · роль Capture: **${scan.roleName}**`,
    `Проверено: **${scan.checked}** · по форме: **${scan.ok}** · нарушений: **${scan.issues.length}**`,
  ];
  if (!scan.issues.length) header.push("", "✅ Все ники по форме.");
  else {
    header.push("", `Новых предупреждений: **${batch.length}**${alreadyOpen ? ` · уже на проверке: **${alreadyOpen}**` : ""}`);
    if (overflow) header.push(`⚠️ Не поместилось в один запуск: **${overflow}**. Запустите проверку ещё раз, когда разберёте эти.`);
  }
  await sendHeader(target.channel, scan.server, header, batch.length > 0);

  let created = 0;
  for (const issue of batch) {
    const c = newCase({ serverGuildId: gid, hubGuildId: scan.server.hubGuildId, userId: issue.userId, username: issue.username, avatarUrl: issue.avatarUrl });
    const msg: NickCaseMessage = { stage: 1, channelId: target.id, messageId: "", nickname: issue.nickname, text: issue.text, soft: issue.soft, sentAt: Date.now(), actions: [] };
    c.messages.push(msg);
    try {
      await sendCaseMessage(client, c, msg);
    } catch (err) {
      console.error("[network] Не удалось отправить сообщение по нарушителю ника:", err);
      return { ok: false, text: `отправлено ${created} из ${batch.length} сообщений по игрокам, дальше не удалось (проверьте права бота в канале)` };
    }
    addCase(c);
    created++;
    await sleep(SEND_DELAY_MS);
  }
  return { ok: true, channelId: target.id, created, alreadyOpen, overflow };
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
    const stats = `проверено ${scan.checked}, нарушений ${scan.issues.length}`;
    const pub = await publishNickReport(client, scan, startedBy).catch((err) => {
      console.error("[network] Ошибка отправки отчёта о никах:", err);
      return { ok: false as const, text: "не удалось отправить отчёт в канал (проверьте права бота)" };
    });
    if (!pub.ok) out.push(`⚠️ «${scan.guildName}»: ${stats}. Отчёт не отправлен: ${pub.text}.`);
    else out.push(`✅ «${scan.guildName}»: ${stats}, новых предупреждений ${pub.created}${pub.alreadyOpen ? `, уже на проверке ${pub.alreadyOpen}` : ""}${pub.overflow ? `, не поместилось ${pub.overflow}` : ""}. Канал: <#${pub.channelId}>.`);
  }
  return out;
}

/** Фракционные серверы управляющего сервера, на которых проверку можно запустить (задана роль Capture). */
export const hubNickServers = (hubGuildId: string): string[] =>
  listServers(hubGuildId)
    .filter((s) => s.captureRoleId)
    .map((s) => s.guildId);

// ---- повторная проверка через 12 часов ----

const RECHECK_TICK_MS = 60_000;
let rechecking = false;

async function memberOrNull(guild: Guild, userId: string) {
  try {
    return await guild.members.fetch(userId);
  } catch (err) {
    if (discordErrorCode(err) === 10007) return null; // Unknown Member: игрока на сервере нет
    throw err;
  }
}

/** Случаи, у которых подошло время повторной проверки: если ник всё ещё не по форме — предупреждение №2. */
export async function processRechecks(client: Client, now = Date.now()): Promise<void> {
  if (rechecking) return;
  rechecking = true;
  try {
    const due = listCases().filter((c) => !c.closed && c.recheckAt !== null && c.recheckAt <= now);
    const byServer = new Map<string, NickCase[]>();
    for (const c of due) byServer.set(c.serverGuildId, [...(byServer.get(c.serverGuildId) ?? []), c]);

    for (const [gid, cases] of byServer) {
      const server = getServer(gid);
      if (!server) {
        for (const c of cases) await closeCase(client, c, "сервер убран из сети");
        continue;
      }
      const guild = client.guilds.cache.get(gid) ?? (await client.guilds.fetch(gid).catch(() => null));
      if (!guild) continue; // бот временно не видит сервер: попробуем в следующий тик
      const role = server.captureRoleId ? guild.roles.cache.get(server.captureRoleId) : undefined;

      const again: { c: NickCase; nickname: string | null; username: string; text: string; soft: boolean }[] = [];
      for (const c of cases) {
        try {
          const member = await memberOrNull(guild, c.userId);
          if (!member) await closeCase(client, c, "игрок вышел с сервера");
          else if (!role || !member.roles.cache.has(role.id)) await closeCase(client, c, "роль Capture снята");
          else {
            const verdict = checkNick(member.nickname);
            if (verdict.ok && !verdict.soft) await closeCase(client, c, "ник исправлен к повторной проверке");
            else again.push({ c, nickname: member.nickname, username: member.user.username, text: verdict.ok ? SOFT_TEXT : verdict.text, soft: verdict.ok });
          }
        } catch (err) {
          console.error(`[network] Повторная проверка случая ${c.id} не удалась (повторю позже):`, err);
        }
      }
      if (!again.length) continue;

      const target = await reviewChannel(client, server.hubGuildId);
      if ("text" in target) {
        console.warn(`[network] Повторная проверка ников (${gid}): ${target.text}. Повторю позже.`);
        continue;
      }
      try {
        await sendHeader(target.channel, server, [`🔁 **Повторная проверка ников каптеров** (прошло 12 часов после предупреждения)`, `Сервер: **${serverName(client, gid)}** · всё ещё не по форме: **${again.length}**`], true);
        for (const item of again) {
          const first = item.c.messages.find((m) => m.stage === 1);
          const msg: NickCaseMessage = { stage: 2, channelId: target.id, messageId: "", nickname: item.nickname, text: item.text, soft: item.soft, sentAt: Date.now(), actions: [] };
          item.c.messages.push(msg);
          item.c.recheckAt = null;
          try {
            await sendCaseMessage(client, item.c, msg);
          } catch (err) {
            item.c.messages.pop();
            item.c.recheckAt = now; // не вышло отправить: повторим в следующий тик
            throw err;
          }
          if (first) {
            first.superseded = true;
            await editCaseMessage(client, item.c, first);
          }
          persistCases();
          await sleep(SEND_DELAY_MS);
        }
      } catch (err) {
        console.error(`[network] Не удалось отправить повторные предупреждения (${gid}):`, err);
      }
    }
    pruneCases(now);
  } finally {
    rechecking = false;
  }
}

/** Планировщик повторных проверок. Вызывать один раз до login. */
export function initNickRecheck(client: Client): void {
  client.once(Events.ClientReady, () => {
    void processRechecks(client).catch((err) => console.error("[network] Ошибка повторной проверки ников:", err));
    setInterval(() => void processRechecks(client).catch((err) => console.error("[network] Ошибка повторной проверки ников:", err)), RECHECK_TICK_MS).unref();
  });
}
