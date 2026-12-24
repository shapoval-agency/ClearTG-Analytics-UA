import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { LoggerService } from '../common/logger.service';
import { TelegramService } from '../telegram/telegram.service';
import { ClientBotNotRunningError, ClientBotRuntimeService } from '../client-bot/client-bot-runtime.service';
import { classifySendError } from '../mailing/mailing-content';
import { SERIES_BATCH, SERIES_SEND_INTERVAL_MS, nextStepAt, seriesPlan, seriesStopReason } from './series-content';

export const SERIES_QUEUE = 'gift-series';
/** Бот не працює або Telegram просить почекати — глянемо ще раз за 5 хв. */
const RETRY_LATER_MS = 5 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Раз на хвилину планувальник надсилає кроки, час яких настав. */
@Injectable()
export class SeriesScheduler implements OnModuleInit {
  constructor(@InjectQueue(SERIES_QUEUE) private queue: Queue) {}

  async onModuleInit() {
    try {
      await this.queue.add('tick', {}, {
        repeat: { pattern: '* * * * *' },
        jobId: 'gift-series-minutely',
        removeOnComplete: 10,
        removeOnFail: 10,
      });
    } catch {
      /* Redis недоступний — серії не підуть, решта застосунку працює */
    }
  }
}

type Enrollment = {
  id: string;
  botConnectionId: string;
  telegramUserId: string;
  startedAt: Date;
  deliveries: Array<{ stepId: string }>;
  leadMagnet: {
    channel: { telegramChatId: string };
    seriesSteps: Array<{ id: string; delayMinutes: number; updatedAt: Date; content: string }>;
  };
};

@Processor(SERIES_QUEUE)
export class SeriesProcessor extends WorkerHost {
  /** Тести підміняють паузу, щоб не чекати. */
  wait: (ms: number) => Promise<unknown> = sleep;

  constructor(
    private prisma: PrismaService,
    private runtime: ClientBotRuntimeService,
    private telegram: TelegramService,
    private logger: LoggerService,
  ) {
    super();
  }

  async process(_job: Job) {
    const now = new Date();
    // Вимкнений подарунок — серія на паузі, не зупинена.
    const enrollments = (await this.prisma.giftSeriesEnrollment.findMany({
      where: { status: 'ACTIVE', nextCheckAt: { lte: now }, leadMagnet: { isActive: true } },
      orderBy: { nextCheckAt: 'asc' },
      take: SERIES_BATCH,
      include: {
        deliveries: { select: { stepId: true } },
        leadMagnet: {
          select: {
            channel: { select: { telegramChatId: true } },
            seriesSteps: { select: { id: true, delayMinutes: true, updatedAt: true, content: true } },
          },
        },
      },
    })) as Enrollment[];

    for (const enrollment of enrollments) {
      const throttled = await this.handle(enrollment, now);
      // Telegram просить почекати — решту людей цього проходу не чіпаємо.
      if (throttled) break;
    }
  }

  /** true — Telegram попросив почекати. */
  private async handle(e: Enrollment, now: Date): Promise<boolean> {
    const steps = e.leadMagnet.seriesSteps;
    const delivered = new Set(e.deliveries.map((d) => d.stepId));
    const plan = seriesPlan(e.startedAt, steps, delivered, now);

    if (plan.finished) {
      await this.prisma.giftSeriesEnrollment.update({
        where: { id: e.id },
        data: { status: 'DONE', finishedAt: now },
      });
      return false;
    }
    if (plan.due.length === 0) return this.scheduleNext(e, steps, delivered, now);

    if (!this.runtime.isRunning(e.botConnectionId)) return this.later(e.id, now);

    const [botStart, memberStatus] = await Promise.all([
      this.prisma.botStartEvent.findUnique({
        where: { botConnectionId_telegramUserId: { botConnectionId: e.botConnectionId, telegramUserId: e.telegramUserId } },
        select: { status: true, optedOutAt: true },
      }),
      this.telegram.getMemberStatus(e.leadMagnet.channel.telegramChatId, e.telegramUserId),
    ]);
    const reason = seriesStopReason({ botStart, memberStatus });
    if (reason) {
      await this.stop(e.id, reason, now);
      return false;
    }

    for (const step of plan.due) {
      try {
        await this.runtime.sendText(e.botConnectionId, e.telegramUserId, step.content);
        await this.record(e.id, step.id, 'SENT', null);
        delivered.add(step.id);
      } catch (err) {
        if (err instanceof ClientBotNotRunningError) return this.later(e.id, now);
        const outcome = classifySendError(err);
        if (outcome.kind === 'retry') {
          this.logger.warn(`Серія ${e.id}: Telegram просить почекати ${outcome.afterSec} с`, 'GiftSeries');
          await this.later(e.id, now);
          return true;
        }
        if (outcome.kind === 'blocked') {
          await this.record(e.id, step.id, 'BLOCKED', outcome.error);
          await this.prisma.botStartEvent.updateMany({
            where: { botConnectionId: e.botConnectionId, telegramUserId: e.telegramUserId },
            data: { status: 'BLOCKED' },
          });
          await this.stop(e.id, 'blocked_bot', now);
          return false;
        }
        // Інша помилка: крок не повторюємо, щоб не засипати людину дублями.
        await this.record(e.id, step.id, 'FAILED', outcome.error);
        delivered.add(step.id);
      }
      await this.wait(SERIES_SEND_INTERVAL_MS);
    }
    return this.scheduleNext(e, steps, delivered, now);
  }

  private async scheduleNext(e: Enrollment, steps: Enrollment['leadMagnet']['seriesSteps'], delivered: Set<string>, now: Date) {
    const next = nextStepAt(e.startedAt, steps, delivered, now);
    await this.prisma.giftSeriesEnrollment.update({
      where: { id: e.id },
      // Нічого попереду — наступний прохід позначить серію завершеною.
      data: { nextCheckAt: next ?? now },
    });
    return false;
  }

  private async later(id: string, now: Date) {
    await this.prisma.giftSeriesEnrollment.update({
      where: { id },
      data: { nextCheckAt: new Date(now.getTime() + RETRY_LATER_MS) },
    });
    return false;
  }

  private stop(id: string, reason: string, now: Date) {
    return this.prisma.giftSeriesEnrollment.update({
      where: { id },
      data: { status: 'STOPPED', stopReason: reason, finishedAt: now },
    });
  }

  private record(enrollmentId: string, stepId: string, status: 'SENT' | 'FAILED' | 'BLOCKED', error: string | null) {
    return this.prisma.giftSeriesDelivery.upsert({
      where: { enrollmentId_stepId: { enrollmentId, stepId } },
      create: { enrollmentId, stepId, status, error },
      update: { status, error },
    });
  }
}
