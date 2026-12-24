import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma } from '@cleartg/database';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ClientBotNotRunningError, ClientBotRuntimeService } from '../client-bot/client-bot-runtime.service';
import {
  buildMailingMessage,
  classifySendError,
  estimateMailingSeconds,
  mailingMediaKind,
  parseAudience,
  validateMailingButton,
  validateMailingSchedule,
  validateMailingText,
  type MailingAudience,
} from './mailing-content';

export const MAILING_QUEUE = 'bot-mailing';

export interface CreateMailingInput {
  botConnectionId: string;
  name?: string;
  content: string;
  audience: unknown;
  /** Додати рядок «Відписатися від розсилок: /stop». */
  withUnsubscribe?: boolean;
  /** Картинка або файл, завантажені через MailingMediaService. */
  mediaId?: string | null;
  buttonText?: string | null;
  buttonUrl?: string | null;
  /** ISO-час; без нього — одразу. */
  scheduledAt?: string | null;
}

export type MailingContentInput = Pick<CreateMailingInput, 'botConnectionId' | 'content' | 'withUnsubscribe' | 'mediaId' | 'buttonText' | 'buttonUrl'>;

/**
 * S4-07…S4-10: ручна розсилка через бота клієнта. Спільний бот ClearTG не
 * розсилає ніколи — блокування за розсилку не зачепить аналітику інших клієнтів.
 * Пишемо лише тим, хто сам натиснув «Старт» у цьому боті, не заблокував його
 * і не відписався (/stop).
 */
