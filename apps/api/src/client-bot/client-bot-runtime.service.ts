import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Bot, Context, GrammyError, InputFile } from 'grammy';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { LoggerService } from '../common/logger.service';
import { TelegramService } from '../telegram/telegram.service';
import { BotAdminService } from '../telegram/bot-admin.service';
import { LeadMagnetService, type BotReply } from '../lead-magnet/lead-magnet.service';
import { parseClaimCallback } from '../lead-magnet/lead-magnet-content';
import {
  parseClickStartPayload,
  didUserBlockBot,
  didUserUnblockBot,
  classifyBotStartError,
  isRecoverableBotError,
  BOT_START_RETRY_DELAYS_SEC,
  BOT_TOKEN_UNREADABLE,
} from '@cleartg/shared';
import { BotStartEventStatus } from '@cleartg/database';

/**
 * Один грамYy Bot на кожне підключення клієнтського бота (блок 1.2 ТЗ) — окремо
 * від TelegramService (той адмінить канали). Дані з різних клієнтських ботів
 * ізольовані одне від одного через botConnectionId.
 */
export interface RichMessage {
  text: string;
  parseMode?: 'HTML';
  button?: { text: string; url: string };
  /** false — текст задовгий для підпису: спершу медіа, потім текст окремо. */
  fitsCaption: boolean;
  media?: { kind: 'photo' | 'document'; fileName: string; fileId?: string; data?: Buffer };
}

export class ClientBotNotRunningError extends Error {
  constructor(connectionId: string) {
    super(`Клієнтський бот ${connectionId} не запущений`);
  }
}

