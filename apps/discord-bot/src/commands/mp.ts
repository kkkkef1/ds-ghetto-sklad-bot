// /mp — МП и активити по серверам. Все настройки — в панели на кнопках (panel/mp.ts).
// Доступ: создатель и модераторы.

import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { openPanel } from "../panel/core.js";

export const data = new SlashCommandBuilder()
  .setName("mp")
  .setDescription("МП: каналы, роли и расписание, панель с кнопками (создатель и модераторы)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("mp", interaction);
}
