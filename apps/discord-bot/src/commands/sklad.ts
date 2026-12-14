// /sklad — настройки автопроверки склада. Все настройки и ручные проверки — в панели на кнопках (panel/sklad.ts).
// Доступ: создатель и модераторы, любой сервер, где есть бот.

import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { openPanel } from "../panel/core.js";

export const data = new SlashCommandBuilder()
  .setName("sklad")
  .setDescription("Настройки автопроверки склада: панель с кнопками (создатель и модераторы)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("sk", interaction);
}
