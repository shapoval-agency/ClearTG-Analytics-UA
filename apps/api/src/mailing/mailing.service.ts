import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma } from '@cleartg/database';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ClientBotRuntimeService } from '../client-bot/client-bot-runtime.service';
import { estimateMailingSeconds, parseAudience, validateMailingText, type MailingAudience } from './mailing-content';

export const MAILING_QUEUE = 'bot-mailing';

export interface CreateMailingInput {
  botConnectionId: string;
  name?: string;
  content: string;
  audience: unknown;
  /** Додати рядок «Відписатися від розсилок: /stop». */
  withUnsubscribe?: boolean;
}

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
      const unfinished = await this.prisma.botMailing.findMany({ where: { status: 'SENDING' }, select: { id: true } });
      for (const m of unfinished) await this.enqueue(m.id);
    } catch {
      /* таблиці ще немає або Redis недоступний — розсилки просто не відновлюються */
    }
  }

  private enqueue(mailingId: string) {
    return this.queue.add('send', { mailingId }, { jobId: mailingId, removeOnComplete: 100, removeOnFail: 100 });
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

  async create(workspaceId: string, userId: string | undefined, input: CreateMailingInput) {
    const textError = validateMailingText(input.content);
    if (textError) throw new BadRequestException(textError);
    const audience = this.requireAudience(input.audience);
    const bot = await this.activeBot(workspaceId, input.botConnectionId);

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

    const content = input.content.trim();
    const mailing = await this.prisma.botMailing.create({
      data: {
        workspaceId,
        botConnectionId: bot.id,
        name: input.name?.trim() || content.split('\n')[0].slice(0, 60),
        content,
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

  async list(workspaceId: string) {
    return this.prisma.botMailing.findMany({
      where: { workspaceId },
      include: { botConnection: { select: { botUsername: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  /** Зупинка: уже надіслане лишається, решта не піде. */
  async cancel(workspaceId: string, id: string, userId?: string) {
    const mailing = await this.prisma.botMailing.findFirst({ where: { id, workspaceId } });
    if (!mailing) throw new NotFoundException('Розсилку не знайдено');
    if (mailing.status !== 'SENDING') return mailing;
    const updated = await this.prisma.botMailing.update({
      where: { id },
      data: { status: 'CANCELLED', finishedAt: new Date() },
    });
    await this.audit.log({ workspaceId, userId, action: 'mailing_cancelled', entityType: 'bot_mailing', entityId: id });
    return updated;
  }
}