@Injectable()
export class MailingService implements OnModuleInit {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private runtime: ClientBotRuntimeService,
    @InjectQueue(MAILING_QUEUE) private queue: Queue,
  ) {}

  /** Розсилка, що йшла під час перезапуску, продовжується (той самий jobId — без дубля). */
  async onModuleInit() {
    try {
      const unfinished = await this.prisma.botMailing.findMany({
        where: { status: { in: ['SENDING', 'SCHEDULED'] } },
        select: { id: true, scheduledAt: true },
      });
      for (const m of unfinished) await this.enqueue(m.id, m.scheduledAt);
    } catch {
      /* таблиці ще немає або Redis недоступний — розсилки просто не відновлюються */
    }
  }

  private enqueue(mailingId: string, at?: Date | null) {
    const delay = at ? Math.max(0, at.getTime() - Date.now()) : 0;
    return this.queue.add('send', { mailingId }, { jobId: mailingId, delay, removeOnComplete: 100, removeOnFail: 100 });
  }

  private async audienceWhere(
    workspaceId: string,
    botConnectionId: string,
    audience: MailingAudience,
  ): Promise<Prisma.BotStartEventWhereInput> {
    const base: Prisma.BotStartEventWhereInput = {
      workspaceId,
      botConnectionId,
      status: 'ACTIVE',
      optedOutAt: null,
    };
    if (audience.kind === 'link') return { ...base, clickEvent: { trackingLinkId: audience.id } };
    if (audience.kind === 'campaign') return { ...base, clickEvent: { campaignId: audience.id } };
    if (audience.kind === 'gift') {
      const claims = await this.prisma.leadMagnetClaim.findMany({
        where: { leadMagnetId: audience.id, leadMagnet: { workspaceId }, telegramUserId: { not: null } },
        select: { telegramUserId: true },
      });
      return { ...base, telegramUserId: { in: claims.map((c) => c.telegramUserId!) } };
    }
    return base;
  }

  private async activeBot(workspaceId: string, botConnectionId: string) {
    const bot = await this.prisma.telegramBotConnection.findFirst({ where: { id: botConnectionId, workspaceId } });
    if (!bot) throw new BadRequestException('Бота не знайдено в цьому кабінеті');
    if (!bot.isActive || !this.runtime.isRunning(bot.id)) {
      throw new BadRequestException(`Бот @${bot.botUsername} зараз не працює — перепідключіть його в «Канали» → «Ваш бот»`);
    }
    return bot;
  }

  private requireAudience(input: unknown): MailingAudience {
    const audience = parseAudience(input);
    if (!audience) throw new BadRequestException('Оберіть, кому надсилати');
    return audience;
  }

  /** S4-08/S4-10: скільки людей у базі бота і скільком реально піде повідомлення. */
  async preview(workspaceId: string, botConnectionId: string, audienceInput: unknown) {
    const audience = this.requireAudience(audienceInput);
    const bot = await this.prisma.telegramBotConnection.findFirst({ where: { id: botConnectionId, workspaceId } });
    if (!bot) throw new BadRequestException('Бота не знайдено в цьому кабінеті');
    const where = await this.audienceWhere(workspaceId, botConnectionId, audience);
    const [inBot, blocked, optedOut, available] = await Promise.all([
      this.prisma.botStartEvent.count({ where: { workspaceId, botConnectionId } }),
      this.prisma.botStartEvent.count({ where: { workspaceId, botConnectionId, status: 'BLOCKED' } }),
      this.prisma.botStartEvent.count({ where: { workspaceId, botConnectionId, status: 'ACTIVE', optedOutAt: { not: null } } }),
      this.prisma.botStartEvent.count({ where }),
    ]);
    return { inBot, blocked, optedOut, available, estimatedSeconds: estimateMailingSeconds(available) };
  }

  /** Що можна обрати в аудиторії: боти, посилання в бота, кампанії й подарунки цього бота. */
  async options(workspaceId: string) {
    const [bots, links, campaigns, gifts] = await Promise.all([
      this.prisma.telegramBotConnection.findMany({
        where: { workspaceId, isActive: true },
        select: { id: true, botUsername: true },
        orderBy: { connectedAt: 'desc' },
      }),
      this.prisma.trackingLink.findMany({
        where: { workspaceId, botConnectionId: { not: null } },
        select: { id: true, name: true, slug: true, botConnectionId: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      this.prisma.campaign.findMany({
        where: { workspaceId, trackingLinks: { some: { botConnectionId: { not: null } } } },
        select: { id: true, name: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      this.prisma.leadMagnet.findMany({
        where: { workspaceId },
        select: { id: true, name: true, botConnectionId: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    ]);
    return { bots, links, campaigns, gifts };
  }

  /** Текст, кнопка і медіа — однакова перевірка для розсилки й тесту собі. */
  private async checkContent(workspaceId: string, input: MailingContentInput) {
    const textError = validateMailingText(input.content);
    if (textError) throw new BadRequestException(textError);
    const buttonError = validateMailingButton(input.buttonText, input.buttonUrl);
    if (buttonError) throw new BadRequestException(buttonError);
    if (input.mediaId) {
      const media = await this.prisma.botMailingMedia.findFirst({ where: { id: input.mediaId, workspaceId }, select: { id: true } });
      if (!media) throw new BadRequestException('Картинку чи файл не знайдено — завантажте ще раз');
    }
    const buttonText = input.buttonText?.trim() || null;
    const buttonUrl = buttonText ? input.buttonUrl?.trim() || null : null;
    return { content: input.content.trim(), mediaId: input.mediaId || null, buttonText, buttonUrl };
  }

  async create(workspaceId: string, userId: string | undefined, input: CreateMailingInput) {
    const checked = await this.checkContent(workspaceId, input);
    const audience = this.requireAudience(input.audience);
    const bot = await this.activeBot(workspaceId, input.botConnectionId);

    if (input.scheduledAt) {
      const at = new Date(input.scheduledAt);
      const scheduleError = validateMailingSchedule(at, new Date());
      if (scheduleError) throw new BadRequestException(scheduleError);
      const mailing = await this.prisma.botMailing.create({
        data: {
          workspaceId,
          botConnectionId: bot.id,
          name: input.name?.trim() || checked.content.split('\n')[0].slice(0, 60),
          ...checked,
          formatted: true,
          audience: audience as unknown as Prisma.InputJsonValue,
          withUnsubscribe: input.withUnsubscribe === true,
          status: 'SCHEDULED',
          scheduledAt: at,
          createdBy: userId ?? null,
        },
      });
      await this.enqueue(mailing.id, at);
      await this.audit.log({
        workspaceId, userId, action: 'mailing_scheduled', entityType: 'bot_mailing', entityId: mailing.id,
        metadata: { botConnectionId: bot.id, audience, scheduledAt: at.toISOString() },
      });
      return mailing;
    }

    const running = await this.prisma.botMailing.findFirst({
      where: { botConnectionId: bot.id, status: 'SENDING' },
      select: { id: true },
    });
    if (running) throw new BadRequestException('Цей бот ще надсилає попередню розсилку — дочекайтеся її кінця або скасуйте');

    const where = await this.audienceWhere(workspaceId, bot.id, audience);
    const recipients = await this.prisma.botStartEvent.findMany({ where, select: { telegramUserId: true } });
    if (recipients.length === 0) {
      throw new BadRequestException('Немає кому надсилати: ніхто з цієї аудиторії не запускав бота або всі відписались');
    }

    const mailing = await this.prisma.botMailing.create({
      data: {
        workspaceId,
        botConnectionId: bot.id,
        name: input.name?.trim() || checked.content.split('\n')[0].slice(0, 60),
        ...checked,
        formatted: true,
        audience: audience as unknown as Prisma.InputJsonValue,
        withUnsubscribe: input.withUnsubscribe === true,
        totalCount: recipients.length,
        createdBy: userId ?? null,
      },
    });
    await this.prisma.botMailingRecipient.createMany({
      data: recipients.map((r) => ({ mailingId: mailing.id, telegramUserId: r.telegramUserId })),
      skipDuplicates: true,
    });
    await this.enqueue(mailing.id);
    await this.audit.log({
      workspaceId,
      userId,
      action: 'mailing_started',
      entityType: 'bot_mailing',
      entityId: mailing.id,
      metadata: { botConnectionId: bot.id, audience, recipients: recipients.length },
    });
    return mailing;
  }

  /**
   * Запуск запланованої розсилки: аудиторія рахується зараз, а не при створенні.
   * 'busy' — цей бот ще надсилає іншу розсилку, процесор спробує пізніше.
   */
  async startScheduled(id: string): Promise<'started' | 'busy' | 'failed' | 'skip'> {
    const mailing = await this.prisma.botMailing.findUnique({ where: { id } });
    if (!mailing || mailing.status !== 'SCHEDULED') return 'skip';
    const fail = async (error: string) => {
      await this.prisma.botMailing.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: { status: 'FAILED', finishedAt: new Date(), error },
      });
      return 'failed' as const;
    };
    const bot = await this.prisma.telegramBotConnection.findUnique({ where: { id: mailing.botConnectionId } });
    if (!bot?.isActive || !this.runtime.isRunning(bot.id)) {
      return fail('У запланований час бот не працював — перепідключіть його і створіть розсилку знову');
    }
    const running = await this.prisma.botMailing.findFirst({
      where: { botConnectionId: bot.id, status: 'SENDING' },
      select: { id: true },
    });
    if (running) return 'busy';
    const audience = parseAudience(mailing.audience);
    if (!audience) return fail('Неправильна аудиторія розсилки');
    const where = await this.audienceWhere(mailing.workspaceId, bot.id, audience);
    const recipients = await this.prisma.botStartEvent.findMany({ where, select: { telegramUserId: true } });
    if (recipients.length === 0) return fail('У запланований час не було кому надсилати: ніхто з цієї аудиторії не запускав бота або всі відписались');

    const started = await this.prisma.$transaction(async (tx) => {
      const moved = await tx.botMailing.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: { status: 'SENDING', totalCount: recipients.length },
      });
      if (moved.count === 0) return false;
      await tx.botMailingRecipient.createMany({
        data: recipients.map((r) => ({ mailingId: id, telegramUserId: r.telegramUserId })),
        skipDuplicates: true,
      });
      return true;
    });
    if (!started) return 'skip';
    await this.audit.log({
      workspaceId: mailing.workspaceId, action: 'mailing_started', entityType: 'bot_mailing', entityId: id,
      metadata: { botConnectionId: bot.id, audience, recipients: recipients.length, scheduled: true },
    });
    return 'started';
  }

  /**
   * Тест собі: те саме повідомлення — лише на Telegram власника кабінету.
   * Telegram дозволяє боту писати лише тим, хто натиснув у ньому «Старт».
   */
  async sendTest(workspaceId: string, userId: string | undefined, input: MailingContentInput) {
    const checked = await this.checkContent(workspaceId, input);
    const bot = await this.activeBot(workspaceId, input.botConnectionId);
    const user = userId
      ? await this.prisma.user.findUnique({ where: { id: userId }, select: { telegramId: true } })
      : null;
    if (!user?.telegramId) {
      throw new BadRequestException('Ваш Telegram не прив\'язаний до кабінету. Прив\'яжіть його в «Канали» → «Telegram-зведення» і спробуйте ще раз.');
    }
    const message = buildMailingMessage({ ...checked, withUnsubscribe: input.withUnsubscribe === true, formatted: true });
    let media: { kind: 'photo' | 'document'; fileName: string; fileId?: string; data?: Buffer } | undefined;
    if (checked.mediaId) {
      const row = await this.prisma.botMailingMedia.findUnique({ where: { id: checked.mediaId } });
      if (row) {
        media = { kind: mailingMediaKind(row.mimeType, row.sizeBytes), fileName: row.fileName };
        if (row.telegramFileId && row.telegramFileBot === bot.id) media.fileId = row.telegramFileId;
        else media.data = Buffer.from(row.data);
      }
    }
    try {
      const fileId = await this.runtime.sendRich(bot.id, user.telegramId, { ...message, ...(media ? { media } : {}) });
      if (media && fileId && !media.fileId) {
        await this.prisma.botMailingMedia
          .update({ where: { id: checked.mediaId! }, data: { telegramFileId: fileId, telegramFileBot: bot.id } })
          .catch(() => undefined);
      }
    } catch (err) {
      if (err instanceof ClientBotNotRunningError) throw new BadRequestException(`Бот @${bot.botUsername} зараз не працює`);
      const outcome = classifySendError(err);
      const d = outcome.kind === 'retry' ? '' : outcome.error.toLowerCase();
      if (outcome.kind === 'blocked' || d.includes('chat not found')) {
        throw new BadRequestException(`Спершу відкрийте @${bot.botUsername} у своєму Telegram і натисніть «Старт», потім спробуйте ще раз`);
      }
      if (outcome.kind === 'retry') throw new BadRequestException('Telegram просить зачекати — спробуйте за хвилину');
      throw new BadRequestException(`Telegram не прийняв повідомлення: ${outcome.error}`);
    }
    return { ok: true };
  }

  async list(workspaceId: string) {
    return this.prisma.botMailing.findMany({
      where: { workspaceId },
      include: {
        botConnection: { select: { botUsername: true } },
        media: { select: { fileName: true, mimeType: true, sizeBytes: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  /** Зупинка: уже надіслане лишається, решта не піде. */
  async cancel(workspaceId: string, id: string, userId?: string) {
    const mailing = await this.prisma.botMailing.findFirst({ where: { id, workspaceId } });
    if (!mailing) throw new NotFoundException('Розсилку не знайдено');
    if (mailing.status !== 'SENDING' && mailing.status !== 'SCHEDULED') return mailing;
    const updated = await this.prisma.botMailing.update({
      where: { id },
      data: { status: 'CANCELLED', finishedAt: new Date() },
    });
    await this.audit.log({ workspaceId, userId, action: 'mailing_cancelled', entityType: 'bot_mailing', entityId: id });
    return updated;
  }
}
