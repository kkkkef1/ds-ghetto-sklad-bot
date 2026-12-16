// ===================== КНОПКИ ПОД КАРТОЧКОЙ О НИКЕ =====================
//
//   Предупредить          — в канал предупреждений ФРАКЦИОННОГО сервера уходит сообщение игроку.
//   Сменить принудительно — бот ищет игрока в общем логе (по ID из ника или по имени), берёт самую свежую запись и
//                           отвечает под карточкой: «Найден ник …, ID …. Меняем на … [ID]? Да / Нет». «Да» меняет
//                           ник на фракционном сервере и закрывает случай, «Нет» просто убирает вопрос.
//   Пропустить            — пока ничего не делает; повторная проверка через 12 часов всё равно будет.
//   Снять роль            — снимается роль Capture, больше ничего.
//   Кикнуть               — игрок выгоняется с фракционного сервера (с подтверждением).
// Нажимать могут создатель и модераторы бота (проверка в panel/core.ts).

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits, type ButtonInteraction, type Guild, type GuildMember } from "discord.js";
import { findLatestIdentity, type LogIdentity } from "../logcheck/identity.js";
import { NICK_FORM, nickHints } from "./nickRule.js";
import { getServer } from "./store.js";
import { getCase, persistCases, type NickCase, type NickCaseMessage, type NickActionKind } from "./nickCases.js";
import { NICK_BUTTON_PREFIX, closeCase, editCaseMessage } from "./nickMessages.js";

const busy = new Set<string>();

const discordErrorCode = (err: unknown): number | undefined => (typeof err === "object" && err !== null && "code" in err ? Number((err as { code: unknown }).code) : undefined);

function explain(err: unknown): string {
  const code = discordErrorCode(err);
  if (code === 50013 || code === 50001) return "у бота нет прав на это действие (нужны «Управление ролями» / «Управление никнеймами» / «Выгонять участников», роль бота должна стоять выше роли игрока и роли Capture)";
  if (code === 10007) return "игрока уже нет на сервере";
  return err instanceof Error ? err.message : "неизвестная ошибка";
}

export const warnText = (userId: string): string => `<@${userId}> Вам нужно установить ник по форме ${NICK_FORM}. Никаких приписок "cpt" и подобного быть не должно.`;

type Outcome = { ok: true; text: string; record: NickActionKind; closeReason?: string } | { ok: false; text: string; closeReason?: string };

async function memberOrNull(guild: Guild, userId: string): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch(userId);
  } catch (err) {
    if (discordErrorCode(err) === 10007) return null;
    throw err;
  }
}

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

  const member = await memberOrNull(guild, c.userId);
  if (!member) return { ok: false, text: "Игрока уже нет на сервере: случай закрыт.", closeReason: "игрок вышел с сервера" };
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

// ---- «Сменить принудительно» ----

type Found = { ok: true; identity: LogIdentity } | { ok: false; text: string };

/** Ищет игрока в общем логе: по номеру из ника, а если номера нет или по нему пусто, то по имени и фамилии. */
async function findInLogs(nickname: string): Promise<Found> {
  const hints = nickHints(nickname);
  if (!hints.number && hints.words.length < 2) {
    return { ok: false, text: "В нике нет ни номера, ни имени с фамилией: по нему в логах искать нечего." };
  }
  if (hints.number) {
    const byId = await findLatestIdentity({ id: hints.number });
    if (byId) return { ok: true, identity: byId };
  }
  if (hints.words.length >= 2) {
    const byName = await findLatestIdentity({ name: `${hints.words[0]}_${hints.words[1]}` });
    if (byName) return { ok: true, identity: byName };
  }
  return { ok: false, text: "Не найден: в общих логах за сохранённый период такого игрока нет (логи копятся только с момента включения режима live)." };
}

/** Почему бот не сможет сменить ник этому игроку; null — сможет. */
async function renameBlocker(guild: Guild, member: GuildMember): Promise<string | null> {
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageNicknames)) return "У бота нет права «Управление никнеймами» на фракционном сервере.";
  if (!member.manageable) return "Бот не может сменить ник этому игроку: он владелец сервера или его высшая роль не ниже роли бота.";
  return null;
}

const newNickOf = (name: string, id: string): string => `${name} [${id}]`;
const DISCORD_NICK_MAX = 32;

