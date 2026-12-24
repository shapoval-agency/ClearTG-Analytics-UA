import { Injectable, BadRequestException, Inject, Logger, NotFoundException, forwardRef } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { GrammyError } from 'grammy';
import type { InlineKeyboardButton } from 'grammy/types';
import { PrismaService } from '../prisma/prisma.service';
import { ConversionService } from '../conversion/conversion.service';
import { TelegramService } from '../telegram/telegram.service';
import { AuditService } from '../audit/audit.service';
import { generateSlug, isActiveMemberStatus } from '@cleartg/shared';
import {
  NOT_SUBSCRIBED_TEXT,
  aggregateClaimsBySource,
  claimCallbackData,
  claimSourceLabel,
  defaultGiftBotId,
  giftBotKey,
  giftBotLink,
  reusableFileId,
  giftDeliveryText,
  giftIntroText,
  GIFT_FILE_CHUNK_BYTES,
  giftFileChunkCount,
  sanitizeGiftFileName,
  validateGiftFileMeta,
  type GiftFileMeta,
} from './lead-magnet-content';

/** Старий сценарій: людина пише слово згоди. Лишаємо, щоб не зламати вже опубліковані інструкції. */
const CONSENT_KEYWORD = 'ПОГОДЖУЮСЬ';
const PENDING_TTL_SEC = 30 * 60;
const INVITE_CACHE_TTL_SEC = 7 * 24 * 60 * 60;
/** Незавершене завантаження файла живе годину. */
const UPLOAD_TTL_SEC = 60 * 60;
const NO_MATERIAL_TEXT = 'Додайте посилання, текст або файл матеріалу';

export interface GiftInput {
  channelId: string;
  name: string;
  description?: string | null;
  contentUrl?: string | null;
  contentText?: string | null;
  buttonText?: string | null;
  consentText: string;
  /** Файл буде завантажено одразу після створення — подарунок до того вимкнений. */
  withFile?: boolean;
  /** S4-02: бот клієнта; null — спільний бот; не вказано при створенні — бот клієнта, якщо підключений. */
  botConnectionId?: string | null;
}

/** S4-02: хто надсилає файл подарунка — спільний бот або бот клієнта. */
export interface GiftFileSender {
  botKey: string;
  send(chatId: number | string, file: { fileId: string } | { data: Buffer; fileName: string }): Promise<string | null>;
}

/** Бот клієнта шукає подарунки лише свого кабінету. */
export interface GiftScope {
  workspaceId: string;
  /** S4-05: бот, через який людина забрала подарунок, — він і шле серію. */
  botConnectionId?: string;
}

const botSelect = { select: { id: true, botUsername: true, isActive: true } } as const;

/** Відповідь бота: текст + (необов'язково) inline-кнопки. */
export interface BotReply {
  text: string;
  keyboard?: InlineKeyboardButton[][];
  /** Після тексту надіслати файл цього подарунка. */
  fileGiftId?: string;
}

interface UploadMeta extends GiftFileMeta {
  giftId: string;
  workspaceId: string;
}

const fileInfoSelect = { select: { fileName: true, mimeType: true, sizeBytes: true } } as const;

const attributionInclude = {
  membershipEvent: {
    select: {
      attribution: {
        select: {
          attributionType: true,
          trackingLink: { select: { name: true } },
          campaign: { select: { name: true } },
        },
      },
    },
  },
} as const;

type ProfileWithAttribution = {
  membershipEvent: {
    attribution: {
      attributionType: string;
      trackingLink: { name: string | null } | null;
      campaign: { name: string } | null;
    } | null;
  };
};

function sourceOf(profile: ProfileWithAttribution | null): string {
  const a = profile?.membershipEvent.attribution;
  return claimSourceLabel({
    hasProfile: Boolean(profile),
    trackingLinkName: a?.trackingLink?.name,
    campaignName: a?.campaign?.name,
    attributionType: a?.attributionType,
  });
}

@Injectable()
export class LeadMagnetService {
  private readonly logger = new Logger(LeadMagnetService.name);
  private redis: Redis;

