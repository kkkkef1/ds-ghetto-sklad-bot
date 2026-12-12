// ===================== ПАНЕЛЬ «АВТОСЛИВ» (/autoslivadmin) =====================
//
// Включение и выключение /autosliv, лимит пользователя (посмотреть и сбросить).
// Доступ: создатель и модераторы; сбрасывать лимит может только создатель.

import { ButtonStyle, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction } from "discord.js";
import { CREATOR_ID } from "../captTracker/config.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { COOLDOWN_MS, activeJobCount, cooldownLeftMs, isEnabled, resetLimit, setEnabled } from "../autosliv/store.js";
import { siteLockInfo } from "../warehouse/siteLock.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { btn, buildModal, clip, fail, row, show, withNote, type Screen } from "./ui.js";

const ID = "as";
const P = `pn:${ID}:`;

function homeScreen(userId: string): Screen {
  const active = activeJobCount();
  const lock = siteLockInfo();
  return {
    content: [
      "⚙️ **Автослив — настройки**",
      `Состояние: ${isEnabled() ? "✅ включён" : "⛔ выключен (новые запросы не принимаются, идущие доработают до конца)"}`,
      active ? `Сейчас выполняется запросов: ${active}.` : "Активных запросов нет.",
      lock.holder ? `Сайт занят: «${lock.holder}»${lock.waiting.length ? `, в очереди ещё ${lock.waiting.length}` : ""}.` : "Сайт свободен.",
      `Лимит: один запрос на пользователя раз в ${COOLDOWN_MS / 3_600_000} ч.`,
    ].join("\n"),
    components: [
      row(
        btn(`${P}toggle`, isEnabled() ? "⛔ Выключить автослив" : "▶ Включить автослив", isEnabled() ? ButtonStyle.Danger : ButtonStyle.Success),
        btn(`${P}ask:peek`, "Лимит пользователя…"),
        btn(`${P}ask:reset`, "Сбросить лимит…", ButtonStyle.Secondary, userId !== CREATOR_ID)
      ),
    ],
  };
}

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1] = args;
  if (action === "toggle") {
    const enable = !isEnabled();
    setEnabled(enable);
    return show(interaction, withNote(homeScreen(interaction.user.id), enable ? "✅ Автослив включён: `/autosliv` снова принимает запросы." : "⛔ Автослив выключен: новые запросы не принимаются. Идущие доработают до конца."));
  }
  if (action === "ask") {
    const i = interaction as ButtonInteraction;
    if (a1 === "reset" && i.user.id !== CREATOR_ID) return void (await fail(i, "Сбрасывать лимит может только создатель."));
    const label = "Discord ID пользователя";
    return void (await i.showModal(buildModal(`${P}m:${a1}`, a1 === "reset" ? "Сбросить лимит" : "Лимит пользователя", [{ id: "id", label, required: true, maxLength: 20 }])));
  }
  if (action === "m") {
    const i = interaction as ModalSubmitInteraction;
    const id = i.fields.getTextInputValue("id").trim();
    if (!/^\d{15,25}$/.test(id)) return void (await fail(i, "Нужен Discord ID — только цифры (ПКМ по пользователю → «Копировать ID пользователя»)."));
    if (a1 === "reset") {
      if (i.user.id !== CREATOR_ID) return void (await fail(i, "Сбрасывать лимит может только создатель."));
      return show(i, withNote(homeScreen(i.user.id), resetLimit(id) ? `✅ Лимит автослива для <@${id}> (${id}) сброшен.` : `У <@${id}> (${id}) сейчас нет активного лимита.`));
    }
    const left = cooldownLeftMs(id);
    return show(i, withNote(homeScreen(i.user.id), left > 0 ? `<@${id}>: следующий автослив через ${Math.ceil(left / 60_000)} мин.` : `<@${id}>: лимита нет, автослив доступен.`));
  }
}

const panel: Panel = {
  id: ID,
  allowed: (userId) => isCreatorOrModerator(userId),
  denyText: "Эта панель доступна только создателю и модераторам.",
  async open(interaction: ChatInputCommandInteraction) {
    const screen = homeScreen(interaction.user.id);
    await interaction.reply({ ...screen, content: clip(screen.content), ephemeral: true, allowedMentions: { parse: [] } });
  },
  handle,
};

registerPanel(panel);
