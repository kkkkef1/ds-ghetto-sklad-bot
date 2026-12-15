// ===================== КНОПКИ ПОД СООБЩЕНИЕМ О НИКЕ =====================
//
//   Предупредить — в канал предупреждений ФРАКЦИОННОГО сервера уходит сообщение игроку.
//   Снять роль   — снимается роль Capture, больше ничего.
//   Кикнуть      — игрок выгоняется с фракционного сервера (с подтверждением).
//   Пропустить   — пока ничего не делает; повторная проверка через 12 часов всё равно будет.
// Нажимать могут создатель и модераторы бота (проверка в panel/core.ts).

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ButtonInteraction } from "discord.js";
import { NICK_FORM } from "./nickRule.js";
import { getServer } from "./store.js";
import { getCase, persistCases, type NickCase, type NickCaseMessage, type NickActionKind } from "./nickCases.js";
import { NICK_BUTTON_PREFIX, closeCase, editCaseMessage } from "./nickMessages.js";

const busy = new Set<string>();

const discordErrorCode = (err: unknown): number | undefined => (typeof err === "object" && err !== null && "code" in err ? Number((err as { code: unknown }).code) : undefined);

function explain(err: unknown): string {
  const code = discordErrorCode(err);
  if (code === 50013 || code === 50001) return "у бота нет прав на это действие (нужны «Управление ролями» / «Выгонять участников», роль бота должна стоять выше роли игрока и роли Capture)";
  if (code === 10007) return "игрока уже нет на сервере";
  return err instanceof Error ? err.message : "неизвестная ошибка";
}

export const warnText = (userId: string): string => `<@${userId}> Вам нужно установить ник по форме ${NICK_FORM}. Никаких приписок "cpt" и подобного быть не должно.`;

type Outcome = { ok: true; text: string; record: NickActionKind; closeReason?: string } | { ok: false; text: string; closeReason?: string };

async function perform(i: ButtonInteraction, c: NickCase, kind: NickActionKind): Promise<Outcome> {
  if (kind === "skip") return { ok: true, record: "skip", text: "⏭ Пропущено. Повторная проверка через 12 часов остаётся в силе." };

  const server = getServer(c.serverGuildId);
  if (!server) return { ok: false, text: "Фракционный сервер убран из сети.", closeReason: "сервер убран из сети" };
  const guild = i.client.guilds.cache.get(c.serverGuildId) ?? (await i.client.guilds.fetch(c.serverGuildId).catch(() => null));
  if (!guild) return { ok: false, text: "Бот не видит фракционный сервер." };

  if (kind === "warn") {
    if (!server.warnChannelId) return { ok: false, text: "На фракционном сервере не задан «Канал предупреждений игрокам» (Сеть › сервер)." };
    const channel = await i.client.channels.fetch(server.warnChannelId).catch(() => null);
    if (!channel || channel.isDMBased() || channel.guildId !== c.serverGuildId || !channel.isTextBased() || !channel.isSendable()) {
      return { ok: false, text: "Канал предупреждений игрокам недоступен боту (или он не с этого сервера)." };
    }
    await channel.send({ content: warnText(c.userId), allowedMentions: { parse: [], users: [c.userId] } });
    return { ok: true, record: "warn", text: `✅ Предупреждение отправлено в <#${channel.id}>.` };
  }

  let member;
  try {
    member = await guild.members.fetch(c.userId);
  } catch (err) {
    if (discordErrorCode(err) === 10007) return { ok: false, text: "Игрока уже нет на сервере: случай закрыт.", closeReason: "игрок вышел с сервера" };
    throw err;
  }
  const reason = `Ник не по форме (проверка ников), решение принял ${i.user.tag}`;

  if (kind === "role") {
    if (!server.captureRoleId) return { ok: false, text: "На фракционном сервере не задана роль Capture." };
    if (!member.roles.cache.has(server.captureRoleId)) return { ok: true, record: "role", text: "У игрока уже нет роли Capture." };
    await member.roles.remove(server.captureRoleId, reason);
    return { ok: true, record: "role", text: "✅ Роль Capture снята. Больше ничего не менялось." };
  }

  await member.kick(reason);
  return { ok: true, record: "kick", text: "✅ Игрок кикнут с фракционного сервера.", closeReason: "игрок кикнут с фракционного сервера" };
}

const KIND: Record<string, NickActionKind> = { w: "warn", r: "role", k: "kick", kc: "kick", s: "skip" };

/** Вызывается из панели /network: args после `nick` — id случая, этап, действие. */
export async function handleNickButton(i: ButtonInteraction, caseId: string, stageRaw: string, act: string): Promise<void> {
  const reply = (content: string) => i.reply({ content, ephemeral: true, allowedMentions: { parse: [] } });
  const c = getCase(caseId);
  const msg: NickCaseMessage | undefined = c?.messages.find((m) => String(m.stage) === stageRaw);
  if (!c || !msg) return void (await reply("Это предупреждение уже неактуально (случай удалён)."));
  if (c.closed) return void (await reply(`Случай закрыт: ${c.closed}.`));
  if (msg.superseded) return void (await reply("Есть более новое предупреждение по этому игроку: действуйте через него."));

  if (act === "kx") return void (await i.update({ content: "Отменено.", components: [] }));
  const kind = KIND[act];
  if (!kind) return void (await reply("Неизвестное действие."));
  if (msg.actions.some((a) => a.kind === kind)) return void (await reply("Это действие уже выполнено."));

  // Кик необратим, поэтому сначала подтверждение (кнопки в личном сообщении нажавшего).
  if (act === "k") {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`${NICK_BUTTON_PREFIX}${c.id}:${msg.stage}:kc`).setLabel("Да, кикнуть").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`${NICK_BUTTON_PREFIX}${c.id}:${msg.stage}:kx`).setLabel("Отмена").setStyle(ButtonStyle.Secondary)
    );
    return void (await i.reply({ content: `Кикнуть <@${c.userId}> (${c.username}) с фракционного сервера?`, components: [row], ephemeral: true, allowedMentions: { parse: [] } }));
  }

  if (busy.has(c.id)) return void (await reply("Предыдущее действие по этому игроку ещё выполняется."));
  busy.add(c.id);
  try {
    if (act === "kc") await i.update({ content: "⏳ Выполняю…", components: [] });
    else await i.deferReply({ ephemeral: true });
    const say = (content: string) => i.editReply({ content, components: [], allowedMentions: { parse: [] } });

    let outcome: Outcome;
    try {
      outcome = await perform(i, c, kind);
    } catch (err) {
      console.error(`[network] Действие «${kind}» по случаю ${c.id} не удалось:`, err);
      return void (await say(`❌ Не получилось: ${explain(err)}.`));
    }
    if (!outcome.ok) {
      if (outcome.closeReason) await closeCase(i.client, c, outcome.closeReason);
      return void (await say(`❌ ${outcome.text}`));
    }
    msg.actions.push({ kind: outcome.record, by: i.user.id, at: Date.now() });
    persistCases();
    if (outcome.closeReason) await closeCase(i.client, c, outcome.closeReason);
    else await editCaseMessage(i.client, c, msg);
    await say(outcome.text);
  } finally {
    busy.delete(c.id);
  }
}