  constructor(
    private prisma: PrismaService,
    private conversion: ConversionService,
    @Inject(forwardRef(() => TelegramService))
    private telegram: TelegramService,
    private audit: AuditService,
    config: ConfigService,
  ) {
    this.redis = new Redis(config.get<string>('REDIS_URL') ?? 'redis://localhost:6379');
  }

  private botUsername() {
    return process.env.TELEGRAM_BOT_USERNAME ?? 'cleartg_bot';
  }

  /** Посилання з кнопки: у бот клієнта, якщо подарунок видає він, інакше у спільний. */
  private botLinkFor(gift: { slug: string; botConnection?: { botUsername: string } | null }): string {
    return giftBotLink(gift.botConnection?.botUsername ?? this.botUsername(), gift.slug);
  }

  /** S4-02: перевіряє бота з форми; undefined при створенні — бот клієнта за замовчуванням. */
  private async resolveBot(workspaceId: string, botConnectionId: string | null | undefined, isCreate: boolean) {
    if (botConnectionId === undefined) {
      if (!isCreate) return undefined;
      const connections = await this.prisma.telegramBotConnection.findMany({
        where: { workspaceId },
        select: { id: true, isActive: true, connectedAt: true },
      });
      return defaultGiftBotId(connections);
    }
    if (!botConnectionId) return null;
    const bot = await this.prisma.telegramBotConnection.findFirst({ where: { id: botConnectionId, workspaceId } });
    if (!bot) throw new BadRequestException('Бота не знайдено в цьому кабінеті');
    if (!bot.isActive) throw new BadRequestException(`Бот @${bot.botUsername} відключений — підключіть його знову в «Канали» або оберіть іншого`);
    return bot.id;
  }

