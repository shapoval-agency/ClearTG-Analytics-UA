import { Processor, WorkerHost } from '@nestjs/bullmq';
import { DelayedError, Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { LoggerService } from '../common/logger.service';
import { ClientBotNotRunningError, ClientBotRuntimeService, type RichMessage } from '../client-bot/client-bot-runtime.service';
import { MAILING_QUEUE, MailingService } from './mailing.service';
import {
  MAILING_CANCEL_CHECK_EVERY,
  MAILING_SEND_INTERVAL_MS,
  buildMailingMessage,
  classifySendError,
  mailingMediaKind,
  type MailingMessage,
} from './mailing-content';

/** Заплановану розсилку, якій заважає інша розсилка цього бота, пробуємо знову через хвилину. */
const BUSY_RETRY_MS = 60_000;

type MediaState = { id: string; kind: 'photo' | 'document'; fileName: string; fileId?: string; data?: Buffer };

const BATCH = 200;
/** Скільки разів поспіль чекати після 429 для однієї людини, перш ніж здатися. */
const MAX_RETRIES_PER_RECIPIENT = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * S4-07/S4-09: відправка розсилки по одному повідомленню з власним інтервалом.
 * Після перезапуску сервера BullMQ підхоплює завдання знову — продовжуємо з
 * тих, кому ще не надсилали (status PENDING), без повторів.
 */
// Кілька розсилок різних ботів ідуть паралельно; ліміт швидкості — на кожного бота окремо.
@Processor(MAILING_QUEUE, { concurrency: 5 })
export class MailingProcessor extends WorkerHost {
  /** Тести підміняють паузу, щоб не чекати. */
  wait: (ms: number) => Promise<unknown> = sleep;

  constructor(
    private prisma: PrismaService,
    private runtime: ClientBotRuntimeService,
    private logger: LoggerService,
    private mailings: MailingService,
  ) {
    super();
  }

  async process(job: Job<{ mailingId: string }>, token?: string) {
    let mailing = await this.prisma.botMailing.findUnique({ where: { id: job.data.mailingId } });
    if (!mailing) return;

    if (mailing.status === 'SCHEDULED') {
      const due = mailing.scheduledAt?.getTime() ?? 0;
      if (due > Date.now() + 1000) return this.later(job, token, due);
      const started = await this.mailings.startScheduled(mailing.id);
      if (started === 'busy') return this.later(job, token, Date.now() + BUSY_RETRY_MS);
      if (started !== 'started') return;
      mailing = await this.prisma.botMailing.findUnique({ where: { id: mailing.id } });
      if (!mailing) return;
    }
    if (mailing.status !== 'SENDING') return;

    const message = buildMailingMessage(mailing);
    const media = await this.loadMedia(mailing.mediaId, mailing.botConnectionId);
    let sinceCheck = 0;

    for (;;) {
      const batch = await this.prisma.botMailingRecipient.findMany({
        where: { mailingId: mailing.id, status: 'PENDING' },
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      if (batch.length === 0) break;

      for (const recipient of batch) {
        if (++sinceCheck >= MAILING_CANCEL_CHECK_EVERY) {
          sinceCheck = 0;
          if (await this.isCancelled(mailing.id)) return;
        }
        const stop = await this.deliver(mailing, recipient, message, media);
        if (stop) return;
        await this.wait(MAILING_SEND_INTERVAL_MS);
      }
    }

    await this.prisma.botMailing.updateMany({
      where: { id: mailing.id, status: 'SENDING' },
      data: { status: 'SENT', finishedAt: new Date() },
    });
  }

  /** Повертає завдання в чергу на пізніше (BullMQ: moveToDelayed + DelayedError). */
  private async later(job: Job, token: string | undefined, at: number): Promise<never> {
    await job.moveToDelayed(at, token);
    throw new DelayedError();
  }

  /** Медіа без байтів, якщо цей бот уже має file_id; інакше з байтами для першого надсилання. */
  private async loadMedia(mediaId: string | null, botConnectionId: string): Promise<MediaState | null> {
    if (!mediaId) return null;
    const meta = await this.prisma.botMailingMedia.findUnique({
      where: { id: mediaId },
      select: { id: true, fileName: true, mimeType: true, sizeBytes: true, telegramFileId: true, telegramFileBot: true },
    });
    if (!meta) return null;
    const state: MediaState = { id: meta.id, kind: mailingMediaKind(meta.mimeType, meta.sizeBytes), fileName: meta.fileName };
    if (meta.telegramFileId && meta.telegramFileBot === botConnectionId) {
      state.fileId = meta.telegramFileId;
    } else {
      const row = await this.prisma.botMailingMedia.findUnique({ where: { id: mediaId }, select: { data: true } });
      state.data = row ? Buffer.from(row.data) : undefined;
    }
    return state;
  }

  private async send(botConnectionId: string, chatId: string, message: MailingMessage, media: MediaState | null) {
    const rich: RichMessage = {
      ...message,
      ...(media ? { media: { kind: media.kind, fileName: media.fileName, fileId: media.fileId, data: media.data } } : {}),
    };
    const fileId = await this.runtime.sendRich(botConnectionId, chatId, rich);
    if (media && fileId && !media.fileId) {
      media.fileId = fileId;
      media.data = undefined;
      await this.prisma.botMailingMedia
        .update({ where: { id: media.id }, data: { telegramFileId: fileId, telegramFileBot: botConnectionId } })
        .catch(() => undefined);
    }
  }

  private async isCancelled(mailingId: string) {
    const row = await this.prisma.botMailing.findUnique({ where: { id: mailingId }, select: { status: true } });
    return row?.status !== 'SENDING';
  }

  /** true — розсилку треба зупинити (бот перестав працювати). */
  private async deliver(
    mailing: { id: string; botConnectionId: string },
    recipient: { id: string; telegramUserId: string },
    message: MailingMessage,
    media: MediaState | null,
  ): Promise<boolean> {
    for (let attempt = 0; attempt <= MAX_RETRIES_PER_RECIPIENT; attempt++) {
      try {
        await this.send(mailing.botConnectionId, recipient.telegramUserId, message, media);
        await this.mark(mailing.id, recipient.id, 'SENT', null, 'sentCount');
        return false;
      } catch (err) {
        if (err instanceof ClientBotNotRunningError) {
          await this.prisma.botMailing.update({
            where: { id: mailing.id },
            data: {
              status: 'FAILED',
              finishedAt: new Date(),
              error: 'Бот перестав працювати під час розсилки — перепідключіть його і запустіть розсилку для решти',
            },
          });
          return true;
        }
        const outcome = classifySendError(err);
        if (outcome.kind === 'retry' && attempt < MAX_RETRIES_PER_RECIPIENT) {
          this.logger.warn(`Розсилка ${mailing.id}: Telegram просить почекати ${outcome.afterSec} с`, 'Mailing');
          await this.wait(outcome.afterSec * 1000);
          continue;
        }
        if (outcome.kind === 'blocked') {
          await this.mark(mailing.id, recipient.id, 'BLOCKED', outcome.error, 'blockedCount');
          // Більше не пишемо цій людині, поки вона сама не розблокує бота.
          await this.prisma.botStartEvent.updateMany({
            where: { botConnectionId: mailing.botConnectionId, telegramUserId: recipient.telegramUserId },
            data: { status: 'BLOCKED' },
          });
          return false;
        }
        const error = outcome.kind === 'failed' ? outcome.error : 'Telegram не прийняв повідомлення після кількох спроб';
        await this.mark(mailing.id, recipient.id, 'FAILED', error, 'failedCount');
        return false;
      }
    }
    return false;
  }

  private async mark(
    mailingId: string,
    recipientId: string,
    status: 'SENT' | 'FAILED' | 'BLOCKED',
    error: string | null,
    counter: 'sentCount' | 'failedCount' | 'blockedCount',
  ) {
    await this.prisma.$transaction([
      this.prisma.botMailingRecipient.update({
        where: { id: recipientId },
        data: { status, error, ...(status === 'SENT' ? { sentAt: new Date() } : {}) },
      }),
      this.prisma.botMailing.update({ where: { id: mailingId }, data: { [counter]: { increment: 1 } } }),
    ]);
  }
}
