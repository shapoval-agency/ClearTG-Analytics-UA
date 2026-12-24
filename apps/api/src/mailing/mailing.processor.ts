import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { LoggerService } from '../common/logger.service';
import { ClientBotNotRunningError, ClientBotRuntimeService } from '../client-bot/client-bot-runtime.service';
import { MAILING_QUEUE } from './mailing.service';
import {
  MAILING_CANCEL_CHECK_EVERY,
  MAILING_SEND_INTERVAL_MS,
  buildMailingText,
  classifySendError,
} from './mailing-content';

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
  ) {
    super();
  }

  async process(job: Job<{ mailingId: string }>) {
    const mailing = await this.prisma.botMailing.findUnique({ where: { id: job.data.mailingId } });
    if (!mailing || mailing.status !== 'SENDING') return;
    const text = buildMailingText(mailing.content, mailing.withUnsubscribe);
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
        const stop = await this.deliver(mailing, recipient, text);
        if (stop) return;
        await this.wait(MAILING_SEND_INTERVAL_MS);
      }
    }

    await this.prisma.botMailing.updateMany({
      where: { id: mailing.id, status: 'SENDING' },
      data: { status: 'SENT', finishedAt: new Date() },
    });
  }

  private async isCancelled(mailingId: string) {
    const row = await this.prisma.botMailing.findUnique({ where: { id: mailingId }, select: { status: true } });
    return row?.status !== 'SENDING';
  }

  /** true — розсилку треба зупинити (бот перестав працювати). */
  private async deliver(
    mailing: { id: string; botConnectionId: string },
    recipient: { id: string; telegramUserId: string },
    text: string,
  ): Promise<boolean> {
    for (let attempt = 0; attempt <= MAX_RETRIES_PER_RECIPIENT; attempt++) {
      try {
        await this.runtime.sendText(mailing.botConnectionId, recipient.telegramUserId, text);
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
