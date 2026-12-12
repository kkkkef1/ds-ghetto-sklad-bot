import "dotenv/config";
import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import * as startSession from "./commands/startSession.js";
import * as stopSession from "./commands/stopSession.js";
import * as captAdmin from "./commands/captAdmin.js";
import * as announce from "./commands/announce.js";
import * as mp from "./commands/mp.js";
import * as meeting from "./commands/meeting.js";
import * as snew from "./commands/snew.js";
import * as sedit from "./commands/sedit.js";
import * as lcheck from "./commands/lcheck.js";
import * as remind from "./commands/remind.js";
import * as help from "./commands/help.js";
import * as sklad from "./commands/sklad.js";
import * as twink from "./commands/twink.js";
import * as factions from "./commands/factions.js";
import * as autosliv from "./commands/autosliv.js";
import * as autoslivReset from "./commands/autoslivReset.js";
import * as autoslivSwitch from "./commands/autoslivSwitch.js";
import * as autoslivAdmin from "./commands/autoslivAdmin.js";
import { initChannelArchive } from "./archive/sessionChannels.js";
import { handlePanelInteraction, isPanelInteraction, type PanelInteraction } from "./panel/core.js";
import "./panel/sklad.js";
import "./panel/twink.js";
import "./panel/lcheck.js";
import "./panel/capt.js";
import "./panel/autosliv.js";
import "./panel/mp.js";
import "./panel/meeting.js";
import { initTwink } from "./twink/scheduler.js";
import { initWarehouse } from "./warehouse/scheduler.js";
import { initLogCheck } from "./logcheck/scheduler.js";
import { startBackups } from "./storage.js";
import { CONFIRM_PREFIX, MARK_PREFIX } from "./activity/render.js";
import { REMIND_OFF_BUTTON_ID, handleConfirmButton, handleMarkButton, initActivity } from "./activity/service.js";
import { CANCEL_BUTTON_PREFIX, handleCancelButton, initCaptTracker } from "./captTracker/index.js";

interface Command {
  data: { name: string };
  execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
}

const commands = new Map<string, Command>([
  [startSession.data.name, startSession],
  [stopSession.data.name, stopSession],
  [captAdmin.data.name, captAdmin],
  [announce.data.name, announce],
  [mp.data.name, mp],
  [meeting.data.name, meeting],
  [snew.data.name, snew],
  [sedit.data.name, sedit],
  [lcheck.data.name, lcheck],
  [remind.data.name, remind],
  [help.data.name, help],
  [sklad.data.name, sklad],
  [twink.data.name, twink],
  [factions.data.name, factions],
  [autosliv.data.name, autosliv],
  [autoslivReset.data.name, autoslivReset],
  [autoslivSwitch.data.name, autoslivSwitch],
  [autoslivAdmin.data.name, autoslivAdmin],
]);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // required to read plain-text log dumps, not just slash commands
    GatewayIntentBits.DirectMessages, // код Google Authenticator для входа на сайт приходит владельцем в личку
    GatewayIntentBits.GuildMembers, // привилегированный: список админов по ролям для проверки присутствия МП (включить в Developer Portal)
  ],
  partials: [Partials.Channel, Partials.Message],
});

