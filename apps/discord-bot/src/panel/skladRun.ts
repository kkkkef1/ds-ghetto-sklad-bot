// Ручные проверки склада из панели. Логика та же, что у /sklad → «Проверить сейчас»|run|date, но работает от кнопок и окон:
// результат приходит новым скрытым сообщением, сама панель остаётся на месте.

import type { ButtonInteraction, ModalSubmitInteraction } from "discord.js";
import { ClientIO } from "../warehouse/discordIO.js";
import { describePeriod, lastCompletedPeriod, type Period } from "../warehouse/periods.js";
import { isRunning, runCheck, summarize } from "../warehouse/runner.js";
import { ownerId, postToChannel } from "../warehouse/scheduler.js";
import { FORCE_MAX_HOURS, FORCE_MIN_MS } from "../warehouse/skladView.js";
import { getSettings, markCheckedUntil, setLastRunSummary } from "../warehouse/store.js";

export type RunInteraction = ButtonInteraction | ModalSubmitInteraction;

/** Токен ответа живёт 15 минут, а вход на сайт может ждать код дольше — тогда ответ просто не дойдёт, это не ошибка. */
export async function safeFollowUp(i: RunInteraction, options: Parameters<RunInteraction["followUp"]>[0]): Promise<void> {
  try {
    await i.followUp(options);
  } catch (err) {
    console.warn("[panel:sklad] Не удалось отправить ответ о проверке (токен истёк?):", err instanceof Error ? err.message : err);
  }
}

async function preflight(i: RunInteraction, post: boolean): Promise<string | null> {
  const owner = ownerId();
  if (!owner) {
    await i.reply({ content: "Не задан WH_OWNER_ID в .env — боту некуда присылать запрос кода входа.", ephemeral: true });
    return null;
  }
  if (isRunning()) {
    await i.reply({ content: "Проверка уже выполняется. Подождите окончания.", ephemeral: true });
    return null;
  }
  if (post && !getSettings().channelId) {
    await i.reply({ content: "Канал отчётов не задан. Задайте его в «Канал и расписание» или выберите результат «только мне».", ephemeral: true });
    return null;
  }
  return owner;
}

/** С момента последней проверки до сейчас. При отправке в канал проверка засчитывается. */
export async function runForce(i: RunInteraction, post: boolean): Promise<void> {
  const owner = await preflight(i, post);
  if (!owner) return;

  const now = Date.now();
  const settings = getSettings();
  const notes: string[] = [];
  let startMs = settings.lastCheckedUntilMs ?? lastCompletedPeriod(now).startMs;
  if (settings.lastCheckedUntilMs === null) notes.push("Сохранённой предыдущей проверки нет — беру с начала последнего закончившегося периода.");
  const capMs = FORCE_MAX_HOURS * 3_600_000;
  if (now - startMs > capMs) {
    startMs = now - capMs;
    notes.push(`С последней проверки прошло больше ${FORCE_MAX_HOURS} ч — беру только последние ${FORCE_MAX_HOURS} ч (более раннее — через «За последние N часов»).`);
  }
  if (now - startMs < FORCE_MIN_MS) {
    await i.reply({ content: "С последней проверки прошло меньше 2 минут — проверять пока нечего.", ephemeral: true });
    return;
  }
  const period: Period = { key: `force-${now}`, startMs, endMs: now };

  await i.deferReply({ ephemeral: true });
  await i.editReply(
    [`Запускаю принудительную проверку за ${describePeriod(period)}. Если сайт попросит код Google Authenticator, бот напишет владельцу в личку.`, ...notes]
      .join("\n")
      .slice(0, 1990)
  );

  try {
    const result = await runCheck(period, new ClientIO(i.client, owner));
    const summary = summarize(result);
    if (post) {
      const delivered = result.messages.length ? await postToChannel(i.client, result.messages) : true;
      if (result.ok && delivered) markCheckedUntil(now);
      setLastRunSummary({ at: Date.now(), period: period.key, ok: result.ok, text: summary });
      const tail = !delivered
        ? "Не удалось отправить в канал: проверьте канал отчётов. Проверка не зачтена."
        : !result.ok
          ? "Часть фракций прочитать не удалось — проверка не зачтена, повторите."
          : result.messages.length
            ? "Отчёты отправлены в канал. Проверка зачтена."
            : "Подозрительных нет — в канал ничего не отправлено. Проверка зачтена.";
      await safeFollowUp(i, { content: `${summary}\n${tail}`.slice(0, 1990), ephemeral: true });
    } else {
      await safeFollowUp(i, { content: `${summary}\nПоказано только вам, проверка не зачтена.`.slice(0, 1990), ephemeral: true });
      for (const message of result.messages.slice(0, 5)) await safeFollowUp(i, { content: message, ephemeral: true, allowedMentions: { parse: [] } });
      if (!result.messages.length) await safeFollowUp(i, { content: "Подозрительных нет.", ephemeral: true });
    }
  } catch (err) {
    await safeFollowUp(i, { content: `Проверка не удалась: ${err instanceof Error ? err.message : String(err)}`.slice(0, 1990), ephemeral: true });
  }
}

/** Проверка за произвольный период. Точку «проверено до» не двигает. */
export async function runManual(
  i: RunInteraction,
  period: Period,
  post: boolean,
  extra: { onlyFactions?: string[]; notes?: string[] } = {}
): Promise<void> {
  const owner = await preflight(i, post);
  if (!owner) return;

  await i.deferReply({ ephemeral: true });
  await i.editReply(
    [`Запускаю проверку за ${describePeriod(period)}. Если сайт попросит код Google Authenticator, бот напишет владельцу в личку.`, ...(extra.notes ?? [])]
      .join("\n")
      .slice(0, 1990)
  );

  try {
    const result = await runCheck(period, new ClientIO(i.client, owner), { onlyFactions: extra.onlyFactions });
    const summary = summarize(result);
    if (post) {
      const delivered = result.messages.length ? await postToChannel(i.client, result.messages) : true;
      await safeFollowUp(i, {
        content: `${summary}\n${
          result.messages.length ? (delivered ? "Отчёты отправлены в канал." : "Не удалось отправить в канал: проверьте канал отчётов.") : "Подозрительных нет — в канал ничего не отправлено."
        }`.slice(0, 1990),
        ephemeral: true,
      });
    } else {
      await safeFollowUp(i, { content: summary.slice(0, 1990), ephemeral: true });
      for (const message of result.messages.slice(0, 5)) await safeFollowUp(i, { content: message, ephemeral: true, allowedMentions: { parse: [] } });
      if (result.messages.length > 5) {
        await safeFollowUp(i, { content: `Показано 5 сообщений из ${result.messages.length}. Остальное — с результатом «в канал отчётов».`, ephemeral: true });
      }
      if (!result.messages.length) await safeFollowUp(i, { content: "Подозрительных нет.", ephemeral: true });
    }
  } catch (err) {
    await safeFollowUp(i, { content: `Проверка не удалась: ${err instanceof Error ? err.message : String(err)}`.slice(0, 1990), ephemeral: true });
  }
}