  private normalize(data: Partial<GiftInput>) {
    const clean = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);
    return {
      name: data.name?.trim(),
      description: clean(data.description),
      contentUrl: clean(data.contentUrl),
      contentText: clean(data.contentText),
      buttonText: data.buttonText?.trim() || undefined,
      consentText: data.consentText?.trim(),
    };
  }

  async create(workspaceId: string, data: GiftInput) {
    const channel = await this.prisma.channel.findFirst({ where: { id: data.channelId, workspaceId } });
    if (!channel) throw new BadRequestException('Канал не знайдено в цьому кабінеті');
    const n = this.normalize(data);
    if (!n.contentUrl && !n.contentText && !data.withFile) throw new BadRequestException(NO_MATERIAL_TEXT);
    const botConnectionId = await this.resolveBot(workspaceId, data.botConnectionId, true);

    const item = await this.prisma.leadMagnet.create({
      data: {
        workspaceId,
        channelId: data.channelId,
        slug: generateSlug(10),
        name: n.name!,
        description: n.description ?? null,
        contentUrl: n.contentUrl ?? null,
        contentText: n.contentText ?? null,
        ...(n.buttonText ? { buttonText: n.buttonText } : {}),
        consentText: n.consentText!,
        botConnectionId: botConnectionId ?? null,
        // Без іншого матеріалу подарунок вмикається, коли файл завантажено.
        ...(data.withFile && !n.contentUrl && !n.contentText ? { isActive: false } : {}),
      },
      include: { botConnection: botSelect },
    });
    return { ...item, botLink: this.botLinkFor(item) };
  }

  async update(workspaceId: string, id: string, data: Partial<GiftInput> & { isActive?: boolean }) {
    const existing = await this.prisma.leadMagnet.findFirst({ where: { id, workspaceId }, include: { file: { select: { id: true } } } });
    if (!existing) throw new NotFoundException('Подарунок не знайдено');
    const n = this.normalize(data);
    const contentUrl = n.contentUrl !== undefined ? n.contentUrl : existing.contentUrl;
    const contentText = n.contentText !== undefined ? n.contentText : existing.contentText;
    if (!contentUrl && !contentText && !existing.file) throw new BadRequestException(NO_MATERIAL_TEXT);
    // Той самий бот, навіть відключений, не заважає змінити решту полів.
    const sameBot = (data.botConnectionId || null) === existing.botConnectionId;
    const botConnectionId = sameBot ? undefined : await this.resolveBot(workspaceId, data.botConnectionId, false);

    const item = await this.prisma.leadMagnet.update({
      where: { id },
      data: {
        ...(n.name ? { name: n.name } : {}),
        ...(n.description !== undefined ? { description: n.description } : {}),
        contentUrl,
        contentText,
        ...(n.buttonText ? { buttonText: n.buttonText } : {}),
        ...(n.consentText ? { consentText: n.consentText } : {}),
        ...(typeof data.isActive === 'boolean' ? { isActive: data.isActive } : {}),
        ...(botConnectionId !== undefined ? { botConnectionId } : {}),
      },
      include: { file: fileInfoSelect, botConnection: botSelect },
    });
    return { ...item, botLink: this.botLinkFor(item) };
  }

  async list(workspaceId: string) {
    const items = await this.prisma.leadMagnet.findMany({
      where: { workspaceId },
      include: {
        channel: { select: { id: true, title: true, username: true } },
        _count: { select: { claims: true } },
        file: fileInfoSelect,
        botConnection: botSelect,
      },
      orderBy: { createdAt: 'desc' },
    });
    return items.map((item) => ({ ...item, botLink: this.botLinkFor(item) }));
  }

  /** S4-04: забираємість — підписники з моменту створення подарунка й отримання по джерелах. */
  async getStats(workspaceId: string, id: string) {
    const gift = await this.prisma.leadMagnet.findFirst({ where: { id, workspaceId } });
    if (!gift) throw new NotFoundException('Подарунок не знайдено');

    const [subscribers, claims] = await Promise.all([
      this.prisma.subscriberProfile.findMany({
        where: { workspaceId, channelId: gift.channelId, subscribedAt: { gte: gift.createdAt } },
        select: attributionInclude,
      }),
      this.prisma.leadMagnetClaim.findMany({
        where: { leadMagnetId: gift.id },
        select: { subscriberProfile: { select: attributionInclude } },
      }),
    ]);

    const bySource = aggregateClaimsBySource(
      subscribers.map((p) => sourceOf(p)),
      claims.map((c) => sourceOf(c.subscriberProfile)),
    );
    return {
      since: gift.createdAt,
      subscribers: subscribers.length,
      claims: claims.length,
      claimRate: subscribers.length > 0 ? Math.min(1, claims.length / subscribers.length) : null,
      bySource,
    };
  }

  /** S4-01: бот публікує в канал пост із кнопкою «Отримати подарунок». */
  async publishToChannel(workspaceId: string, id: string, text: string) {
    const gift = await this.prisma.leadMagnet.findFirst({ where: { id, workspaceId }, include: { channel: true, botConnection: botSelect } });
    if (!gift) throw new NotFoundException('Подарунок не знайдено');
    if (gift.botConnection && !gift.botConnection.isActive) {
      throw new BadRequestException(`Бот @${gift.botConnection.botUsername} відключений — кнопка не працюватиме. Оберіть іншого бота в «Змінити».`);
    }
    if (!gift.isActive) throw new BadRequestException('Подарунок вимкнено — увімкніть його перед публікацією');
    const body = text.trim();
    if (!body) throw new BadRequestException('Напишіть текст поста');

    try {
      const messageId = await this.telegram.postWithUrlButton(
        gift.channel.telegramChatId,
        body,
        gift.buttonText,
        this.botLinkFor(gift),
      );
      await this.audit.log({ workspaceId, action: 'lead_magnet_published', entityType: 'lead_magnet', entityId: gift.id, metadata: { messageId } });
      const postUrl = gift.channel.username ? `https://t.me/${gift.channel.username}/${messageId}` : null;
      return { messageId, postUrl };
    } catch (err) {
      if (err instanceof GrammyError) {
        const d = err.description.toLowerCase();
        if (d.includes('not enough rights') || d.includes('need administrator rights') || d.includes('chat_write_forbidden')) {
          throw new BadRequestException('Бот не може публікувати в цей канал. Дайте йому право «Публікація повідомлень» в адмінах каналу.');
        }
        throw new BadRequestException(`Telegram відхилив публікацію: ${err.description}`);
      }
      throw err;
    }
  }

  private async channelJoinUrl(gift: { id: string; channel: { username: string | null; telegramChatId: string } }) {
    if (gift.channel.username) return `https://t.me/${gift.channel.username}`;
    const key = `lm_invite:${gift.id}`;
    const cached = await this.redis.get(key);
    if (cached) return cached;
    const link = await this.telegram.createNamedInviteLink(gift.channel.telegramChatId, 'Подарунок');
    if (link) await this.redis.set(key, link, 'EX', INVITE_CACHE_TTL_SEC);
    return link;
  }

  private async claimKeyboard(gift: { id: string; slug: string; channel: { username: string | null; telegramChatId: string } }) {
    const joinUrl = await this.channelJoinUrl(gift);
    const rows: NonNullable<BotReply['keyboard']> = [];
    if (joinUrl) rows.push([{ text: 'Підписатися на канал', url: joinUrl }]);
    rows.push([{ text: '✅ Отримати', callback_data: claimCallbackData(gift.slug) }]);
    return rows;
  }

  /** /start lm_<slug>: показуємо подарунок і кнопки. */
  async handleStart(telegramUserId: string, slug: string, scope?: GiftScope): Promise<BotReply> {
    const gift = await this.prisma.leadMagnet.findFirst({
      where: { slug, isActive: true, ...(scope ? { workspaceId: scope.workspaceId } : {}) },
      include: { channel: true },
    });
    if (!gift) return { text: 'Цей подарунок більше не доступний.' };

    // Для старого сценарію зі словом згоди (лише спільний бот) і щоб спільний бот
    // упізнав підписника й не показував йому адмінське меню.
    await this.redis.set(`lm_pending:${telegramUserId}`, JSON.stringify({ slug }), 'EX', PENDING_TTL_SEC);
    await this.prisma.subscriberProfile.updateMany({
      where: { telegramUserId, workspaceId: gift.workspaceId },
      data: { botStarted: true, botOptedOut: false },
    });

    return { text: giftIntroText(gift), keyboard: await this.claimKeyboard(gift) };
  }

  /** Кнопка «Отримати»: перевіряємо підписку й видаємо матеріал. Натискання = згода. */
  async handleClaim(telegramUserId: string, slug: string, scope?: GiftScope): Promise<BotReply> {
    const gift = await this.prisma.leadMagnet.findFirst({
      where: { slug, isActive: true, ...(scope ? { workspaceId: scope.workspaceId } : {}) },
      include: { channel: true, file: { select: { id: true } } },
    });
    if (!gift) return { text: 'Цей подарунок більше не доступний.' };

    const status = await this.telegram.getMemberStatus(gift.channel.telegramChatId, telegramUserId);
    if (!status || !isActiveMemberStatus(status)) {
      return { text: NOT_SUBSCRIBED_TEXT, keyboard: await this.claimKeyboard(gift) };
    }

    // Активний профіль підписки (останній цикл). Його може не бути, якщо людина
    // підписалась до підключення бота, — тоді видаємо подарунок без профілю.
    const profile = await this.prisma.subscriberProfile.findFirst({
      where: { workspaceId: gift.workspaceId, channelId: gift.channelId, telegramUserId },
      orderBy: { subscribedAt: 'desc' },
    });

    const existing = await this.prisma.leadMagnetClaim.findFirst({
      where: {
        leadMagnetId: gift.id,
        OR: [
          { telegramUserId },
          ...(profile ? [{ subscriberProfile: { telegramUserId } }] : []),
        ],
      },
      select: { id: true },
    });
    const delivery = (again: boolean): BotReply => ({
      text: giftDeliveryText({ ...gift, hasFile: Boolean(gift.file) }, again),
      ...(gift.file ? { fileGiftId: gift.id } : {}),
    });
    if (existing) return delivery(true);

    const claim = await this.prisma.leadMagnetClaim.create({
      data: {
        leadMagnetId: gift.id,
        subscriberProfileId: profile?.id ?? null,
        telegramUserId,
        consentRecorded: true,
      },
    });
    await this.prisma.subscriberProfile.updateMany({
      where: { telegramUserId, workspaceId: gift.workspaceId },
      data: { botStarted: true, botOptedOut: false },
    });
    if (profile) await this.conversion.createLeadMagnetEvent(profile.id, gift.id);
    // S4-05: серія після подарунка — лише через бота клієнта. Повторне отримання
    // не перезапускає серію (unique на подарунок + людину).
    if (scope?.botConnectionId) {
      await this.prisma.giftSeriesEnrollment.createMany({
        data: [{ leadMagnetId: gift.id, botConnectionId: scope.botConnectionId, telegramUserId }],
        skipDuplicates: true,
      });
    }
    await this.redis.del(`lm_pending:${telegramUserId}`);
    await this.audit.log({
      workspaceId: gift.workspaceId,
      action: 'lead_magnet_claimed',
      entityType: 'lead_magnet',
      entityId: gift.id,
      metadata: { claimId: claim.id, subscriberProfileId: profile?.id ?? null, bot: scope ? 'client' : 'shared' },
    });

    return delivery(false);
  }

  // ── S4-03: файл подарунка ──────────────────────────────────────────
  //
  // Vercel пропускає не більше ~4.5 МБ за запит, тож файл іде частинами:
  // start → chunk × N (по порядку) → finish. Частини лежать у Redis до finish.

  private uploadKeys(uploadId: string) {
    return { meta: `lm_up:${uploadId}:meta`, chunks: `lm_up:${uploadId}:chunks` };
  }

  private async findGift(workspaceId: string, id: string) {
    const gift = await this.prisma.leadMagnet.findFirst({ where: { id, workspaceId }, select: { id: true, contentUrl: true, contentText: true } });
    if (!gift) throw new NotFoundException('Подарунок не знайдено');
    return gift;
  }

  private async loadUpload(workspaceId: string, giftId: string, uploadId: string): Promise<UploadMeta> {
    if (!/^[0-9a-f-]{36}$/.test(uploadId)) throw new BadRequestException('Завантаження не знайдено — почніть заново');
    const raw = await this.redis.get(this.uploadKeys(uploadId).meta);
    const meta = raw ? (JSON.parse(raw) as UploadMeta) : null;
    if (!meta || meta.giftId !== giftId || meta.workspaceId !== workspaceId) {
      throw new BadRequestException('Завантаження не знайдено або застаріло — почніть заново');
    }
    return meta;
  }

  async startFileUpload(workspaceId: string, giftId: string, input: GiftFileMeta) {
    await this.findGift(workspaceId, giftId);
    const meta: UploadMeta = {
      giftId,
      workspaceId,
      fileName: sanitizeGiftFileName(input.fileName),
      mimeType: input.mimeType.trim().toLowerCase() || 'application/octet-stream',
      sizeBytes: input.sizeBytes,
    };
    const error = validateGiftFileMeta(meta);
    if (error) throw new BadRequestException(error);
    const uploadId = randomUUID();
    await this.redis.set(this.uploadKeys(uploadId).meta, JSON.stringify(meta), 'EX', UPLOAD_TTL_SEC);
    return { uploadId, chunkSize: GIFT_FILE_CHUNK_BYTES, chunks: giftFileChunkCount(meta.sizeBytes) };
  }

  /** Повтор уже прийнятої частини (мережа обірвалась після запису) — не помилка. */
  async appendFileChunk(workspaceId: string, giftId: string, uploadId: string, index: number, base64: string) {
    const meta = await this.loadUpload(workspaceId, giftId, uploadId);
    const keys = this.uploadKeys(uploadId);
    const received = await this.redis.llen(keys.chunks);
    if (index < received) return { received };
    if (index > received) throw new BadRequestException('Частини файла прийшли не по порядку — почніть заново');
    if (index >= giftFileChunkCount(meta.sizeBytes)) throw new BadRequestException('Зайва частина файла');

    const chunk = Buffer.from(base64, 'base64');
    const isLast = index === giftFileChunkCount(meta.sizeBytes) - 1;
    const expected = isLast ? meta.sizeBytes - index * GIFT_FILE_CHUNK_BYTES : GIFT_FILE_CHUNK_BYTES;
    if (chunk.length !== expected) throw new BadRequestException('Частина файла пошкоджена — спробуйте ще раз');

    await this.redis.rpush(keys.chunks, chunk);
    await this.redis.expire(keys.chunks, UPLOAD_TTL_SEC);
    return { received: received + 1 };
  }

  async finishFileUpload(workspaceId: string, giftId: string, uploadId: string) {
    const meta = await this.loadUpload(workspaceId, giftId, uploadId);
    const keys = this.uploadKeys(uploadId);
    const parts = await this.redis.lrangeBuffer(keys.chunks, 0, -1);
    const data = Buffer.concat(parts);
    if (parts.length !== giftFileChunkCount(meta.sizeBytes) || data.length !== meta.sizeBytes) {
      throw new BadRequestException('Файл завантажився не повністю — спробуйте ще раз');
    }

    // Новий рядок, а не update: видача старого файла, що ще в дорозі, не запише
    // свій file_id до нового файла.
    await this.prisma.$transaction([
      this.prisma.leadMagnetFile.deleteMany({ where: { leadMagnetId: giftId } }),
      this.prisma.leadMagnetFile.create({
        data: { leadMagnetId: giftId, fileName: meta.fileName, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes, data },
      }),
    ]);
    await this.redis.del(keys.meta, keys.chunks);
    await this.audit.log({ workspaceId, action: 'lead_magnet_file_uploaded', entityType: 'lead_magnet', entityId: giftId, metadata: { fileName: meta.fileName, sizeBytes: meta.sizeBytes } });
    return { fileName: meta.fileName, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes };
  }

  async removeFile(workspaceId: string, giftId: string) {
    const gift = await this.findGift(workspaceId, giftId);
    if (!gift.contentUrl && !gift.contentText) {
      throw new BadRequestException('Файл — єдиний матеріал подарунка. Спершу додайте посилання чи текст або завантажте інший файл.');
    }
    await this.prisma.leadMagnetFile.deleteMany({ where: { leadMagnetId: giftId } });
    await this.audit.log({ workspaceId, action: 'lead_magnet_file_removed', entityType: 'lead_magnet', entityId: giftId });
    return { ok: true };
  }

  /**
   * Надсилає файл подарунка. Перший раз — байтами з бази, далі за file_id
   * від Telegram. Якщо file_id перестав працювати (наприклад, змінили бота) —
   * ще раз байтами.
   */
  async sendGiftFile(chatId: number | string, giftId: string, sender?: GiftFileSender): Promise<void> {
    const via: GiftFileSender = sender ?? {
      botKey: giftBotKey(null),
      send: (to, f) => this.telegram.sendDocument(to, f),
    };
    const file = await this.prisma.leadMagnetFile.findUnique({
      where: { leadMagnetId: giftId },
      select: { id: true, telegramFileId: true, telegramFileBot: true },
    });
    if (!file) return;
    const fileId = reusableFileId(file, via.botKey);
    if (fileId) {
      try {
        await via.send(chatId, { fileId });
        return;
      } catch (err) {
        this.logger.warn(`Gift file_id rejected, re-uploading: ${String(err)}`);
      }
    }
    const full = await this.prisma.leadMagnetFile.findUnique({ where: { id: file.id }, select: { data: true, fileName: true } });
    if (!full) return;
    const newFileId = await via.send(chatId, { data: Buffer.from(full.data), fileName: full.fileName });
    if (newFileId) {
      await this.prisma.leadMagnetFile.updateMany({
        where: { id: file.id },
        data: { telegramFileId: newFileId, telegramFileBot: via.botKey },
      });
    }
  }

  /** Старий сценарій: людина надіслала слово згоди замість натискання кнопки. */
  async handleConsentMessage(telegramUserId: string, text: string): Promise<BotReply | null> {
    if (text.trim().toUpperCase() !== CONSENT_KEYWORD) return null;
    const pending = await this.redis.get(`lm_pending:${telegramUserId}`);
    if (!pending) return null;
    const { slug } = JSON.parse(pending) as { slug: string };
    return this.handleClaim(telegramUserId, slug);
  }

  /**
   * S4-02: людина прийшла в спільний бот по подарунок — їй не показуємо адмінське
   * меню. Ознаки: забирала подарунок або щойно відкрила його в боті.
   */
  async isGiftRecipient(telegramUserId: string): Promise<boolean> {
    if (!telegramUserId) return false;
    if (await this.redis.exists(`lm_pending:${telegramUserId}`)) return true;
    const claim = await this.prisma.leadMagnetClaim.findFirst({ where: { telegramUserId }, select: { id: true } });
    return Boolean(claim);
  }
}
