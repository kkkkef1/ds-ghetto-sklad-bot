// ===================== ПАНЕЛИ НАСТРОЕК НА КНОПКАХ =====================
//
// Одна команда на раздел (склад, твинки…) открывает сообщение с кнопками; кнопки открывают подэкраны,
// «Назад» возвращает. Сообщение видно только тому, кто открыл.
//
// Устройство: всё состояние лежит в customId кнопки (`pn:<панель>:<действие>:<аргументы>`), поэтому нет
// коллекторов и таймаутов — панель продолжает работать и после перезапуска бота: первое же нажатие
// перерисует экран из актуальных настроек. Доступ проверяется при открытии и при КАЖДОМ нажатии.

import type {
  ButtonInteraction,
  ChannelSelectMenuInteraction,
  ChatInputCommandInteraction,
  Interaction,
  ModalSubmitInteraction,
  RoleSelectMenuInteraction,
  StringSelectMenuInteraction,
} from "discord.js";

export const PANEL_PREFIX = "pn:";

export type PanelInteraction =
  | ButtonInteraction
  | StringSelectMenuInteraction
  | ChannelSelectMenuInteraction
  | RoleSelectMenuInteraction
  | ModalSubmitInteraction;

export interface Panel {
  /** Короткий код панели в customId («sk» — склад). */
  id: string;
  /** Кому можно: проверяется при открытии и при каждом нажатии. */
  allowed(userId: string): boolean;
  denyText: string;
  open(interaction: ChatInputCommandInteraction): Promise<void>;
  /** args — customId без префикса и кода панели: ["rules", "0"], ["m", "hours", "1"]… */
  handle(interaction: PanelInteraction, args: string[]): Promise<void>;
}

const panels = new Map<string, Panel>();

export function registerPanel(panel: Panel): void {
  panels.set(panel.id, panel);
}

export async function openPanel(panelId: string, interaction: ChatInputCommandInteraction): Promise<void> {
  const panel = panels.get(panelId);
  if (!panel) {
    await interaction.reply({ content: "Панель не найдена.", ephemeral: true });
    return;
  }
  if (!panel.allowed(interaction.user.id)) {
    await interaction.reply({ content: panel.denyText, ephemeral: true });
    return;
  }
  await panel.open(interaction);
}

/** Не type guard намеренно: иначе TypeScript решит, что остальные кнопки бота сюда не попадают. */
export function isPanelInteraction(interaction: Interaction): boolean {
  return (
    (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isChannelSelectMenu() || interaction.isRoleSelectMenu() || interaction.isModalSubmit()) &&
    interaction.customId.startsWith(PANEL_PREFIX)
  );
}

export async function handlePanelInteraction(interaction: PanelInteraction): Promise<void> {
  const [, panelId, ...args] = interaction.customId.split(":");
  const panel = panels.get(panelId);
  const say = async (content: string) => {
    if (interaction.deferred || interaction.replied) await interaction.followUp({ content, ephemeral: true }).catch(() => {});
    else await interaction.reply({ content, ephemeral: true }).catch(() => {});
  };
  if (!panel) return void (await say("Эта панель устарела — откройте её командой заново."));
  if (!panel.allowed(interaction.user.id)) return void (await say(panel.denyText));
  try {
    await panel.handle(interaction, args);
  } catch (err) {
    console.error(`[panel:${panelId}] Ошибка при обработке ${interaction.customId}:`, err);
    await say("Произошла ошибка. Откройте панель командой заново и повторите.");
  }
}
