// Общие кусочки интерфейса панелей: кнопки, строки, всплывающие окна, обновление экрана.

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type ChannelSelectMenuInteraction,
  type RoleSelectMenuInteraction,
} from "discord.js";

/** Экран панели: текст сообщения и ряды компонентов. */
export interface Screen {
  content: string;
  components: ActionRowBuilder<any>[];
}

export const MAX_CONTENT = 1990;

export function clip(text: string, max = MAX_CONTENT): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

export function btn(customId: string, label: string, style: ButtonStyle = ButtonStyle.Secondary, disabled = false): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId).setLabel(label.slice(0, 80)).setStyle(style).setDisabled(disabled);
}

export function row(...buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
}

/** Добавляет к экрану строку с результатом действия сверху. */
export function withNote(screen: Screen, note: string): Screen {
  return { ...screen, content: clip(`${note}\n\n${screen.content}`) };
}

export interface FieldSpec {
  id: string;
  label: string;
  value?: string;
  placeholder?: string;
  required?: boolean;
  long?: boolean;
  maxLength?: number;
}

/** Всплывающее окно с текстовыми полями (до 5). */
export function buildModal(customId: string, title: string, fields: FieldSpec[]): ModalBuilder {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45));
  for (const f of fields.slice(0, 5)) {
    const input = new TextInputBuilder()
      .setCustomId(f.id)
      .setLabel(f.label.slice(0, 45))
      .setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(f.required ?? false)
      .setMaxLength(f.maxLength ?? (f.long ? 1000 : 100));
    if (f.placeholder) input.setPlaceholder(f.placeholder.slice(0, 100));
    if (f.value) input.setValue(f.value.slice(0, f.maxLength ?? (f.long ? 1000 : 100)));
    modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  }
  return modal;
}

type Updatable = ButtonInteraction | StringSelectMenuInteraction | ChannelSelectMenuInteraction | RoleSelectMenuInteraction | ModalSubmitInteraction;

/** Перерисовывает сообщение с панелью. Для окна, открытого не с панели, отправляет экран новым скрытым сообщением. */
export async function show(interaction: Updatable, screen: Screen): Promise<void> {
  const payload = { content: clip(screen.content), components: screen.components, allowedMentions: { parse: [] as never[] } };
  if (interaction.isModalSubmit() && !interaction.isFromMessage()) {
    await interaction.reply({ ...payload, ephemeral: true });
    return;
  }
  await interaction.update(payload);
}

/** Короткое сообщение об ошибке ввода, не трогая панель. */
export async function fail(interaction: Updatable, text: string): Promise<void> {
  const content = `❌ ${text}`.slice(0, MAX_CONTENT);
  if (interaction.deferred || interaction.replied) await interaction.followUp({ content, ephemeral: true });
  else await interaction.reply({ content, ephemeral: true });
}

/** То же, что `show`, но для случая, когда нажатие уже подтверждено через `deferUpdate()` (долгое действие). */
export async function showDeferred(interaction: Updatable, screen: Screen): Promise<void> {
  await interaction.editReply({ content: clip(screen.content), components: screen.components, allowedMentions: { parse: [] as never[] } });
}
