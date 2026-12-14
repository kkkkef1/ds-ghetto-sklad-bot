// /meeting — собрания фракций. Список (всем), регистрация, изменение и отмена — в панели на кнопках (panel/meeting.ts).
// Быстрые команды остаются: /snew (регистрация) и /sedit (изменение даты и времени).

import { SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction } from "discord.js";
import { canManageServer } from "../access.js";
import { openPanel } from "../panel/core.js";
import { createMeeting } from "../activity/service.js";
import { getGuildSettings, listOccurrences } from "../activity/store.js";
import { formatDateTime, mskToUtcMs, parseDateInput, parseTime } from "../activity/time.js";

export const data = new SlashCommandBuilder()
  .setName("meeting")
  .setDescription("Собрания фракций: список, регистрация, изменение, отмена (панель с кнопками)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("mt", interaction);
}

function upcomingMeetings(guildId: string) {
  const now = Date.now();
  return listOccurrences()
    .filter((o) => o.kind === "meeting" && o.guildId === guildId && !o.canceled && o.startAt > now)
    .sort((a, b) => a.startAt - b.startAt);
}

export async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.respond([]);
    return;
  }
  const q = interaction.options.getFocused().toLowerCase();
  const choices = upcomingMeetings(interaction.guildId)
    .map((o) => ({ name: `${o.title} — ${formatDateTime(o.startAt)}`.slice(0, 100), value: o.id }))
    .filter((c) => c.name.toLowerCase().includes(q))
    .slice(0, 25);
  await interaction.respond(choices);
}

/** Регистрация собрания: общая для `/snew` и короткой `/snew`. */
export async function registerMeeting(interaction: ChatInputCommandInteraction): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId || !interaction.guild) {
    await interaction.reply({ content: "Команда работает только на сервере.", ephemeral: true });
    return;
  }
  if (!(await canManageServer(interaction))) {
    await interaction.reply({
      content: "Собрания могут регистрировать только админы сервера, модераторы и создатель.",
      ephemeral: true,
    });
    return;
  }
  const role = interaction.options.getRole("faction", true);
  if (role.id === guildId) {
    await interaction.reply({ content: "Нужна роль фракции, а не @everyone.", ephemeral: true });
    return;
  }
  const dateKey = parseDateInput(interaction.options.getString("date", true));
  if (!dateKey) {
    await interaction.reply({ content: "Не понял дату. Формат: ДД.ММ или ДД.ММ.ГГГГ.", ephemeral: true });
    return;
  }
  const time = parseTime(interaction.options.getString("time", true));
  if (!time) {
    await interaction.reply({ content: "Не понял время. Формат: 20:00.", ephemeral: true });
    return;
  }
  const startAt = mskToUtcMs(dateKey, time);
  if (startAt <= Date.now()) {
    await interaction.reply({ content: "Эта дата и время уже прошли.", ephemeral: true });
    return;
  }
  const settings = getGuildSettings(guildId);
  if (!settings.announceChannelId) {
    await interaction.reply({
      content: "Для этого сервера не задан канал «Активити МП» (N1). Его настраивают через /mp → «Каналы и роли».",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  try {
    const occ = await createMeeting(guildId, role.id, role.name, startAt);
    await interaction.editReply({
      content: `Собрание ${role.name} зарегистрировано на ${formatDateTime(occ.startAt)} (МСК). Анонс отправлен в <#${settings.announceChannelId}>.`,
    });
  } catch (err) {
    console.error("[activity] Не удалось зарегистрировать собрание:", err);
    await interaction.editReply({
      content: "Не удалось отправить анонс в канал «Активити МП». Проверьте права бота в этом канале; собрание не зарегистрировано.",
    });
  }
}
