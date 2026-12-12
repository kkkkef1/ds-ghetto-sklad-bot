import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { openPanel } from "../panel/core.js";

export const data = new SlashCommandBuilder()
  .setName("autoslivadmin")
  .setDescription("Настройки автослива: включить или выключить, лимит пользователя (создатель и модераторы)")
  .setDMPermission(false);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  await openPanel("as", interaction);
}
