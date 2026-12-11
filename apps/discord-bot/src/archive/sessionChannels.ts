// ===================== АРХИВ КАНАЛОВ /sliv И /autosliv =====================
//
// Каналы сессий («слив-…» и «автслив-…») лежат в категории «Логи» (LOGS_CATEGORY_ID):
//   • через 7 дней после создания канал переносится в категорию-архив;
//   • ещё через 30 дней после переноса — удаляется.
// В категории Discord может быть не больше 50 каналов, поэтому архивов несколько: канал уходит в первый,
// где есть место, если он заполнен — во второй и так далее. Если свободного места нет нигде, каналы остаются
// на месте и перенос повторяется на следующей проверке (раз в час), об этом пишется в лог бота.
//
// Права доступа канала при переносе сохраняются (канал остаётся приватным, как был), а не берутся от категории.
// Трогаются только каналы с этими префиксами в названии, остальное в категориях не затрагивается;
// каналы с идущей сессией пропускаются.

import { ChannelType, Events, type CategoryChannel, type Client, type Guild, type TextChannel } from "discord.js";
import { getSession } from "../session.js";
import { hasStoreFile, readStoreFile, registerStoreFile, writeStoreFile } from "../storage.js";

const DAY_MS = 24 * 3_600_000;
export const ARCHIVE_AFTER_MS = 7 * DAY_MS;
export const DELETE_AFTER_ARCHIVE_MS = 30 * DAY_MS;
const MAX_CHANNELS_PER_CATEGORY = 50;
const SWEEP_INTERVAL_MS = 60 * 60_000;
const FIRST_SWEEP_DELAY_MS = 60_000;
const PREFIXES = ["слив-", "автослив-"];

/** Категории-архивы по порядку заполнения (можно переопределить в .env: ARCHIVE_CATEGORY_IDS=id1,id2,id3). */
const DEFAULT_ARCHIVE_CATEGORY_IDS = ["1580766886793322686", "1580767361890386041", "1580767439631818933"];

