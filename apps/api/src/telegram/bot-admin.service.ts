import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipEventType, TelegramDigestFrequency, WorkspaceRole } from '@cleartg/database';
import type { Context } from 'grammy';
import { InlineKeyboard } from 'grammy';
import { tryPublicAppUrl } from '../common/public-app-url';
import { formatRecentSubscribersList, formatChannelDigest, kyivDayStart, type DigestPersonRow } from '@cleartg/shared';

const BIND_TTL_SEC = 60 * 60 * 24 * 7;

type DigestSchedule = {
  enabled: boolean;
  frequency: 'DAILY' | 'WEEKDAYS' | 'WEEKLY';
  hour: number;
  lastSentAt: Date | null;
};

function kyivClock(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    hour: Number(value('hour')),
    weekday: value('weekday'),
  };
}

/** Чиста функція: scheduler може запускатись щогодини без дублювання звітів. */
export type DigestSendError = 'BOT_BLOCKED' | 'CHAT_NOT_FOUND' | 'SEND_FAILED';

/** Причина, з якої Telegram не прийняв зведення, — коротким кодом для кабінету. */
export function classifyDigestSendError(err: unknown): DigestSendError {
  const e = err as { error_code?: number; description?: string } | null;
  if (e?.error_code === 403) return 'BOT_BLOCKED';
  if (e?.error_code === 400 && /chat not found/i.test(e.description ?? '')) return 'CHAT_NOT_FOUND';
  return 'SEND_FAILED';
}

export function isDigestDue(schedule: DigestSchedule, now: Date) {
  if (!schedule.enabled) return false;
  const current = kyivClock(now);
  if (current.hour < schedule.hour) return false;
  if (schedule.frequency === 'WEEKDAYS' && ['Sat', 'Sun'].includes(current.weekday)) return false;
  if (schedule.frequency === 'WEEKLY' && current.weekday !== 'Mon') return false;
  if (schedule.lastSentAt && kyivClock(schedule.lastSentAt).date === current.date) return false;
  return true;
}

/**
 * Посилання «Деталі» у зведенні: якщо зведення про один канал, «Звіти»
 * відкриваються одразу на ньому (той самий `?channelId=`, що ставить фільтр
 * у кабінеті). Для кількох каналів фільтр один не задати — лишаємо «Усі канали».
 */
export function digestDetailsPath(channelIds: string[]) {
  const params = new URLSearchParams({ period: '7d' });
  if (channelIds.length === 1) params.set('channelId', channelIds[0]);
  return `/v2/reports?${params.toString()}`;
}

export function buildDigestImportantChange(input: {
  subscriptions: number;
  previousSubscriptions: number;
  unsubscribes: number;
  previousUnsubscribes: number;
  unknownShare: number;
  previousUnknownShare: number;
}) {
  if (input.subscriptions >= 5 && input.unknownShare - input.previousUnknownShare >= 0.1) {
    return `частка невідомих джерел зросла на ${Math.round((input.unknownShare - input.previousUnknownShare) * 100)} п.п.`;
  }
  if (
    input.unsubscribes >= 5 &&
    input.unsubscribes >= input.previousUnsubscribes + 3 &&
    (input.previousUnsubscribes === 0 || input.unsubscribes >= input.previousUnsubscribes * 1.5)
  ) {
    return `відписок стало ${input.unsubscribes} проти ${input.previousUnsubscribes} у попередньому періоді`;
  }
  if (
    input.previousSubscriptions >= 5 &&
    input.subscriptions <= input.previousSubscriptions * 0.7
  ) {
    return `підписок стало менше на ${Math.round((1 - input.subscriptions / input.previousSubscriptions) * 100)}%`;
  }
  return input.subscriptions === 0 && input.unsubscribes === 0
    ? 'активності за період не було'
    : 'різких змін не виявлено';
}

/** Мінімальний зріз grammY Bot, потрібний нотифікаціям — легко підмінити в тестах. */
type NotifyBot = { api: { sendMessage: (id: number, text: string, extra?: object) => Promise<unknown> } };

