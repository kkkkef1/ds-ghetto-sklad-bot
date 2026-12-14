// /network — сеть серверов: управляющие и фракционные серверы, каналы, переключатели функций.
// Всё в панели на кнопках (panel/network.ts). Доступ: создатель и модераторы.

import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { openPanel } from "../panel/core.js";

export const data = new SlashCommandBuilder()
  .setName("network")
  .setDescription("Сеть серверов: управляющие и фракционные серверы, каналы, функции (создатель и модераторы)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("nw", interaction);
}
