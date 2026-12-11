import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { activeJobCount, isEnabled, setEnabled } from "../autosliv/store.js";
import { siteLockInfo } from "../warehouse/siteLock.js";

export const data = new SlashCommandBuilder()
  .setName("autoslivswitch")
  .setDescription("Включить или выключить /autosliv (создатель и модераторы)")
  .setDMPermission(false)
  .addStringOption((o) =>
    o
      .setName("mode")
      .setDescription("Что сделать")
      .setRequired(true)
      .addChoices({ name: "Включить", value: "on" }, { name: "Выключить", value: "off" }, { name: "Показать состояние", value: "status" })
  );

function statusText(): string {
  const active = activeJobCount();
  const lock = siteLockInfo();
  return (
    `Автослив: **${isEnabled() ? "включён" : "выключен"}**.` +
    (active ? ` Сейчас выполняется запросов: ${active}.` : " Активных запросов нет.") +
    (lock.holder ? ` Сайт занят: «${lock.holder}»${lock.waiting.length ? `, в очереди ещё ${lock.waiting.length}` : ""}.` : "")
  );
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const reply = (content: string) => interaction.reply({ content, ephemeral: true, allowedMentions: { parse: [] } });
  if (!isCreatorOrModerator(interaction.user.id)) {
    await reply("Эта команда доступна только создателю и модераторам.");
    return;
  }
  const mode = interaction.options.getString("mode", true);
  if (mode === "status") {
    await reply(statusText());
    return;
  }
  const enable = mode === "on";
  if (isEnabled() === enable) {
    await reply(`Автослив уже ${enable ? "включён" : "выключен"}.`);
    return;
  }
  setEnabled(enable);
  await reply(
    enable
      ? "✅ Автослив включён: `/autosliv` снова принимает запросы."
      : "⛔ Автослив выключен: новые запросы не принимаются. Уже идущие запросы доработают до конца (остановить сессию можно через `/stopsliv user:`)."
  );
}