@Injectable()
export class BotAdminService {
  private redis: Redis;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {
    this.redis = new Redis(this.config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
  }

  /** Public Vercel cabinet URL; null if missing or localhost (Telegram rejects those). */
  private cabinetUrl(path = '/v2') {
    const base = tryPublicAppUrl(this.config);
    if (!base) return null;
    const p = path.startsWith('/') ? path : `/${path}`;
    return `${base}${p === '/' ? '' : p}`;
  }

  private botUsername() {
    return this.config.get<string>('TELEGRAM_BOT_USERNAME') ?? 'cleartg_bot';
  }

  async createBindToken(userId: string): Promise<{ url: string; expiresInDays: number }> {
    const raw = randomBytes(16).toString('hex');
    await this.redis.set(`tg_bind:${raw}`, userId, 'EX', BIND_TTL_SEC);
    return {
      url: `https://t.me/${this.botUsername()}?start=bind_${raw}`,
      expiresInDays: 7,
    };
  }

  async bindTelegramAccount(rawToken: string, telegramId: string, username?: string) {
    const userId = await this.redis.get(`tg_bind:${rawToken}`);
    if (!userId) return { ok: false as const, message: 'Посилання прострочене або недійсне. Отримайте нове в кабінеті.' };

    await this.prisma.user.update({
      where: { id: userId },
      data: { telegramId, name: username ? `@${username}` : undefined },
    });
    await this.redis.del(`tg_bind:${rawToken}`);
    return { ok: true as const, userId };
  }

  /** S2-25: налаштування окремі для кожного користувача й workspace. */
  async getDigestSettings(workspaceId: string, userId: string) {
    const [membership, user] = await Promise.all([
      this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
      }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { telegramId: true } }),
    ]);
    if (!membership) throw new NotFoundException('Workspace membership not found');

    return {
      enabled: membership.telegramDigestEnabled,
      frequency: membership.telegramDigestFrequency,
      hour: membership.telegramDigestHour,
      channelIds: membership.telegramDigestChannelIds,
      telegramLinked: Boolean(user?.telegramId),
      lastSentAt: membership.telegramDigestLastSentAt,
      lastError: membership.telegramDigestLastError,
      lastErrorAt: membership.telegramDigestLastErrorAt,
    };
  }

  async updateDigestSettings(
    workspaceId: string,
    userId: string,
    input: {
      enabled: boolean;
      frequency: TelegramDigestFrequency;
      hour: number;
      channelIds: string[];
    },
  ) {
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership) throw new NotFoundException('Workspace membership not found');

    const uniqueChannelIds = [...new Set(input.channelIds)];
    if (uniqueChannelIds.length > 0) {
      const validCount = await this.prisma.channel.count({
        where: { workspaceId, id: { in: uniqueChannelIds }, isActive: true },
      });
      if (validCount !== uniqueChannelIds.length) {
        throw new BadRequestException('Один або кілька каналів недоступні');
      }
    }

    await this.prisma.workspaceMember.update({
      where: { id: membership.id },
      data: {
        telegramDigestEnabled: input.enabled,
        telegramDigestFrequency: input.frequency,
        telegramDigestHour: input.hour,
        telegramDigestChannelIds: uniqueChannelIds,
      },
    });
    return this.getDigestSettings(workspaceId, userId);
  }

  async getLinkedUser(telegramId: string) {
    return this.prisma.user.findFirst({
      where: { telegramId },
      include: {
        memberships: {
          include: {
            workspace: {
              include: {
                channels: { where: { isActive: true }, orderBy: { title: 'asc' } },
              },
            },
          },
        },
      },
    });
  }

  workspaceIdsForUser(user: { memberships: Array<{ workspaceId: string; role: WorkspaceRole }> }) {
    const allowed: WorkspaceRole[] = [
      WorkspaceRole.OWNER,
      WorkspaceRole.ADMIN,
      WorkspaceRole.MEMBER,
    ];
    return user.memberships
      .filter((m) => allowed.includes(m.role))
      .map((m) => m.workspaceId);
  }

  mainMenuKeyboard(): InlineKeyboard {
    const kb = new InlineKeyboard()
      .text('📊 Звіт за вчора', 'menu:report_yesterday')
      .text('📈 За 24 год', 'menu:report_24h')
      .row()
      .text('📺 Мої канали', 'menu:channels')
      .text('👥 Останні підписники', 'menu:recent_subs');

    const app = tryPublicAppUrl(this.config);
    if (app) {
      kb.url('🖥 Кабінет', `${app}/v2`);
    } else {
      kb.text('🖥 Кабінет', 'menu:cabinet');
    }

    return kb.row().text('❓ Допомога', 'menu:help');
  }

  async sendWelcomeMenu(ctx: Context, linked: boolean) {
    const home = this.cabinetUrl('/') ?? 'https://clear-tg-analytics-ua-web.vercel.app';
    const text = linked
      ? '👋 ClearTG Analytics UA\n\n' +
        'Бот для адміністраторів каналу: звіти, канали, досьє підписників.\n\n' +
        '• Надішліть @username — досьє підписника\n' +
        '• Або перешліть повідомлення від учасника\n' +
        '• /report — звіт за вчора\n' +
        '• /channels — список каналів'
      : '👋 ClearTG Analytics UA\n\n' +
        'Щоб отримувати звіти в Telegram, спочатку привʼяжіть бота до кабінету:\n' +
        `1. Увійдіть на ${home}\n` +
        '2. Налаштування → Telegram-бот\n' +
        '3. Натисніть «Привʼязати» і знову відкрийте посилання\n\n' +
        'Після привʼязки додайте бота адміном каналу — він зʼявиться в кабінеті.';

    await ctx.reply(text, {
      reply_markup: linked ? this.mainMenuKeyboard() : undefined,
    });
  }

  /** Одне повідомлення на кожен канал, де була активність (підписки/відписки) за період. */
  async buildChannelDigests(workspaceIds: string[], mode: 'yesterday' | '24h'): Promise<string[]> {
    const now = new Date();
    let from: Date;
    let to: Date;

    if (mode === 'yesterday') {
      // Межі "вчора" — за київською добою, а не за TZ процесу (зазвичай UTC),
      // інакше підписки біля півночі потрапляють не в той день.
      from = kyivDayStart(now, 1);
      to = kyivDayStart(now, 0);
    } else {
      from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      to = now;
    }

    const channels = await this.prisma.channel.findMany({
      where: { workspaceId: { in: workspaceIds }, isActive: true },
    });

    const messages: string[] = [];

    for (const channel of channels) {
      const [subs, unsubs] = await Promise.all([
        this.prisma.membershipEvent.findMany({
          where: {
            channelId: channel.id,
            eventType: MembershipEventType.SUBSCRIBE,
            occurredAt: { gte: from, lt: to },
          },
          include: {
            attribution: { include: { trackingLink: true } },
            subscriberProfile: { select: { botStarted: true } },
          },
        }),
        this.prisma.unsubscribeEvent.findMany({
          where: { channelId: channel.id, occurredAt: { gte: from, lt: to } },
          include: {
            subscriberProfile: {
              include: { membershipEvent: { include: { attribution: { include: { trackingLink: true } } } } },
            },
          },
        }),
      ]);

      if (subs.length === 0 && unsubs.length === 0) continue;

      const totalActive = await this.prisma.subscriberProfile.count({
        where: { channelId: channel.id, unsubscribeEvents: { none: {} } },
      });

      const subscriberRows: DigestPersonRow[] = subs.map((s) => ({
        telegramUserId: s.telegramUserId,
        username: s.telegramUsername,
        firstName: s.telegramFirstName,
        lastName: s.telegramLastName,
        occurredAt: s.occurredAt,
        sourceLabel: s.attribution?.trackingLink?.name ?? 'без посилання',
        botStarted: s.subscriberProfile?.botStarted ?? false,
      }));

      // Якщо subscriberProfile немає — людина вже була в каналі до підключення
      // бота (ми ніколи не бачили її підписку, тільки зараз бачимо відписку).
      // Показуємо це окремою групою "початкова аудиторія" і рахуємо дні
      // від дати підключення каналу — це нижня межа ("не менше N днів"),
      // а не точна дата підписки, якої ми просто не знаємо.
      const unsubscriberRows: DigestPersonRow[] = unsubs.map((u) => {
        const subscribedAt = u.subscriberProfile?.subscribedAt;
        const daysInChannel = subscribedAt
          ? Math.max(0, Math.floor((u.occurredAt.getTime() - subscribedAt.getTime()) / 86_400_000))
          : Math.max(0, Math.floor((u.occurredAt.getTime() - channel.createdAt.getTime()) / 86_400_000));
        return {
          telegramUserId: u.telegramUserId,
          username: u.telegramUsername,
          firstName: u.telegramFirstName,
          lastName: u.telegramLastName,
          occurredAt: u.occurredAt,
          sourceLabel: u.subscriberProfile
            ? (u.subscriberProfile.membershipEvent.attribution?.trackingLink?.name ?? 'без посилання')
            : 'початкова аудиторія',
          daysInChannel,
          daysApprox: !subscribedAt,
          botStarted: u.subscriberProfile?.botStarted ?? false,
        };
      });

      messages.push(
        formatChannelDigest({
          channelTitle: channel.title,
          totalActive,
          netChange: subs.length - unsubs.length,
          subscribers: subscriberRows,
          unsubscribers: unsubscriberRows,
        }),
      );
    }

    return messages;
  }

  private attrLabel(type: string) {
    const map: Record<string, string> = {
      EXACT_CLICK_INVITE: 'Точна реклама',
      CAMPAIGN_INVITE: 'Кампанія',
      PROBABILISTIC: 'Ймовірна реклама',
      ORGANIC: 'Напряму / органіка',
      UNKNOWN: 'Невідомо',
    };
    return map[type] ?? type;
  }

  async sendReportToChat(ctx: Context, telegramId: string, mode: 'yesterday' | '24h') {
    const user = await this.getLinkedUser(telegramId);
    if (!user) {
      await ctx.reply(
        'Кабінет не привʼязано. Відкрийте Налаштування → Telegram-бот у веб-кабінеті.',
      );
      return;
    }
    const wsIds = this.workspaceIdsForUser(user);
    if (wsIds.length === 0) {
      await ctx.reply('У вас немає доступних workspace.');
      return;
    }
    const messages = await this.buildChannelDigests(wsIds, mode);
    if (messages.length === 0) {
      await ctx.reply('За цей період активності немає.', { reply_markup: this.mainMenuKeyboard() });
      return;
    }
    for (let i = 0; i < messages.length; i++) {
      const isLast = i === messages.length - 1;
      await ctx.reply(messages[i], isLast ? { reply_markup: this.mainMenuKeyboard() } : undefined);
    }
  }

  async sendChannelsList(ctx: Context, telegramId: string) {
    const user = await this.getLinkedUser(telegramId);
    if (!user) {
      await ctx.reply('Спочатку привʼяжіть бота до кабінету.');
      return;
    }

    const lines: string[] = [];
    for (const m of user.memberships) {
      for (const ch of m.workspace.channels) {
        const status = ch.botIsAdmin ? '✅' : '⚠️';
        lines.push(`${status} ${ch.title}${ch.username ? ` (@${ch.username})` : ''}`);
      }
    }

    if (lines.length === 0) {
      const channelsUrl = this.cabinetUrl('/v2/channels');
      await ctx.reply(
        'Каналів ще немає.\n\n' +
          `1. Додайте @${this.botUsername()} адміном каналу\n` +
          '2. Увімкніть «Додавання учасників»\n' +
          (channelsUrl ? `3. Або синхронізуйте в ${channelsUrl}` : '3. Або синхронізуйте канали в веб-кабінеті'),
      );
      return;
    }

    await ctx.reply(`📺 Ваші канали:\n\n${lines.join('\n')}`, {
      reply_markup: this.mainMenuKeyboard(),
    });
  }

  async sendRecentSubscribers(ctx: Context, telegramId: string, limit = 10) {
    const user = await this.getLinkedUser(telegramId);
    if (!user) {
      await ctx.reply('Спочатку привʼяжіть бота до кабінету.');
      return;
    }

    const wsIds = this.workspaceIdsForUser(user);
    if (wsIds.length === 0) {
      await ctx.reply('У вас немає доступних workspace.');
      return;
    }

    const profiles = await this.prisma.subscriberProfile.findMany({
      where: { workspaceId: { in: wsIds } },
      include: {
        channel: { select: { title: true } },
        membershipEvent: { select: { telegramUsername: true } },
        unsubscribeEvents: { orderBy: { occurredAt: 'desc' }, take: 1 },
        _count: { select: { unsubscribeEvents: true } },
      },
      orderBy: { subscribedAt: 'desc' },
      take: limit,
    });

    const text = formatRecentSubscribersList(
      profiles.map((p) => ({
        username: p.membershipEvent.telegramUsername,
        telegramUserId: p.telegramUserId,
        channelTitle: p.channel.title,
        subscribedAt: p.subscribedAt,
        unsubscribedAt: p.unsubscribeEvents[0]?.occurredAt ?? null,
        isActive: p._count.unsubscribeEvents === 0,
      })),
    );

    await ctx.reply(text, { reply_markup: this.mainMenuKeyboard() });
  }

  async lookupDossier(telegramId: string, targetUsername?: string, targetTelegramId?: string) {
    const user = await this.getLinkedUser(telegramId);
    if (!user) return null;

    const wsIds = this.workspaceIdsForUser(user);
    const normalized = targetUsername?.replace(/^@/, '').toLowerCase();

    const profile = await this.prisma.subscriberProfile.findFirst({
      where: {
        workspaceId: { in: wsIds },
        OR: [
          ...(normalized
            ? [{ membershipEvent: { telegramUsername: { equals: normalized, mode: 'insensitive' as const } } }]
            : []),
          ...(targetTelegramId ? [{ telegramUserId: targetTelegramId }] : []),
        ],
      },
      include: {
        channel: { select: { title: true } },
        membershipEvent: {
          include: {
            attribution: {
              include: { campaign: true, trackingLink: true, clickEvent: true },
            },
          },
        },
        unsubscribeEvents: { orderBy: { occurredAt: 'desc' }, take: 1 },
        _count: { select: { unsubscribeEvents: true } },
      },
      orderBy: { subscribedAt: 'desc' },
    });

    if (!profile) return null;

    const attr = profile.membershipEvent.attribution;
    const active = profile._count.unsubscribeEvents === 0;
    const lastUnsub = profile.unsubscribeEvents[0] ?? null;
    // "Днів у каналі" — до моменту відписки, а не до "зараз" (та ж помилка,
    // що й у списку "Останні підписники" — інакше давно відписана людина
    // показувала б дні, що ростуть нескінченно).
    const periodEnd = !active && lastUnsub ? lastUnsub.occurredAt : new Date();
    const daysInChannel = Math.max(
      0,
      Math.floor((periodEnd.getTime() - profile.subscribedAt.getTime()) / 86_400_000),
    );

    const dossierUrl = this.cabinetUrl(`/v2/subscribers/${profile.id}`);
    return (
      `👤 Досьє підписника\n\n` +
      `Канал: ${profile.channel.title}\n` +
      `Username: ${profile.membershipEvent.telegramUsername ? `@${profile.membershipEvent.telegramUsername}` : '—'}\n` +
      `ID: ${profile.telegramUserId}\n` +
      `Підписка: ${profile.subscribedAt.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' })}\n` +
      (!active && lastUnsub
        ? `Відписка: ${lastUnsub.occurredAt.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' })}\n`
        : '') +
      `Днів у каналі: ${daysInChannel}\n` +
      `Статус: ${active ? '✅ у каналі' : '❌ відписався'}\n` +
      (attr
        ? `\nДжерело: ${this.attrLabel(attr.attributionType)} (${Math.round(attr.confidenceScore * 100)}%)\n` +
          `Кампанія: ${attr.campaign?.name ?? '—'}\n` +
          `Посилання: ${attr.trackingLink?.slug ? `/l/${attr.trackingLink.slug}` : '—'}\n` +
          `UTM: ${attr.clickEvent?.utmSource ?? '—'} / ${attr.clickEvent?.utmCampaign ?? '—'}`
        : '\nДжерело: не визначено') +
      (dossierUrl ? `\n\n🖥 ${dossierUrl}` : '')
    );
  }

  async resolveWorkspaceForChannelRegistration(telegramUserId?: string) {
    if (telegramUserId) {
      const user = await this.getLinkedUser(telegramUserId);
      if (user) {
        const owner = user.memberships.find((m) => m.role === WorkspaceRole.OWNER);
        const admin = user.memberships.find((m) => m.role === WorkspaceRole.ADMIN);
        const pick = owner ?? admin ?? user.memberships[0];
        if (pick) return pick.workspaceId;
      }
    }

    const stagingEmail = this.config.get<string>('STAGING_LOGIN_EMAIL')?.trim().toLowerCase();
    if (stagingEmail) {
      const u = await this.prisma.user.findUnique({ where: { email: stagingEmail } });
      if (u) {
        const m = await this.prisma.workspaceMember.findFirst({
          where: { userId: u.id },
          orderBy: { createdAt: 'asc' },
        });
        if (m) return m.workspaceId;
      }
    }

    const ws = await this.prisma.workspace.findFirst({ where: { slug: 'main' } });
    return ws?.id ?? null;
  }

  /**
   * Усі учасники workspace, які привʼязали Telegram до кабінету — саме їм, а не
   * тільки тому, хто фізично натиснув кнопку в Telegram, мають приходити
   * сповіщення про канал: адмінку веде власник/менеджер, а бота підключити
   * міг будь-хто (наприклад, ПМ), хто ніколи навіть не тиснув /start у бота.
   */
  private async telegramRecipientsForWorkspace(workspaceId: string): Promise<string[]> {
    const members = await this.prisma.workspaceMember.findMany({
      where: { workspaceId, user: { telegramId: { not: null } } },
      include: { user: { select: { telegramId: true } } },
    });
    return members
      .map((m) => m.user.telegramId)
      .filter((id): id is string => Boolean(id));
  }

  private async broadcastToWorkspace(
    workspaceId: string,
    text: string,
    bot: NotifyBot,
    extra?: object,
  ) {
    const recipients = await this.telegramRecipientsForWorkspace(workspaceId);
    for (const telegramUserId of recipients) {
      try {
        await bot.api.sendMessage(parseInt(telegramUserId, 10), text, extra);
      } catch {
        /* user may not have started bot */
      }
    }
  }

  async notifyChannelConnected(workspaceId: string, channelTitle: string, bot: NotifyBot) {
    await this.broadcastToWorkspace(
      workspaceId,
      `✅ Канал «${channelTitle}» підключено до ClearTG!\n\n` +
        'Підписки та відписки тепер фіксуються автоматично.\n' +
        'Натисніть /report для звіту.',
      bot,
    );
  }

  async notifyChannelDisconnected(workspaceId: string, channelTitle: string, bot: NotifyBot) {
    await this.broadcastToWorkspace(
      workspaceId,
      `⚠️ Канал «${channelTitle}» відключено від ClearTG.\n\n` +
        'Бота прибрано з адміністраторів (або знято потрібні права) — збір підписок/відписок зупинено.\n' +
        'Щоб відновити, поверніть боту права адміністратора з можливістю «Додавання учасників».',
      bot,
    );
  }

  async notifyMissingInvitePermission(workspaceId: string, channelTitle: string, bot: NotifyBot) {
    await this.broadcastToWorkspace(
      workspaceId,
      `⚠️ Бот доданий адміністратором каналу «${channelTitle}», але без права «Додавання учасників».\n\n` +
        'Підписки й відписки вже фіксуються, але точні (per-click) invite-посилання для реклами створюватися не будуть.\n' +
        'Відкрийте налаштування адміністратора бота в каналі й увімкніть це право.',
      bot,
    );
  }

  /**
   * Бот щойно (знову) став адміном каналу з УСІМА потрібними правами — канал
   * вже був відомий раніше (це не перше підключення). Раніше цей випадок
   * взагалі не мав сповіщення: власник дізнавався, що все запрацювало, лише
   * випадково натиснувши стару кнопку меню з попереднього повідомлення бота.
   * Тому тут явно повертаємо і текст, і робоче меню.
   */
  async notifyChannelFullyRestored(workspaceId: string, channelTitle: string, bot: NotifyBot) {
    await this.broadcastToWorkspace(
      workspaceId,
      `✅ У бота знову є всі потрібні права адміністратора в каналі «${channelTitle}».\n\n` +
        'Збір підписок/відписок і точні (per-click) invite-посилання знову працюють у повному обсязі.',
      bot,
      { reply_markup: this.mainMenuKeyboard() },
    );
  }

  /**
   * Клієнтський бот (блок 1.2, окремий від адмін-бота) втратив доступ —
   * найчастіше токен відкликано через @BotFather /revoke. Шлемо через ГОЛОВНИЙ
   * бот, бо клієнтський, який щойно відвалився, для цього вже не годиться.
   */
  async notifyClientBotDisconnected(workspaceId: string, botUsername: string, bot: NotifyBot) {
    await this.broadcastToWorkspace(
      workspaceId,
      `⚠️ Бот @${botUsername} відключився від ClearTG — токен більше не працює.\n\n` +
        'Найімовірніша причина: токен відкликано через @BotFather (/revoke) або бота видалено.\n' +
        'Переходи в цього бота з реклами тимчасово не фіксуються.\n' +
        'Відкрийте «Свій бот» у кабінеті та підключіть новий токен.',
      bot,
    );
  }

  /**
   * Самостійне (Тип 2 з ТЗ) запрошувальне посилання виявилось мертвим при
   * плановій перевірці — найімовірніше, адмін видалив/відкликав його вручну
   * прямо в Telegram. Накопичена по ньому статистика (підписки/атрибуція)
   * НЕ видаляється — тільки нове посилання перестане приймати людей.
   */
  async notifyInviteLinkRevoked(workspaceId: string, linkName: string, channelTitle: string, bot: NotifyBot) {
    await this.broadcastToWorkspace(
      workspaceId,
      `⚠️ Запрошувальне посилання «${linkName}» (канал «${channelTitle}») більше не працює в Telegram.\n\n` +
        'Найімовірніше, його видалили або відкликали вручну прямо в Telegram (список запрошень каналу).\n' +
        'Накопичена по ньому статистика збереглась у кабінеті, але нові люди по цьому посиланню вже не підуть — ' +
        'створіть нове на сторінці «Посилання».',
      bot,
    );
  }

  private async buildScheduledDigest(
    workspaceId: string,
    selectedChannelIds: string[],
    frequency: TelegramDigestFrequency,
    now: Date,
  ) {
    const days = frequency === TelegramDigestFrequency.WEEKLY ? 7 : 1;
    const to = kyivDayStart(now, 0);
    const from = kyivDayStart(now, days);
    const previousFrom = kyivDayStart(now, days * 2);
    const activeChannels = await this.prisma.channel.findMany({
      where: {
        workspaceId,
        isActive: true,
        ...(selectedChannelIds.length > 0 ? { id: { in: selectedChannelIds } } : {}),
      },
      select: { id: true, title: true },
      orderBy: { title: 'asc' },
    });
    if (activeChannels.length === 0) return null;
    const channelIds = activeChannels.map((channel) => channel.id);
    const channelFilter = { in: channelIds };

    const [subscriptions, previousSubscriptions, unsubscribes, previousUnsubscribes, clicks, unknown, previousUnknown] =
      await Promise.all([
        this.prisma.membershipEvent.count({
          where: {
            workspaceId,
            channelId: channelFilter,
            eventType: MembershipEventType.SUBSCRIBE,
            occurredAt: { gte: from, lt: to },
          },
        }),
        this.prisma.membershipEvent.count({
          where: {
            workspaceId,
            channelId: channelFilter,
            eventType: MembershipEventType.SUBSCRIBE,
            occurredAt: { gte: previousFrom, lt: from },
          },
        }),
        this.prisma.unsubscribeEvent.count({
          where: { workspaceId, channelId: channelFilter, occurredAt: { gte: from, lt: to } },
        }),
        this.prisma.unsubscribeEvent.count({
          where: { workspaceId, channelId: channelFilter, occurredAt: { gte: previousFrom, lt: from } },
        }),
        this.prisma.clickEvent.count({
          where: { workspaceId, channelId: channelFilter, clickedAt: { gte: from, lt: to } },
        }),
        this.prisma.attribution.count({
          where: {
            workspaceId,
            channelId: channelFilter,
            attributionType: { in: ['ORGANIC', 'UNKNOWN'] },
            membershipEvent: {
              eventType: MembershipEventType.SUBSCRIBE,
              occurredAt: { gte: from, lt: to },
            },
          },
        }),
        this.prisma.attribution.count({
          where: {
            workspaceId,
            channelId: channelFilter,
            attributionType: { in: ['ORGANIC', 'UNKNOWN'] },
            membershipEvent: {
              eventType: MembershipEventType.SUBSCRIBE,
              occurredAt: { gte: previousFrom, lt: from },
            },
          },
        }),
      ]);

    const important = buildDigestImportantChange({
      subscriptions,
      previousSubscriptions,
      unsubscribes,
      previousUnsubscribes,
      unknownShare: subscriptions > 0 ? unknown / subscriptions : 0,
      previousUnknownShare: previousSubscriptions > 0 ? previousUnknown / previousSubscriptions : 0,
    });
    const channelLabel = activeChannels.length <= 3
      ? activeChannels.map((channel) => channel.title).join(', ')
      : `${activeChannels.length} каналів`;
    const detailsUrl = this.cabinetUrl(digestDetailsPath(channelIds));

    return (
      `${days === 7 ? '📅 Тижневе' : '🌅 Щоденне'} зведення ClearTG\n\n` +
      `Канали: ${channelLabel}\n` +
      `Кліки: ${clicks}\n` +
      `Підписки: +${subscriptions}\n` +
      `Відписки: −${unsubscribes}\n` +
      `Зміна аудиторії: ${subscriptions - unsubscribes >= 0 ? '+' : ''}${subscriptions - unsubscribes}\n\n` +
      `Важливо: ${important}` +
      (detailsUrl ? `\n\nДеталі: ${detailsUrl}` : '')
    );
  }

  /** S2-24/S2-25: викликається щогодини, але кожна настройка відправляється лише раз. */
  async sendDueDigestReports(bot: NotifyBot, now = new Date()) {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: {
        telegramDigestEnabled: true,
        role: { in: [WorkspaceRole.OWNER, WorkspaceRole.ADMIN, WorkspaceRole.MEMBER] },
        user: { telegramId: { not: null } },
      },
      include: { user: { select: { telegramId: true } } },
    });

    for (const membership of memberships) {
      if (!membership.user.telegramId || !isDigestDue({
        enabled: membership.telegramDigestEnabled,
        frequency: membership.telegramDigestFrequency,
        hour: membership.telegramDigestHour,
        lastSentAt: membership.telegramDigestLastSentAt,
      }, now)) continue;

      try {
        const text = await this.buildScheduledDigest(
          membership.workspaceId,
          membership.telegramDigestChannelIds,
          membership.telegramDigestFrequency,
          now,
        );
        if (!text) continue;
        await bot.api.sendMessage(parseInt(membership.user.telegramId, 10), text, {
          reply_markup: this.mainMenuKeyboard(),
        });
        await this.prisma.workspaceMember.update({
          where: { id: membership.id },
          data: { telegramDigestLastSentAt: now, telegramDigestLastError: null, telegramDigestLastErrorAt: null },
        });
      } catch (err) {
        // Наступний запуск (щогодини) спробує ще раз. Причину зберігаємо, щоб
        // кабінет показав, чому зведення не приходить (рядок 57 приймання 02).
        await this.prisma.workspaceMember
          .update({
            where: { id: membership.id },
            data: { telegramDigestLastError: classifyDigestSendError(err), telegramDigestLastErrorAt: now },
          })
          .catch(() => undefined);
      }
    }
  }

  helpText() {
    const home = this.cabinetUrl('/') ?? 'https://clear-tg-analytics-ua-web.vercel.app';
    return (
      '❓ Допомога ClearTG\n\n' +
      '1. Привʼяжіть бота в кабінеті (Налаштування → Telegram)\n' +
      '2. Додайте бота адміном каналу (+ право «Додавання учасників»)\n' +
      '3. Створіть tracking-посилання /l/ для реклами\n' +
      '4. Вставте в Meta / Google / TikTok\n\n' +
      'Команди:\n' +
      '/menu — головне меню\n' +
      '/report — звіт за вчора\n' +
      '/channels — канали\n' +
      '/subscribers — останні підписники\n' +
      '/cabinet — посилання на кабінет\n\n' +
      `Кабінет: ${home}`
    );
  }
}
