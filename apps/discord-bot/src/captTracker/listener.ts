// ===================== SOURCE CHANNEL LISTENER =====================
//
// Один капт — два сообщения от ретранслятора:
//   1. В начале («Оригинал:»): Атака/Защита, номер забива, квадрат. По нему считаются счётчики и публикуется наше сообщение.
//   2. В конце («Изменено:»): то же самое плюс «Результат: Победа X» и «Статистика: [Кликабельно](ссылка)».
//      Счётчики оно НЕ меняет: бот только дописывает в уже опубликованное сообщение победителя и делает номер забива
//      ссылкой на статистику (на всех серверах-получателях).
// Если ретранслятор вместо второго сообщения правит первое (MessageUpdate), итог берётся оттуда так же.

import { Events, type Client, type Message, type PartialMessage } from "discord.js";
import { MAIN_GUILD_ID } from "./config.js";
import { dayKeyFromDateTime, extractFullText, parseCaptMessage, parseCaptResult, type ParsedCaptMessage } from "./parser.js";
import { publishCapt, refreshCaptMessages } from "./mirror.js";
import { findAnyRecordByCaptNumber, getRecord, getSourceChannelId, recordCapt, setCaptResult, type CaptRecord } from "./store.js";

/** Записывает итог в запись капта и обновляет сообщения на всех серверах. Ничего не меняет, если итог уже записан. */
async function applyResult(client: Client, record: CaptRecord, parsed: ParsedCaptMessage): Promise<void> {
  const info = parseCaptResult(parsed);
  if (!info) return;
  const updated = setCaptResult(record.id, { result: info.result, winner: info.winner, statsUrl: info.statsUrl });
  if (!updated) return;
  await refreshCaptMessages(client, updated);
}

export function registerCaptListener(client: Client): void {
  client.on(Events.MessageCreate, async (message: Message) => {
    if (message.guildId !== MAIN_GUILD_ID || message.channelId !== getSourceChannelId()) return;

    const text = extractFullText(message);
    const parsed = parseCaptMessage(text);
    // Всё без Атака/Защита — не отчёт о капте (посторонние сообщения в канале).
    if (!parsed) return;

    const dayKey = dayKeyFromDateTime(parsed.dateTime, message.createdAt);

    // Этот капт уже записан (в том числе отменённый кнопкой — иначе его второе сообщение посчиталось бы заново).
    // Новым каптом это не считается; если в сообщении есть результат — дописываем его в наше сообщение.
    const existing = parsed.captNumber ? findAnyRecordByCaptNumber(dayKey, parsed.captNumber) : undefined;
    if (existing) {
      try {
        await applyResult(client, existing, parsed);
      } catch (err) {
        console.error("[captTracker] Не удалось дописать результат капта:", err);
      }
      return;
    }

    try {
      const record = recordCapt(message.id, dayKey, parsed.attacker, parsed.defender, parsed.captNumber, parsed.fields["Квадрат"] ?? null);
      // Если бот пропустил первое сообщение и увидел сразу итоговое, результат сразу публикуется в сообщении.
      const result = parseCaptResult(parsed);
      if (result) setCaptResult(record.id, { result: result.result, winner: result.winner, statsUrl: result.statsUrl });
      await publishCapt(client, record.id, parsed.attacker, parsed.defender, dayKey, record.captNumber, record.square ?? null, result);
    } catch (err) {
      console.error("[captTracker] Не удалось обработать новый забив:", err);
    }
  });

  // Ретранслятор может не присылать второе сообщение, а править первое: итог берём из правки.
  client.on(Events.MessageUpdate, async (_old, updated: Message | PartialMessage) => {
    try {
      if (updated.guildId !== MAIN_GUILD_ID || updated.channelId !== getSourceChannelId()) return;
      const message = updated.partial ? await updated.fetch() : updated;
      const parsed = parseCaptMessage(extractFullText(message));
      if (!parsed || !parseCaptResult(parsed)) return;
      const dayKey = dayKeyFromDateTime(parsed.dateTime, message.createdAt);
      const record = getRecord(message.id) ?? (parsed.captNumber ? findAnyRecordByCaptNumber(dayKey, parsed.captNumber) : undefined);
      if (!record) return; // правка чужого или неизвестного сообщения — счётчики из правок не меняем
      await applyResult(client, record, parsed);
    } catch (err) {
      console.error("[captTracker] Не удалось обработать правку сообщения о капте:", err);
    }
  });
}
