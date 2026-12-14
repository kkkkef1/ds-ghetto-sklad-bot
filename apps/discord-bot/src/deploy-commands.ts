import "dotenv/config";
import { REST, Routes } from "discord.js";
import { dmOnlyBodies, guildBodies } from "./network/commandSync.js";
import { NETWORK_FILE, isFactionServer, listServers } from "./network/store.js";

/**
 * Регистрация команд по серверам (см. network/commandSync.ts):
 *   • на каждый сервер бота (кроме фракционных из /network) кладётся полный список команд: они появляются мгновенно;
 *   • на фракционных серверах список пустой: команд там нет;
 *   • глобально остаются только /help, /remind, /announce, и только для личных сообщений с ботом.
 *
 * Скрипт читает список фракционных серверов из файла сети (NETWORK_DATA_FILE, по умолчанию ./data/network.json
 * относительно папки, откуда запущен): запускайте его оттуда же, откуда запущен бот, иначе он не увидит сеть
 * и зарегистрирует команды и на фракционных серверах (это поправится при следующем изменении в /network).
 *
 * Для разового теста на одном сервере: `deploy-commands -- --guild <id>` (глобальные команды при этом не трогаются).
 */
async function main() {
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.DISCORD_CLIENT_ID;

  if (!token) throw new Error("DISCORD_TOKEN is required");
  if (!clientId) throw new Error("DISCORD_CLIENT_ID is required");

  const cliFlagIdx = process.argv.indexOf("--guild");
  const cliGuildId = cliFlagIdx !== -1 ? process.argv[cliFlagIdx + 1] : undefined;

  if (process.env.DISCORD_GUILD_ID) {
    console.warn("⚠️  DISCORD_GUILD_ID обнаружен в .env — он ИГНОРИРУЕТСЯ (для разовой регистрации на один сервер используйте `--guild <id>`). Уберите его из .env, чтобы избежать путаницы.");
  }

  const rest = new REST().setToken(token);
  const bodyFor = (guildId: string): unknown[] => (isFactionServer(guildId) ? [] : guildBodies());

  console.log(`Файл сети серверов: ${NETWORK_FILE}; фракционных серверов: ${listServers().length}.`);

  if (cliGuildId) {
    const body = bodyFor(cliGuildId);
    await rest.put(Routes.applicationGuildCommands(clientId, cliGuildId), { body });
    console.log(`Сервер ${cliGuildId}: команд ${body.length}${isFactionServer(cliGuildId) ? " (фракционный, команд нет)" : ""}.`);
    return;
  }

  // Сначала серверы, потом глобальные: на переходе у серверов уже есть свои команды, когда старые глобальные пропадают.
  const guilds = (await rest.get(Routes.userGuilds())) as { id: string; name: string }[];
  for (const guild of guilds) {
    const body = bodyFor(guild.id);
    try {
      await rest.put(Routes.applicationGuildCommands(clientId, guild.id), { body });
      console.log(`«${guild.name}»: ${isFactionServer(guild.id) ? "фракционный сервер, команд нет" : `команд ${body.length}`}.`);
    } catch (err) {
      console.warn(`Не удалось обновить команды сервера «${guild.name}» (${guild.id}):`, err);
    }
  }

  const dmBody = dmOnlyBodies();
  await rest.put(Routes.applicationCommands(clientId), { body: dmBody });
  console.log(`Глобально (только личные сообщения): ${dmBody.length}. Серверов обработано: ${guilds.length}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