@Injectable()
export class ClientBotRuntimeService implements OnModuleInit, OnModuleDestroy {
  private bots = new Map<string, Bot>();
  /** Заплановані повторні спроби старту — скасовуються при зупинці. */
  private retries = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    private logger: LoggerService,
    private telegram: TelegramService,
    private botAdmin: BotAdminService,
    private leadMagnet: LeadMagnetService,
  ) {}

  async onModuleInit() {
    // Весь метод обгорнутий у try/catch навмисно: якщо БД ще не має потрібних
    // колонок/таблиць (наприклад, забули prisma db push перед рестартом) або
    // тимчасово недоступна — ця фіча просто не піднімається, а НЕ валить весь
    // застосунок при старті. Саме так впав прод: findMany() був поза catch.
    try {
      // Крім активних, піднімаємо й ботів, яких раніше вимкнула тимчасова помилка
      // 409 (перекриття процесів під час деплою), — вони не потребують дій клієнта.
      const candidates = await this.prisma.telegramBotConnection.findMany({
        where: { OR: [{ isActive: true }, { isActive: false, lastError: { contains: '409' } }] },
      });
      const connections = candidates.filter((c) => c.isActive || isRecoverableBotError(c.lastError));
      for (const connection of connections) {
        let token: string;
        try {
          token = this.crypto.decrypt(connection.tokenEnc);
        } catch (err) {
          await this.markTokenUnreadable(connection.id, err);
          continue;
        }
        try {
          await this.startBot(connection.id, token);
        } catch (err) {
          this.logger.error(
            `Не вдалося запустити клієнтський бот ${connection.id}: ${err instanceof Error ? err.message : err}`,
            'ClientBot',
          );
        }
      }
    } catch (err) {
      this.logger.error(
        `Не вдалося завантажити список клієнтських ботів (можлива причина: схема БД не оновлена — prisma db push): ${
          err instanceof Error ? err.message : err
        }`,
        'ClientBot',
      );
    }
  }

  async onModuleDestroy() {
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    for (const bot of this.bots.values()) {
      try {
        await bot.stop();
      } catch {
        /* ignore */
      }
    }
  }

  async startBot(connectionId: string, token: string, attempt = 0) {
    if (this.bots.has(connectionId)) return;
    this.clearRetry(connectionId);

    const bot = new Bot(token);

    bot.catch((err) => {
      this.logger.error(
        `Клієнтський бот ${connectionId} — помилка обробки update ${err.ctx.update.update_id}: ${
          err.error instanceof Error ? err.error.message : String(err.error)
        }`,
        'ClientBot',
      );
    });

    bot.command('start', async (ctx) => {
      await this.handleStart(connectionId, ctx);
    });

    // S4-02: кнопка «Отримати» під описом подарунка — як у спільному боті.
    bot.callbackQuery(/^lm_claim:/, async (ctx) => {
      await ctx.answerCallbackQuery().catch(() => undefined);
      const slug = parseClaimCallback(ctx.callbackQuery.data);
      const userId = String(ctx.from?.id ?? '');
      const workspaceId = await this.workspaceOf(connectionId);
      if (!slug || !userId || !workspaceId) return;
      const result = await this.leadMagnet.handleClaim(userId, slug, { workspaceId, botConnectionId: connectionId });
      await this.replyGift(connectionId, bot, ctx, result);
    });

    bot.command('stop', async (ctx) => {
      const userId = String(ctx.from?.id ?? '');
      const workspaceId = await this.workspaceOf(connectionId);
      await ctx.reply('Ви відписалися від повідомлень цього бота.');
      if (!userId || !workspaceId) return;
      await this.prisma.subscriberProfile.updateMany({
        where: { telegramUserId: userId, workspaceId },
        data: { botOptedOut: true },
      });
      // S4-10: розсилки цього бота більше не приходять.
      await this.prisma.botStartEvent.updateMany({
        where: { botConnectionId: connectionId, telegramUserId: userId },
        data: { optedOutAt: new Date() },
      });
    });

    bot.on('my_chat_member', async (ctx) => {
      await this.handleMyChatMember(connectionId, ctx);
    });

    this.bots.set(connectionId, bot);

    bot
      .start({
        allowed_updates: ['message', 'my_chat_member', 'callback_query'],
        onStart: () => {
          this.logger.log(`Клієнтський бот ${connectionId} запущено`, 'ClientBot');
          // Відновлення після тимчасової помилки — знімаємо позначку «відключено».
          void this.prisma.telegramBotConnection
            .updateMany({
              where: { id: connectionId, OR: [{ isActive: false }, { lastError: { not: null } }] },
              data: { isActive: true, lastError: null, lastErrorAt: null },
            })
            .catch(() => null);
        },
      })
      .catch((err) => this.handleStartFailure(connectionId, token, attempt, err));
  }

  /**
   * Раніше будь-яка помилка старту назавжди вимикала бота в спільній БД. Під час
   * деплою старий процес ще опитує Telegram, новий отримує 409 — і бот лишався
   * «відключеним» після кожного деплою. Тепер вимикаємо лише тоді, коли без
   * клієнта не обійтися (відкликаний токен, чужий webhook), решту повторюємо.
   */
  private async handleStartFailure(connectionId: string, token: string, attempt: number, err: unknown) {
    this.bots.delete(connectionId);
    const message = err instanceof Error ? err.message : String(err);
    const failure = classifyBotStartError(
      err instanceof GrammyError ? { code: err.error_code, description: err.description } : {},
    );
    const delay = BOT_START_RETRY_DELAYS_SEC[attempt];

    if (failure === 'retry' && delay !== undefined) {
      this.logger.warn(
        `Клієнтський бот ${connectionId} не стартував (${message}). Повтор через ${delay} с (спроба ${attempt + 1}/${BOT_START_RETRY_DELAYS_SEC.length}).`,
        'ClientBot',
      );
      this.retries.set(
        connectionId,
        setTimeout(() => {
          this.retries.delete(connectionId);
          void this.startBot(connectionId, token, attempt + 1);
        }, delay * 1000),
      );
      return;
    }

    this.logger.error(`Клієнтський бот ${connectionId} не зміг стартувати: ${message}`, 'ClientBot');
    try {
      const updated = await this.prisma.telegramBotConnection.update({
        where: { id: connectionId },
        data: { isActive: false, lastError: message, lastErrorAt: new Date() },
      });
      await this.notifyDisconnected(updated.workspaceId, updated.botUsername);
    } catch (dbErr) {
      this.logger.error(
        `Не вдалося позначити клієнтського бота ${connectionId} відключеним: ${dbErr instanceof Error ? dbErr.message : dbErr}`,
        'ClientBot',
      );
    }
  }

  /**
   * Токен не розшифровується (зашифрований старим ENCRYPTION_KEY). Раніше бот
   * лишався «активним» у БД — і повторне підключення тим самим токеном
   * відхилялось як «уже підключений». Тепер вимикаємо з поясненням, щоб клієнт
   * міг просто ввести токен заново; історія стартів при цьому зберігається.
   */
  private async markTokenUnreadable(connectionId: string, err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    this.logger.error(
      `Клієнтський бот ${connectionId}: токен не розшифровується (${reason}) — потрібно перепідключити токен в інтерфейсі.`,
      'ClientBot',
    );
    try {
      const updated = await this.prisma.telegramBotConnection.update({
        where: { id: connectionId },
        data: {
          isActive: false,
          lastError: `${BOT_TOKEN_UNREADABLE}: токен збережено іншим ключем шифрування (${reason})`,
          lastErrorAt: new Date(),
        },
      });
      await this.notifyDisconnected(updated.workspaceId, updated.botUsername);
    } catch (dbErr) {
      this.logger.error(
        `Не вдалося позначити бота ${connectionId}: ${dbErr instanceof Error ? dbErr.message : dbErr}`,
        'ClientBot',
      );
    }
  }

  private clearRetry(connectionId: string) {
    const timer = this.retries.get(connectionId);
    if (timer) clearTimeout(timer);
    this.retries.delete(connectionId);
  }

  async stopBot(connectionId: string) {
    this.clearRetry(connectionId);
    const bot = this.bots.get(connectionId);
    if (!bot) return;
    try {
      await bot.stop();
    } catch {
      /* ignore */
    }
    this.bots.delete(connectionId);
  }

  /**
   * Поллінг клієнтського бота обірвався фатально (найчастіше 401 — токен
   * відкликано через @BotFather). DB вже помічена isActive:false в місці
   * виклику; тут лише активно попереджаємо власника, а не чекаємо, поки
   * він сам зайде на сторінку «Свій бот» і побачить червоний бейдж.
   */
  private async notifyDisconnected(workspaceId: string, botUsername: string) {
    const mainBot = this.telegram.getBot();
    if (!mainBot) return;
    try {
      await this.botAdmin.notifyClientBotDisconnected(workspaceId, botUsername, mainBot);
    } catch (err) {
      this.logger.error(
        `Не вдалося сповістити про відключення клієнтського бота @${botUsername}: ${
          err instanceof Error ? err.message : err
        }`,
        'ClientBot',
      );
    }
  }

  private async handleStart(connectionId: string, ctx: Context) {
    const telegramUserId = String(ctx.from?.id ?? '');
    if (!telegramUserId) return;

    const connection = await this.prisma.telegramBotConnection.findUnique({
      where: { id: connectionId },
    });
    if (!connection) return;

    const payload = String(ctx.match ?? '');

    // S4-02: /start lm_<slug> — подарунок цього кабінету.
    if (payload.startsWith('lm_')) {
      const bot = this.bots.get(connectionId);
      // S4-07: людина сама натиснула «Старт» — їй можна писати розсилки цього бота.
      await this.rememberStart(connectionId, connection.workspaceId, telegramUserId, ctx.from?.username, null, true);
      const result = await this.leadMagnet.handleStart(telegramUserId, payload.slice(3), {
        workspaceId: connection.workspaceId,
      });
      if (bot) await this.replyGift(connectionId, bot, ctx, result);
      return;
    }

    const clickId = parseClickStartPayload(payload);

    let validClickEventId: string | null = null;
    if (clickId) {
      const click = await this.prisma.clickEvent.findFirst({
        where: { id: clickId, workspaceId: connection.workspaceId },
      });
      if (click) validClickEventId = click.id;
    }

    await this.rememberStart(connectionId, connection.workspaceId, telegramUserId, ctx.from?.username, validClickEventId, false);

    await ctx.reply('Дякуємо! Заявку прийнято, з вами зв\'яжуться найближчим часом.');
  }

  /**
   * Один рядок на пару (бот, людина). Повторний /start не створює другий перехід
   * і не перезаписує clickEventId (перше джерело лишається), але знімає
   * блокування й відписку: людина знову сама почала діалог.
   * Хто вперше прийшов по подарунок, а потім за посиланням, — стає переходом
   * за посиланням (viaGift = false).
   */
  private async rememberStart(
    connectionId: string,
    workspaceId: string,
    telegramUserId: string,
    username: string | undefined,
    clickEventId: string | null,
    viaGift: boolean,
  ) {
    const existing = await this.prisma.botStartEvent.findUnique({
      where: { botConnectionId_telegramUserId: { botConnectionId: connectionId, telegramUserId } },
    });
    if (existing) {
      await this.prisma.botStartEvent.update({
        where: { id: existing.id },
        data: {
          status: BotStartEventStatus.ACTIVE,
          optedOutAt: null,
          ...(!viaGift && existing.viaGift ? { viaGift: false, clickEventId: existing.clickEventId ?? clickEventId } : {}),
        },
      });
      return;
    }
    await this.prisma.botStartEvent.create({
      data: {
        workspaceId,
        botConnectionId: connectionId,
        clickEventId,
        telegramUserId,
        telegramUsername: username,
        status: BotStartEventStatus.ACTIVE,
        viaGift,
      },
    });
  }

  /** S4-07: розсилка йде лише через запущеного бота клієнта. */
  isRunning(connectionId: string): boolean {
    return this.bots.has(connectionId);
  }

  async sendText(connectionId: string, chatId: string, text: string): Promise<void> {
    const bot = this.bots.get(connectionId);
    if (!bot) throw new ClientBotNotRunningError(connectionId);
    await bot.api.sendMessage(chatId, text);
  }

  /**
   * Розсилка з розміткою, кнопкою і картинкою/файлом. Повертає file_id, який
   * Telegram видав цьому боту для медіа, — наступним людям шлемо вже за ним.
   */
  async sendRich(connectionId: string, chatId: string, m: RichMessage): Promise<string | null> {
    const bot = this.bots.get(connectionId);
    if (!bot) throw new ClientBotNotRunningError(connectionId);
    const extra = {
      ...(m.parseMode ? { parse_mode: m.parseMode } : {}),
      ...(m.button ? { reply_markup: { inline_keyboard: [[{ text: m.button.text, url: m.button.url }]] } } : {}),
    };
    if (!m.media) {
      await bot.api.sendMessage(chatId, m.text, extra);
      return null;
    }
    const input = m.media.fileId ?? new InputFile(m.media.data!, m.media.fileName);
    const withCaption = m.fitsCaption;
    const mediaExtra = withCaption ? { caption: m.text, ...extra } : {};
    let fileId: string | null;
    if (m.media.kind === 'photo') {
      const message = await bot.api.sendPhoto(chatId, input, mediaExtra);
      fileId = message.photo?.[message.photo.length - 1]?.file_id ?? null;
    } else {
      const message = await bot.api.sendDocument(chatId, input, mediaExtra);
      fileId = message.document?.file_id ?? null;
    }
    if (!withCaption) await bot.api.sendMessage(chatId, m.text, extra);
    return fileId;
  }

  private async workspaceOf(connectionId: string): Promise<string | null> {
    const connection = await this.prisma.telegramBotConnection.findUnique({
      where: { id: connectionId },
      select: { workspaceId: true },
    });
    return connection?.workspaceId ?? null;
  }

  /** Текст подарунка, а за ним файл — через цього ж бота (file_id у кожного бота свої). */
  private async replyGift(connectionId: string, bot: Bot, ctx: Context, result: BotReply) {
    await ctx.reply(result.text, result.keyboard ? { reply_markup: { inline_keyboard: result.keyboard } } : undefined);
    if (!result.fileGiftId || !ctx.chat) return;
    const chatId = ctx.chat.id;
    try {
      await this.leadMagnet.sendGiftFile(chatId, result.fileGiftId, {
        botKey: connectionId,
        send: async (to, file) => {
          const input = 'fileId' in file ? file.fileId : new InputFile(file.data, file.fileName);
          const message = await bot.api.sendDocument(to, input);
          return message.document?.file_id ?? null;
        },
      });
    } catch (err) {
      this.logger.error(`Клієнтський бот ${connectionId}: файл подарунка не надіслано: ${String(err)}`, undefined, 'ClientBot');
      await ctx.reply('Не вдалося надіслати файл. Натисніть «Отримати» ще раз трохи пізніше.').catch(() => undefined);
    }
  }

  private async handleMyChatMember(connectionId: string, ctx: Context) {
    const myChatMember = ctx.myChatMember;
    if (!myChatMember || myChatMember.chat.type !== 'private') return;

    const oldStatus = myChatMember.old_chat_member.status;
    const newStatus = myChatMember.new_chat_member.status;
    const telegramUserId = String(myChatMember.chat.id);

    if (didUserBlockBot({ oldStatus, newStatus })) {
      await this.prisma.botStartEvent.updateMany({
        where: { botConnectionId: connectionId, telegramUserId },
        data: { status: BotStartEventStatus.BLOCKED },
      });
    } else if (didUserUnblockBot({ oldStatus, newStatus })) {
      await this.prisma.botStartEvent.updateMany({
        where: { botConnectionId: connectionId, telegramUserId },
        data: { status: BotStartEventStatus.ACTIVE },
      });
    }
  }
}