export function archiveCategoryIds(): string[] {
  const fromEnv = (process.env.ARCHIVE_CATEGORY_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return fromEnv.length ? fromEnv : DEFAULT_ARCHIVE_CATEGORY_IDS;
}

// ---------- когда канал попал в архив (для отсчёта 30 дней) ----------

const DATA_FILE = process.env.ARCHIVE_STORE_FILE || `${process.cwd()}/data/session-archive.json`;
registerStoreFile(DATA_FILE);

function loadArchivedAt(): Record<string, number> {
  try {
    if (hasStoreFile(DATA_FILE)) {
      const raw = JSON.parse(readStoreFile(DATA_FILE)) as { archivedAt?: Record<string, number> };
      if (raw.archivedAt && typeof raw.archivedAt === "object") return raw.archivedAt;
    }
  } catch (err) {
    console.error("[archive] Не удалось прочитать файл архива, начинаю с пустого:", err);
  }
  return {};
}

const archivedAt = loadArchivedAt();

function saveArchivedAt(): void {
  try {
    writeStoreFile(DATA_FILE, JSON.stringify({ archivedAt }, null, 2));
  } catch (err) {
    console.error("[archive] Не удалось сохранить файл архива:", err);
  }
}

// ---------- перенос и удаление ----------

function isSessionChannel(c: { type: ChannelType; name: string }): boolean {
  return c.type === ChannelType.GuildText && PREFIXES.some((p) => c.name.startsWith(p));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface SweepResult {
  moved: number;
  deleted: number;
  noRoom: boolean;
}

/**
 * Один проход по серверу. Время «сейчас» передаётся снаружи (для проверки логики).
 * pauseMs — пауза между действиями, чтобы не упереться в лимиты Discord.
 */
export async function sweepGuild(guild: Guild, logsCategoryId: string, now: number, pauseMs = 1_000): Promise<SweepResult> {
  const result: SweepResult = { moved: 0, deleted: 0, noRoom: false };
  await guild.channels.fetch(); // актуальный список каналов, а не устаревший кэш

  const children = (categoryId: string) => guild.channels.cache.filter((c) => c.parentId === categoryId);
  const archives = archiveCategoryIds()
    .map((id) => guild.channels.cache.get(id))
    .filter((c): c is CategoryChannel => c?.type === ChannelType.GuildCategory);
  if (archiveCategoryIds().length && !archives.length) {
    console.warn("[archive] Ни одна из категорий-архивов не найдена на этом сервере — проверьте ARCHIVE_CATEGORY_IDS и права бота.");
  }
  const counts = new Map(archives.map((c) => [c.id, children(c.id).size]));

  // 1) Каналы старше 7 дней — из «Логи» в первый архив со свободным местом.
  const candidates = children(logsCategoryId).filter((c): c is TextChannel => isSessionChannel(c) && c.type === ChannelType.GuildText);
  for (const channel of candidates.values()) {
    if (now - channel.createdTimestamp < ARCHIVE_AFTER_MS) continue;
    if (getSession(channel.id)) continue; // сессия ещё идёт
    const target = archives.find((c) => (counts.get(c.id) ?? 0) < MAX_CHANNELS_PER_CATEGORY);
    if (!target) {
      result.noRoom = true;
      break;
    }
    try {
      await channel.setParent(target.id, { lockPermissions: false, reason: "Архив: сессии больше 7 дней" });
      counts.set(target.id, (counts.get(target.id) ?? 0) + 1);
      archivedAt[channel.id] = now;
      saveArchivedAt();
      result.moved++;
    } catch (err) {
      console.error(`[archive] Не удалось перенести канал ${channel.name} (${channel.id}) в архив:`, err);
    }
    if (pauseMs) await sleep(pauseMs);
  }

  // 2) Каналы, пролежавшие в архиве 30 дней, — удалить.
  for (const archive of archives) {
    for (const channel of children(archive.id).values()) {
      if (!isSessionChannel(channel) || channel.type !== ChannelType.GuildText) continue;
      if (getSession(channel.id)) continue;
      // Если о переносе нет записи (канал положили в архив вручную или до этой функции), считаем от «созданный + 7 дней».
      const since = archivedAt[channel.id] ?? channel.createdTimestamp + ARCHIVE_AFTER_MS;
      if (now - since < DELETE_AFTER_ARCHIVE_MS) continue;
      try {
        await channel.delete("Архив: срок хранения (30 дней) истёк");
        delete archivedAt[channel.id];
        saveArchivedAt();
        result.deleted++;
      } catch (err) {
        console.error(`[archive] Не удалось удалить канал ${channel.name} (${channel.id}):`, err);
      }
      if (pauseMs) await sleep(pauseMs);
    }
  }

  // 3) Записи о каналах, которых уже нет, не копим.
  let changed = false;
  for (const id of Object.keys(archivedAt)) {
    if (!guild.channels.cache.has(id) && !result.deleted) {
      // Каналы мог удалить кто-то вручную; чистим только когда в этом проходе мы сами ничего не удаляли, чтобы не гадать.
      delete archivedAt[id];
      changed = true;
    }
  }
  if (changed) saveArchivedAt();

  return result;
}

let sweeping = false;

async function sweep(client: Client): Promise<void> {
  const logsCategoryId = process.env.LOGS_CATEGORY_ID;
  if (!logsCategoryId || sweeping) return;
  sweeping = true;
  try {
    const category = await client.channels.fetch(logsCategoryId).catch(() => null);
    if (!category || category.type !== ChannelType.GuildCategory) return;
    const res = await sweepGuild(category.guild, logsCategoryId, Date.now());
    if (res.moved || res.deleted) console.log(`[archive] Перенесено в архив: ${res.moved}, удалено: ${res.deleted}.`);
    if (res.noRoom) console.warn("[archive] Во всех категориях-архивах нет места (50 каналов) — перенос отложен, освободите или добавьте категорию.");
  } catch (err) {
    console.error("[archive] Ошибка при проходе по каналам сессий:", err);
  } finally {
    sweeping = false;
  }
}

/** Запускает архивацию: через минуту после старта бота и потом раз в час. */
export function initChannelArchive(client: Client): void {
  client.once(Events.ClientReady, () => {
    setTimeout(() => void sweep(client), FIRST_SWEEP_DELAY_MS);
    setInterval(() => void sweep(client), SWEEP_INTERVAL_MS);
  });
}
