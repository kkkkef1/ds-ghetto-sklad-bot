import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { CREATOR_ID } from "../captTracker/config.js";
import { resetLimit } from "../autosliv/store.js";

export const data = new SlashCommandBuilder()
  .setName("autoslivreset")
  .setDescription("Сбросить пользователю лимит /autosliv (только создатель)")
  .setDMPermission(false)
  .addStringOption((o) => o.setName("user_id").setDescription("Discord ID пользователя").setRequired(true));

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const reply = (content: string) => interaction.reply({ content, ephemeral: true, allowedMentions: { parse: [] } });
  if (interaction.user.id !== CREATOR_ID) {
    await reply("Эта команда доступна только создателю.");
    return;
  }
  const id = (interaction.options.getString("user_id", true) ?? "").trim();
  if (!/^\d{15,25}$/.test(id)) {
    await reply("Нужен Discord ID — только цифры (ПКМ по пользователю → «Копировать ID пользователя»).");
    return;
  }
  const had = resetLimit(id);
  await reply(had ? `Лимит автослива для <@${id}> (${id}) сброшен.` : `У <@${id}> (${id}) сейчас нет активного лимита — сбрасывать нечего.`);
}
