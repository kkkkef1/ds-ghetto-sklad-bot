// ===================== КОМАНДЫ ПО СЕРВЕРАМ =====================
//
// На фракционных серверах команд быть не должно. Глобальные команды Discord по серверам не скрывает, поэтому:
//   • обычным серверам и управляющим команды регистрируются на сам сервер (появляются мгновенно);
//   • на фракционных серверах список команд пустой;
//   • глобально остаются только команды, которые нужны в личных сообщениях (/help, /remind, /announce), и только
//     в контексте «личные сообщения с ботом»: на серверах они не видны.
// Полная синхронизация — `deploy-commands`; дальше бот сам поддерживает порядок: при добавлении сервера в сеть команды
// на нём убираются, при удалении возвращаются, на новом сервере появляются.

import type { Client } from "discord.js";
import { commandModules } from "../commands/registry.js";
import { isFactionServer } from "./store.js";

/** Контекст «личные сообщения с ботом» в API Discord (InteractionContextType.BotDM). */
const BOT_DM = 1;

export const guildBodies = (): unknown[] => commandModules.map((m) => m.data.toJSON());

/** Глобальные команды: только те, что явно разрешены в ЛС (dm_permission: true), и только для ЛС. */
export function dmOnlyBodies(): unknown[] {
  return commandModules
    .map((m) => m.data.toJSON())
    .filter((b) => b.dm_permission === true)
    .map(({ dm_permission: _dm, ...rest }) => ({ ...rest, contexts: [BOT_DM], integration_types: [0] }));
}

/** Приводит команды одного сервера в порядок: пусто для фракционного, полный список для остальных. */
export async function syncGuildCommands(client: Client, guildId: string): Promise<void> {
  if (!client.application) throw new Error("клиент Discord ещё не готов");
  await client.application.commands.set((isFactionServer(guildId) ? [] : guildBodies()) as never, guildId);
}