// Last-resort safety net: an uncaught rejection/exception anywhere (e.g. a
// DiscordAPIError from an interaction ack that missed its 3s window) used
// to crash the whole process — taking down every feature, not just the one
// button that failed — until systemd restarted it. Log it instead; the
// individual command/button handlers below already catch their own errors,
// this only guards against something slipping through.
process.on("unhandledRejection", (reason) => {
  console.error("[discord-bot] Необработанный rejection (процесс не остановлен):", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[discord-bot] Необработанное исключение (процесс не остановлен):", err);
});

client.once(Events.ClientReady, (c) => {
  console.log(`[discord-bot] Logged in as ${c.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isAutocomplete()) {
    const autocompleters: Record<string, (i: AutocompleteInteraction) => Promise<void>> = {
      [captAdmin.data.name]: captAdmin.autocomplete,
      [mp.data.name]: mp.autocomplete,
      [meeting.data.name]: meeting.autocomplete,
      [sedit.data.name]: sedit.autocomplete,
      [lcheck.data.name]: lcheck.autocomplete,
      [sklad.data.name]: sklad.autocomplete,
    };
    const handler = autocompleters[interaction.commandName];
    if (handler) {
      try {
        await handler(interaction);
      } catch (err) {
        console.error("[discord-bot] Autocomplete failed:", err);
      }
    }
    return;
  }

  // Панели настроек на кнопках (pn:…): кнопки, списки и окна ввода.
  if (isPanelInteraction(interaction)) {
    await handlePanelInteraction(interaction as PanelInteraction);
    return;
  }

  if (interaction.isChatInputCommand()) {
    const command = commands.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction);
    } catch (err) {
      console.error(`[discord-bot] Command "${interaction.commandName}" failed:`, err);
      const payload = { content: "Произошла ошибка при выполнении команды.", ephemeral: true } as const;
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(payload).catch(() => {});
      } else {
        await interaction.reply(payload).catch(() => {});
      }
    }
    return;
  }

  if (interaction.isButton() && interaction.customId === REMIND_OFF_BUTTON_ID) {
    try {
      await remind.handleRemindButton(interaction);
    } catch (err) {
      console.error("[discord-bot] Не удалось отключить напоминания по кнопке:", err);
      await interaction.reply({ content: "Не получилось отключить. Попробуйте командой `/remind off`.", ephemeral: true }).catch(() => {});
    }
    return;
  }

  if (interaction.isButton() && (interaction.customId.startsWith(MARK_PREFIX) || interaction.customId.startsWith(CONFIRM_PREFIX))) {
    try {
      if (interaction.customId.startsWith(MARK_PREFIX)) await handleMarkButton(interaction);
      else await handleConfirmButton(interaction);
    } catch (err) {
      console.error("[discord-bot] Не удалось обработать кнопку активити:", err);
      const payload = { content: "Произошла ошибка. Попробуйте ещё раз.", ephemeral: true } as const;
      // deferReply (отметка) -> editReply; deferUpdate (проверка присутствия) -> followUp, чтобы не затереть само сообщение.
      if (interaction.customId.startsWith(MARK_PREFIX) && (interaction.deferred || interaction.replied)) {
        await interaction.editReply({ content: payload.content }).catch(() => {});
      } else if (interaction.deferred || interaction.replied) {
        await interaction.followUp(payload).catch(() => {});
      } else {
        await interaction.reply(payload).catch(() => {});
      }
    }
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith(CANCEL_BUTTON_PREFIX)) {
    const recordId = interaction.customId.slice(CANCEL_BUTTON_PREFIX.length);
    try {
      await handleCancelButton(interaction, recordId);
    } catch (err) {
      console.error("[discord-bot] Не удалось обработать отмену капта:", err);
      const payload = { content: "Произошла ошибка при отмене капта.", ephemeral: true } as const;
      // After deferUpdate() an editReply would overwrite the capt message itself
      // with the error text — a followUp is a separate ephemeral note instead.
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(payload).catch(() => {});
      } else {
        await interaction.reply(payload).catch(() => {});
      }
    }
  }
});

// Registers the seizure-report listener and periodic housekeeping.
initCaptTracker(client);
// Планировщик МП и собраний: анонсы, напоминания, итоги.
initActivity(client);
// Автопроверка склада фракций: 4 раза в сутки читает логи gta5rp.com и шлёт подозрительных в канал.
initWarehouse(client);
// Проверка твинков: по средам и воскресеньям готовит результат к 09:00 МСК, использует тот же аккаунт и очередь, что и склад.
initTwink(client);
// Проверка логов за сутки (ПВП-участие, оскорбления в причинах): раз в сутки после полуночи по МСК, тот же аккаунт и очередь.
initLogCheck(client);
// /autosliv: после перезапуска убираем недокачанное и сообщаем тем, чей запрос прервался.
autosliv.initAutosliv(client);
// Каналы слива и автослива: через 7 дней в архив, ещё через 30 дней удаляются.
initChannelArchive(client);
// Бэкапы файлов настроек (раз в 6 часов, хранятся 14 суток) и защита от повреждения при записи.
startBackups();

const token = process.env.DISCORD_TOKEN;
if (!token) {
  throw new Error("DISCORD_TOKEN environment variable is required but was not provided.");
}

client.login(token);
