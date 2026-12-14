// /remind — личные напоминания в ЛС за 15 минут до начала МП и собраний (получает тот, кто нажал «Буду»).
// Включение и выключение — в панели на кнопках (panel/remind.ts). Доступна всем, работает и в личных сообщениях с ботом.

import { SlashCommandBuilder, type ButtonInteraction, type ChatInputCommandInteraction } from "discord.js";
import { setReminderOff } from "../activity/store.js";
import { openPanel } from "../panel/core.js";

export const data = new SlashCommandBuilder()
  .setName("remind")
  .setDescription("Личные напоминания в ЛС за 15 минут до МП и собрания, где вы нажали «Буду»")
  .setDMPermission(true);

const OFF_TEXT = "🔕 Напоминания отключены. Вернуть их можно командой `/remind`.";

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("rm", interaction);
}

/** Кнопка «Не напоминать больше» под личным напоминанием. */
export async function handleRemindButton(interaction: ButtonInteraction): Promise<void> {
  setReminderOff(interaction.user.id, true);
  await interaction.update({ content: `${interaction.message.content}\n\n${OFF_TEXT}`.slice(0, 2000), components: [] });
}
