// Единый список команд бота: из него берут и обработчик (index.ts), и регистрацию в Discord (deploy-commands.ts,
// commandSync.ts). Новую команду добавляйте здесь, и больше нигде.

import type { ChatInputCommandInteraction } from "discord.js";
import * as startSession from "./startSession.js";
import * as stopSession from "./stopSession.js";
import * as captAdmin from "./captAdmin.js";
import * as announce from "./announce.js";
import * as mp from "./mp.js";
import * as meeting from "./meeting.js";
import * as snew from "./snew.js";
import * as sedit from "./sedit.js";
import * as lcheck from "./lcheck.js";
import * as remind from "./remind.js";
import * as help from "./help.js";
import * as sklad from "./sklad.js";
import * as twink from "./twink.js";
import * as autosliv from "./autosliv.js";
import * as autoslivAdmin from "./autoslivAdmin.js";
import * as network from "./network.js";
import * as exportlogs from "./exportlogs.js";

export interface Command {
  data: { name: string; toJSON(): any };
  execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
}

export const commandModules: Command[] = [startSession, stopSession, captAdmin, announce, mp, meeting, snew, sedit, lcheck, remind, help, sklad, twink, autosliv, autoslivAdmin, network, exportlogs];

/**
 * Команды, разрешённые на фракционных серверах: никаких. Самих команд на таких серверах в Discord нет
 * (network/commandSync.ts); эта проверка в index.ts страховка на случай, если клиент ещё показывает старый список.
 */
export const FACTION_SERVER_COMMAND_NAMES = new Set<string>();
