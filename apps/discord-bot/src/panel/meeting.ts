// ===================== ПАНЕЛЬ «СОБРАНИЯ» (/meeting) =====================
//
// Список предстоящих собраний видят все. Зарегистрировать или отменить собрание могут админы сервера, модераторы
// и создатель: права проверяются при каждом нажатии. Регистрация: выбрать роль фракции из списка, затем в окне ввести
// дату и время. Изменить дату или время уже созданного собрания: выбрать его из списка (анонс редактируется на месте,
// отметки сохраняются). Быстрые команды остаются: /snew (регистрация) и /sedit (изменение).

import { ActionRowBuilder, ButtonStyle, RoleSelectMenuBuilder, StringSelectMenuBuilder, type ChatInputCommandInteraction, type ModalSubmitInteraction } from "discord.js";
import { canManageServer } from "../access.js";
import { cancelOccurrence, createMeeting, rescheduleOccurrence } from "../activity/service.js";
import { getGuildSettings, getOccurrence, listOccurrences } from "../activity/store.js";
import { formatDateKey, formatDateTime, mskDateKey, mskToUtcMs, parseDateInput, parseTime } from "../activity/time.js";
import { registerPanel, type Panel, type PanelInteraction } from "./core.js";
import { btn, buildModal, clip, fail, row, show, withNote, type Screen } from "./ui.js";

const ID = "mt";
const P = `pn:${ID}:`;
const NO_RIGHTS = "Собраниями (регистрация, изменение, отмена) могут управлять только админы сервера, модераторы и создатель.";

function upcoming(guildId: string) {
  const now = Date.now();
  return listOccurrences()
    .filter((o) => o.kind === "meeting" && o.guildId === guildId && !o.canceled && o.startAt > now)
    .sort((a, b) => a.startAt - b.startAt);
}

type AnyI = PanelInteraction | ChatInputCommandInteraction;

/** Может ли нажавший управлять собраниями на этом сервере (проверяется заново при каждом нажатии). */
async function canManage(interaction: AnyI): Promise<boolean> {
  return canManageServer(interaction as unknown as ChatInputCommandInteraction);
}

function homeScreen(guildId: string, manage: boolean): Screen {
  const list = upcoming(guildId);
  return {
    content: [
      "📅 **Собрания — предстоящие**",
      ...(list.length ? list.slice(0, 15).map((o) => `• <@&${o.pingRoleId}> — ${formatDateTime(o.startAt)} (МСК)`) : ["Предстоящих собраний нет."]),
      list.length > 15 ? `…и ещё ${list.length - 15}` : "",
      manage ? "" : "Регистрировать и отменять собрания могут админы сервера, модераторы и создатель.",
    ]
      .filter(Boolean)
      .join("\n"),
    components: [row(btn(`${P}reg`, "➕ Зарегистрировать", ButtonStyle.Success, !manage), btn(`${P}edit`, "✏️ Изменить дату и время", ButtonStyle.Primary, !manage || !list.length), btn(`${P}cancel`, "Отменить собрание", ButtonStyle.Danger, !manage || !list.length))],
  };
}

function regScreen(): Screen {
  return {
    content: "📅 **Собрания › Регистрация**\nВыберите роль фракции (она будет пингом). Дальше откроется окно для даты и времени.",
    components: [
      new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(new RoleSelectMenuBuilder().setCustomId(`${P}rolepick`).setPlaceholder("Роль фракции").setMinValues(1).setMaxValues(1)),
      row(btn(`${P}home`, "◀ Назад")),
    ],
  };
}

function editScreen(guildId: string): Screen {
  const list = upcoming(guildId).slice(0, 25);
  if (!list.length) return withNote(homeScreen(guildId, true), "Предстоящих собраний нет.");
  return {
    content: "📅 **Собрания › Изменить дату и время**\nВыберите собрание. Дальше откроется окно: поменяйте дату и/или время, что не менялось — оставьте как есть.",
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`${P}esel`).setPlaceholder("Собрание").addOptions(list.map((o) => ({ label: `${o.title} — ${formatDateTime(o.startAt)}`.slice(0, 100), value: o.id })))
      ),
      row(btn(`${P}home`, "◀ Назад")),
    ],
  };
}

