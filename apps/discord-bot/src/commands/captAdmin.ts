// /capt — капты. Сводка (всем) и все настройки — в панели на кнопках (panel/capt.ts).
// Настройки: создатель и модераторы; список модераторов меняет только создатель.

import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { openPanel } from "../panel/core.js";

export const data = new SlashCommandBuilder()
  .setName("capt")
  .setDescription("Капты: сводка за сегодня и настройки (панель с кнопками)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("cp", interaction);
}