async function askRename(i: ButtonInteraction, c: NickCase, msg: NickCaseMessage): Promise<void> {
  await i.deferReply({ ephemeral: true });
  const say = (content: string) => i.editReply({ content, allowedMentions: { parse: [] } });

  if (msg.pending) {
    const still = await i.client.channels
      .fetch(msg.pending.channelId)
      .then((ch) => (ch && ch.isTextBased() ? ch.messages.fetch(msg.pending!.messageId) : null))
      .catch(() => null);
    if (still) return void (await say("Вопрос уже задан под карточкой. Ответьте на него «Да» или «Нет»."));
    msg.pending = undefined; // сообщение с вопросом удалили вручную
  }

  const guild = i.client.guilds.cache.get(c.serverGuildId) ?? (await i.client.guilds.fetch(c.serverGuildId).catch(() => null));
  if (!guild) return void (await say("Бот не видит фракционный сервер."));
  const member = await memberOrNull(guild, c.userId);
  if (!member) {
    await closeCase(i.client, c, "игрок вышел с сервера");
    return void (await say("Игрока уже нет на сервере: случай закрыт."));
  }
  if (!member.nickname?.trim()) return void (await say("У игрока нет серверного ника: искать в логах не по чему."));

  const found = await findInLogs(member.nickname);
  if (!found.ok) return void (await say(`❌ ${found.text}`));
  const { identity } = found;
  const newNick = newNickOf(identity.name, identity.id);
  if (newNick.length > DISCORD_NICK_MAX) return void (await say(`❌ Новый ник «${newNick}» длиннее ${DISCORD_NICK_MAX} символов, Discord его не примет.`));
  const blocker = await renameBlocker(guild, member);
  if (blocker) return void (await say(`❌ ${blocker}`));

  const channel = await i.client.channels.fetch(msg.channelId).catch(() => null);
  if (!channel || channel.isDMBased() || !channel.isTextBased() || !channel.isSendable()) return void (await say("❌ Канал проверки ников недоступен боту."));
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${NICK_BUTTON_PREFIX}${c.id}:${msg.stage}:fy`).setLabel("Да, меняем").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${NICK_BUTTON_PREFIX}${c.id}:${msg.stage}:fn`).setLabel("Нет").setStyle(ButtonStyle.Secondary)
  );
  const asked = await channel.send({
    content: `Найден ник **${identity.name}**, ID **${identity.id}** (последняя запись в логах: ${identity.dateKey}${identity.by === "id" ? ", найден по ID" : ", найден по имени"}).\nМеняем на **${newNick}**?`,
    components: [row],
    reply: { messageReference: msg.messageId, failIfNotExists: false },
    allowedMentions: { parse: [], repliedUser: false },
  });
  msg.pending = { name: identity.name, id: identity.id, channelId: asked.channelId, messageId: asked.id };
  persistCases();
  await say("Нашёл. Вопрос «Да / Нет» отправлен ответом под карточкой.");
}

async function confirmRename(i: ButtonInteraction, c: NickCase, msg: NickCaseMessage): Promise<void> {
  await i.deferUpdate();
  const tell = (content: string) => i.followUp({ content, ephemeral: true, allowedMentions: { parse: [] } });
  const pending = msg.pending;
  if (!pending || pending.messageId !== i.message.id) {
    await i.message.delete().catch(() => {});
    return void (await tell("Этот вопрос уже неактуален."));
  }
  const guild = i.client.guilds.cache.get(c.serverGuildId) ?? (await i.client.guilds.fetch(c.serverGuildId).catch(() => null));
  if (!guild) return void (await tell("Бот не видит фракционный сервер."));
  const member = await memberOrNull(guild, c.userId);
  if (!member) {
    msg.pending = undefined;
    await i.message.delete().catch(() => {});
    await closeCase(i.client, c, "игрок вышел с сервера");
    return void (await tell("Игрока уже нет на сервере: случай закрыт."));
  }
  const blocker = await renameBlocker(guild, member);
  if (blocker) return void (await tell(`❌ ${blocker}`)); // вопрос остаётся: можно исправить права и нажать «Да» ещё раз

  const newNick = newNickOf(pending.name, pending.id);
  try {
    await member.setNickname(newNick, `Принудительная смена ника по логам, решение принял ${i.user.tag}`);
  } catch (err) {
    console.error(`[network] Не удалось сменить ник по случаю ${c.id}:`, err);
    return void (await tell(`❌ Не получилось: ${explain(err)}.`));
  }
  msg.actions.push({ kind: "rename", by: i.user.id, at: Date.now() });
  msg.pending = undefined;
  persistCases();
  await i.message.delete().catch(() => {});
  await closeCase(i.client, c, "ник изменён принудительно");
  await tell(`✅ Ник изменён на «${newNick}».`);
}

const KIND: Record<string, NickActionKind> = { w: "warn", r: "role", k: "kick", kc: "kick", s: "skip", f: "rename" };

/** Вызывается из панели /network: args после `nick` — id случая, этап, действие. */
export async function handleNickButton(i: ButtonInteraction, caseId: string, stageRaw: string, act: string): Promise<void> {
  const reply = (content: string) => i.reply({ content, ephemeral: true, allowedMentions: { parse: [] } });
  const c = getCase(caseId);
  const msg: NickCaseMessage | undefined = c?.messages.find((m) => String(m.stage) === stageRaw);
  if (!c || !msg) {
    if (act === "fy" || act === "fn") await i.message.delete().catch(() => {});
    return void (await reply("Это предупреждение уже неактуально (случай удалён)."));
  }

  // «Нет» и «Да, меняем» нажимают на вопросе под карточкой.
  if (act === "fn") {
    await i.deferUpdate();
    msg.pending = undefined;
    persistCases();
    return void (await i.message.delete().catch(() => {}));
  }
  if (act === "fy" && (c.closed || msg.superseded)) {
    msg.pending = undefined;
    persistCases();
    await i.message.delete().catch(() => {});
    return void (await reply(c.closed ? `Случай закрыт: ${c.closed}.` : "Есть более новое предупреждение по этому игроку."));
  }

  if (c.closed) return void (await reply(`Случай закрыт: ${c.closed}.`));
  if (msg.superseded) return void (await reply("Есть более новое предупреждение по этому игроку: действуйте через него."));

  if (act === "kx") return void (await i.update({ content: "Отменено.", components: [] }));
  const kind = KIND[act] ?? (act === "fy" ? "rename" : undefined);
  if (!kind) return void (await reply("Неизвестное действие."));
  if (act !== "fy" && msg.actions.some((a) => a.kind === kind)) return void (await reply("Это действие уже выполнено."));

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
    if (act === "f") return void (await askRename(i, c, msg));
    if (act === "fy") return void (await confirmRename(i, c, msg));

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