function cancelScreen(guildId: string): Screen {
  const list = upcoming(guildId).slice(0, 25);
  if (!list.length) return withNote(homeScreen(guildId, true), "Предстоящих собраний нет.");
  return {
    content: "📅 **Собрания › Отмена**\nВыберите собрание, которое нужно отменить.",
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`${P}mcsel`).setPlaceholder("Собрание").addOptions(list.map((o) => ({ label: `${o.title} — ${formatDateTime(o.startAt)}`.slice(0, 100), value: o.id })))
      ),
      row(btn(`${P}home`, "◀ Назад")),
    ],
  };
}

async function handle(interaction: PanelInteraction, args: string[]): Promise<void> {
  const [action, a1, a2] = args;
  const guildId = interaction.guildId;
  if (!guildId) return void (await fail(interaction, "Панель собраний работает только на сервере."));

  if (action === "m") return handleModal(interaction as ModalSubmitInteraction, a1, a2, guildId);

  if (action === "home") return show(interaction, homeScreen(guildId, await canManage(interaction)));

  // Всё остальное — управление собраниями.
  if (!(await canManage(interaction))) return void (await fail(interaction, NO_RIGHTS));

  if (interaction.isRoleSelectMenu() && action === "rolepick") {
    const roleId = interaction.values[0];
    if (roleId === guildId) return void (await fail(interaction, "Нужна роль фракции, а не @everyone."));
    const name = interaction.guild?.roles.cache.get(roleId)?.name ?? "роль";
    return void (
      await interaction.showModal(
        buildModal(`${P}m:reg:${roleId}`, `Собрание: ${name}`, [
          { id: "date", label: "Дата ДД.ММ или ДД.ММ.ГГГГ", required: true, maxLength: 10 },
          { id: "time", label: "Время по МСК, например 20:00", required: true, maxLength: 5 },
        ])
      )
    );
  }
  if (interaction.isStringSelectMenu() && action === "esel") {
    const occ = getOccurrence(interaction.values[0]);
    if (!occ || occ.kind !== "meeting" || occ.guildId !== guildId || occ.canceled) return show(interaction, withNote(homeScreen(guildId, true), "Такого собрания уже нет."));
    return void (
      await interaction.showModal(
        buildModal(`${P}m:edit:${occ.id}`, `Изменить: ${occ.title}`.slice(0, 45), [
          { id: "date", label: "Новая дата ДД.ММ или ДД.ММ.ГГГГ", value: formatDateKey(mskDateKey(occ.startAt)), required: true, maxLength: 10 },
          { id: "time", label: "Новое время по МСК, например 20:00", value: formatDateTime(occ.startAt).slice(11), required: true, maxLength: 5 },
        ])
      )
    );
  }
  if (interaction.isStringSelectMenu() && action === "mcsel") {
    const occ = getOccurrence(interaction.values[0]);
    if (!occ || occ.kind !== "meeting" || occ.guildId !== guildId || occ.canceled) return show(interaction, withNote(homeScreen(guildId, true), "Такого собрания уже нет."));
    return show(interaction, {
      content: `**Отменить собрание ${occ.title} (${formatDateTime(occ.startAt)} МСК)?**\nАнонс будет помечен как отменённый, кнопки пропадут. Отметки людей сохранятся только в этом анонсе.`,
      components: [row(btn(`${P}do:${occ.id}`, "Подтвердить", ButtonStyle.Danger), btn(`${P}cancel`, "Отмена"))],
    });
  }

  switch (action) {
    case "reg":
      return show(interaction, regScreen());
    case "edit":
      return show(interaction, editScreen(guildId));
    case "cancel":
      return show(interaction, cancelScreen(guildId));
    case "do": {
      const occ = getOccurrence(a1);
      if (!occ || occ.kind !== "meeting" || occ.guildId !== guildId || occ.canceled) return show(interaction, withNote(homeScreen(guildId, true), "Такого собрания уже нет."));
      await cancelOccurrence(occ);
      return show(interaction, withNote(homeScreen(guildId, true), `✅ Собрание ${occ.title} (${formatDateTime(occ.startAt)}) отменено, анонс помечен как отменённый.`));
    }
  }
  void a2;
}

