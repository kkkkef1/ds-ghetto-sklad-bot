// ===================== /factions — ДЕЙСТВУЮЩИЕ ФРАКЦИИ =====================
//
// Одна настройка на всё: склад, твинки и сводка по логам. Панель с пятью кнопками-бандами,
// выбранные подсвечены зелёным; можно выбрать от 0 до трёх. Работает на любом сервере с ботом.
// Доступ: создатель и модераторы.

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { shortFactionName } from "../logcheck/report.js";
import { MAX_ACTIVE_FACTIONS, GANG_CODES, getFactions, setFactions } from "../warehouse/store.js";

const IDLE_MS = 120_000;

export const data = new SlashCommandBuilder()
  .setName("factions")
  .setDescription("Выбрать действующие фракции, от 0 до 3 (склад, твинки, сводка по логам)")
  .setDMPermission(false);

const names = (codes: Iterable<string>): string => [...codes].map((c) => shortFactionName(c, c)).join(", ") || "нет";

function panel(id: string, selected: ReadonlySet<string>) {
  const full = selected.size >= MAX_ACTIVE_FACTIONS;
  const factions = new ActionRowBuilder<ButtonBuilder>().addComponents(
    GANG_CODES.map((code) => {
      const on = selected.has(code);
      return new ButtonBuilder()
        .setCustomId(`${id}:t:${code}`)
        .setLabel(`${on ? "✅ " : ""}${shortFactionName(code, code)}`)
        .setStyle(on ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(!on && full);
    })
  );
  const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${id}:save`).setLabel("Сохранить").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`${id}:cancel`).setLabel("Отмена").setStyle(ButtonStyle.Secondary)
  );
  return {
    content:
      `**Действующие фракции** — выбрано ${selected.size} из ${MAX_ACTIVE_FACTIONS} (можно от 0 до ${MAX_ACTIVE_FACTIONS})\n` +
      (full ? "Чтобы заменить фракцию, сначала снимите одну из выбранных." : "Нажмите на фракцию, чтобы выбрать её.") +
      (selected.size === 0 ? "\n⚠️ Если сохранить без фракций, склад, твинки и сводка по логам проверять ничего не будут." : ""),
    components: [factions, actions],
  };
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!isCreatorOrModerator(interaction.user.id)) {
    await interaction.reply({ content: "Эта команда доступна только создателю и модераторам.", ephemeral: true });
    return;
  }

  const id = `factions:${interaction.id}`;
  const selected = new Set(getFactions().map((f) => f.code).filter((code) => GANG_CODES.includes(code)));
  await interaction.reply({ ...panel(id, selected), ephemeral: true });
  const message = await interaction.fetchReply();

  for (;;) {
    let click;
    try {
      click = await message.awaitMessageComponent({
        componentType: ComponentType.Button,
        filter: (i) => i.user.id === interaction.user.id && i.customId.startsWith(id),
        time: IDLE_MS,
      });
    } catch {
      await interaction.editReply({ content: "Время вышло, список фракций не изменён.", components: [] }).catch(() => undefined);
      return;
    }

    const [, , action, code] = click.customId.split(":");
    if (action === "cancel") {
      await click.update({ content: "Отменено, список фракций не изменён.", components: [] });
      return;
    }
    if (action === "save") {
      const ordered = GANG_CODES.filter((c) => selected.has(c));
      const saved = setFactions(ordered);
      await click.update({
        content: saved
          ? ordered.length
            ? `Сохранено: **${names(ordered)}**. Действует для склада, твинков и сводки по логам со следующей проверки.`
            : "Сохранено: фракций нет. Склад, твинки и сводка по логам ничего не проверяют, пока не выбрана хотя бы одна (/factions)."
          : `Можно выбрать не больше ${MAX_ACTIVE_FACTIONS} фракций.`,
        components: [],
      });
      return;
    }
    if (selected.has(code)) selected.delete(code);
    else if (selected.size < MAX_ACTIVE_FACTIONS) selected.add(code);
    await click.update(panel(id, selected));
  }
}
