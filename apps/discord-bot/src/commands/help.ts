// /help — справка по командам. Показывает только то, что доступно именно вам:
//   все — общие команды; админы сервера — плюс повседневные команды собраний;
//   модераторы — плюс настройки, проверки склада, твинков и логов; создатель — плюс управление модераторами.
// Список написан вручную (описания короче и понятнее, чем в подсказках Discord); при добавлении новой команды
// её нужно внести сюда.

import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { isServerAdmin } from "../access.js";
import { isCreatorOrModerator } from "../captTracker/store.js";
import { CREATOR_ID } from "../captTracker/config.js";

type Level = "all" | "admin" | "mod" | "creator";

interface HelpEntry {
  level: Level;
  command: string;
  text: string;
}

export const HELP_ENTRIES: HelpEntry[] = [
  // --- все ---
  { level: "all", command: "/help", text: "эта справка (показывает только то, что доступно вам)" },
  { level: "all", command: "/remind", text: "личные напоминания в ЛС за 15 минут до МП и собрания, если вы нажали «Буду»: включить или отключить кнопкой" },
  { level: "all", command: "/meeting", text: "панель собраний: предстоящие собрания сервера; админам сервера ещё доступны регистрация, изменение даты и времени, отмена" },
  { level: "all", command: "/capt", text: "сводка каптов за сегодня (можно показать в канале); модераторам здесь же настройки каптов" },
  { level: "all", command: "/sliv", text: "начать сессию анализа слива склада фракции" },
  { level: "all", command: "/autosliv", text: "то же, что /sliv, но логи бот собирает с сайта сам: период до 7 дней (меняется кнопкой), выбор фракции кнопками; не чаще раза в 6 часов" },
  { level: "all", command: "/stopsliv", text: "закрыть свою сессию слива или автослива" },

  // --- админы сервера (право «Управление сервером» или админ-роли из панели /mp), на своём сервере ---
  { level: "admin", command: "/snew", text: "быстро зарегистрировать собрание: фракция, дата, время МСК; анонс уйдёт в канал «Активити МП» (то же есть в /meeting)" },
  { level: "admin", command: "/sedit", text: "быстро поправить дату и/или время собрания, не удаляя его: анонс и отметки сохраняются (то же есть в /meeting)" },

  // --- модераторы и создатель (все настройки — панели на кнопках, любой сервер) ---
  { level: "mod", command: "/network", text: "сеть серверов: управляющие и фракционные серверы, каналы по назначению, роли для пинга, роль Capture, голосовой канал собраний, включение и выключение функций" },
  { level: "mod", command: "/sklad", text: "панель склада: канал и расписание, фракции, пороги, исключения, подсчёт и вид отчёта, ручные проверки" },
  { level: "mod", command: "/twink", text: "панель твинков: канал и расписание, запуск, остановка и продолжение проверки, паузы, ссылки на списки, свои фракции" },
  { level: "mod", command: "/lcheck", text: "панель проверки логов: режим (live/legacy), канал и время, недельная сводка, активность за период, слова, ручные проверки, «Обновить сейчас» (докачать логи до этого момента)" },
  { level: "mod", command: "/mp", text: "панель МП: каналы и роли сервера, МП (добавить, изменить, отключить, пропустить дату, перенести, удалить)" },
  { level: "mod", command: "/autoslivadmin", text: "панель автослива: включить или выключить, посмотреть лимит пользователя" },
  { level: "mod", command: "/announce", text: "опубликовать сообщение от бота в канал на любом сервере" },
  { level: "mod", command: "/stopsliv user:", text: "закрыть чужую сессию слива" },

  // --- только создатель ---
  { level: "creator", command: "/autoslivadmin → «Сбросить лимит»", text: "сбросить пользователю лимит /autosliv по Discord ID" },
  { level: "creator", command: "/capt → «Модераторы»", text: "добавить или убрать модератора" },
];

const LEVEL_TITLES: Record<Level, string> = {
  all: "Для всех",
  admin: "Для админов сервера",
  mod: "Для модераторов",
  creator: "Только для создателя",
};

export const data = new SlashCommandBuilder().setName("help").setDescription("Справка: какие команды вам доступны").setDMPermission(true);

/** Уровни, доступные пользователю. */
export function levelsFor(opts: { creator: boolean; moderator: boolean; serverAdmin: boolean }): Level[] {
  const levels: Level[] = ["all"];
  if (opts.serverAdmin || opts.moderator) levels.push("admin");
  if (opts.moderator) levels.push("mod");
  if (opts.creator) levels.push("creator");
  return levels;
}

/** Блоки справки по уровням; каждый блок помещается в поле embed (до 1024 знаков), длинные делятся на несколько. */
export function helpFields(levels: Level[]): { name: string; value: string }[] {
  const fields: { name: string; value: string }[] = [];
  for (const level of levels) {
    const lines = HELP_ENTRIES.filter((e) => e.level === level).map((e) => `\`${e.command}\`: ${e.text}`);
    let chunk: string[] = [];
    let size = 0;
    let part = 0;
    const flush = () => {
      if (!chunk.length) return;
      fields.push({ name: part === 0 ? LEVEL_TITLES[level] : `${LEVEL_TITLES[level]} (продолжение)`, value: chunk.join("\n") });
      chunk = [];
      size = 0;
      part++;
    };
    for (const line of lines) {
      if (size + line.length + 1 > 1000) flush();
      chunk.push(line);
      size += line.length + 1;
    }
    flush();
  }
  return fields;
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const creator = interaction.user.id === CREATOR_ID;
  const moderator = isCreatorOrModerator(interaction.user.id);
  const serverAdmin = moderator || (await isServerAdmin(interaction));
  const levels = levelsFor({ creator, moderator, serverAdmin });

  const hidden = levels.length < 4 ? "Команды для других ролей здесь не показаны." : "Вам доступны все команды.";
  const embed = new EmbedBuilder()
    .setTitle("Справка по командам")
    .setDescription(`Показаны команды, доступные вам. ${hidden}`)
    .addFields(helpFields(levels));
  await interaction.reply({ embeds: [embed], ephemeral: true });
}
