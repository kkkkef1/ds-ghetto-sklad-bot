// ===================== ПАНЕЛЬ «НАПОМИНАНИЯ» (/remind) =====================
//
// Личные напоминания в ЛС за 15 минут до МП и собраний, где человек нажал «Буду». Доступна всем,
// работает и в личных сообщениях с ботом.

import { ButtonStyle, type ChatInputCommandInteraction } from "discord.js";
import { isReminderOff, setReminderOff } from "../activity/store.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { btn, row, show, type Screen } from "./ui.js";

const ID = "rm";
const P = `pn:${ID}:`;

function screenFor(userId: string): Screen {
  const off = isReminderOff(userId);
  return {
    content: [
      "🔔 **Личные напоминания**",
      off ? "Сейчас: **отключены**." : "Сейчас: **включены** — за 15 минут до начала МП или собрания бот пишет вам в ЛС, если вы нажали «Буду».",
    ].join("\n"),
    components: [row(btn(`${P}${off ? "on" : "off"}`, off ? "🔔 Включить напоминания" : "🔕 Отключить напоминания", off ? ButtonStyle.Success : ButtonStyle.Danger))],
  };
}

const panel: Panel = {
  id: ID,
  allowed: () => true,
  denyText: "",
  async open(interaction: ChatInputCommandInteraction) {
    await interaction.reply({ ...screenFor(interaction.user.id), ephemeral: true });
  },
  async handle(interaction: PanelInteraction, args: string[]) {
    const [action] = args;
    if (action === "on" || action === "off") setReminderOff(interaction.user.id, action === "off");
    await show(interaction, screenFor(interaction.user.id));
  },
};

registerPanel(panel);