async function handleEditModal(i: ModalSubmitInteraction, occId: string, guildId: string): Promise<void> {
  if (!(await canManage(i))) return void (await fail(i, NO_RIGHTS));
  const occ = getOccurrence(occId);
  if (!occ || occ.kind !== "meeting" || occ.guildId !== guildId || occ.canceled) return void (await fail(i, "Такого собрания уже нет."));
  const dateKey = parseDateInput(i.fields.getTextInputValue("date").trim());
  if (!dateKey) return void (await fail(i, "Не понял дату. Формат: ДД.ММ или ДД.ММ.ГГГГ."));
  const time = parseTime(i.fields.getTextInputValue("time").trim());
  if (!time) return void (await fail(i, "Не понял время. Формат: 20:00."));
  const startAt = mskToUtcMs(dateKey, time);
  if (startAt === occ.startAt) return void (await fail(i, "Это уже текущие дата и время собрания, менять нечего."));
  if (startAt <= Date.now()) return void (await fail(i, "Эта дата и время уже прошли."));

  await i.deferReply({ ephemeral: true });
  const result = await rescheduleOccurrence(occ, startAt);
  if (!result.ok) {
    const text = {
      notMeeting: "Переносить можно только собрания.",
      canceled: "Это собрание уже отменено.",
      closed: "Собрание уже началось, отметка закрыта: перенести его нельзя.",
      past: "Эта дата и время уже прошли.",
    }[result.reason];
    return void (await i.editReply({ content: text }));
  }
  await i.editReply({
    content: [
      `Собрание ${occ.title} перенесено: ${formatDateTime(result.oldStartAt)} → ${formatDateTime(occ.startAt)} (МСК).`,
      result.announceUpdated ? `Анонс обновлён на месте, отметки сохранены (${result.marksCount}).` : "Время изменено, но анонс обновить не удалось (проверьте права бота в канале). Он обновится при следующей отметке.",
    ].join("\n"),
  });
}

async function handleModal(i: ModalSubmitInteraction, kind: string, roleId: string, guildId: string): Promise<void> {
  if (kind === "edit") return handleEditModal(i, roleId, guildId);
  if (kind !== "reg") return;
  if (!(await canManage(i))) return void (await fail(i, NO_RIGHTS));
  const dateKey = parseDateInput(i.fields.getTextInputValue("date").trim());
  if (!dateKey) return void (await fail(i, "Не понял дату. Формат: ДД.ММ или ДД.ММ.ГГГГ."));
  const time = parseTime(i.fields.getTextInputValue("time").trim());
  if (!time) return void (await fail(i, "Не понял время. Формат: 20:00."));
  const startAt = mskToUtcMs(dateKey, time);
  if (startAt <= Date.now()) return void (await fail(i, "Эта дата и время уже прошли."));
  const settings = getGuildSettings(guildId);
  if (!settings.announceChannelId) return void (await fail(i, "Для этого сервера не задан канал «Активити МП» (N1). Его настраивают в панели `/mp`."));

  await i.deferReply({ ephemeral: true });
  try {
    const roleName = i.guild?.roles.cache.get(roleId)?.name ?? roleId;
    const occ = await createMeeting(guildId, roleId, roleName, startAt);
    await i.editReply({ content: `Собрание ${roleName} зарегистрировано на ${formatDateTime(occ.startAt)} (МСК). Анонс отправлен в <#${settings.announceChannelId}>.` });
  } catch (err) {
    console.error("[activity] Не удалось зарегистрировать собрание из панели:", err);
    await i.editReply({ content: "Не удалось отправить анонс в канал «Активити МП». Проверьте права бота в этом канале; собрание не зарегистрировано." });
  }
}

const panel: Panel = {
  id: ID,
  allowed: () => true, // список открыт всем; управление проверяется при каждом нажатии
  denyText: "",
  async open(interaction: ChatInputCommandInteraction) {
    if (!interaction.guildId) {
      await interaction.reply({ content: "Команда работает только на сервере.", ephemeral: true });
      return;
    }
    const screen = homeScreen(interaction.guildId, await canManage(interaction));
    await interaction.reply({ ...screen, content: clip(screen.content), ephemeral: true, allowedMentions: { parse: [] } });
  },
  handle,
};

registerPanel(panel);
