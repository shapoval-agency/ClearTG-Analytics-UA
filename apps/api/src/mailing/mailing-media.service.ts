import { BadRequestException, Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeGiftFileName } from '../lead-magnet/lead-magnet-content';
import {
  MAILING_MEDIA_CHUNK_BYTES,
  mailingMediaChunkCount,
  mailingMediaKind,
  validateMailingMediaMeta,
} from './mailing-content';

const UPLOAD_TTL_SEC = 60 * 60;

interface UploadMeta {
  workspaceId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

/**
 * Картинка або файл для розсилки. Vercel не пропускає великі запити, тож файл
 * іде частинами по 512 КБ через Redis (як файл подарунка). Після finish
 * з'являється рядок bot_mailing_media, його id передається у створення розсилки.
 */
@Injectable()
export class MailingMediaService implements OnModuleDestroy {
  private redis: Redis;

  constructor(private prisma: PrismaService, config: ConfigService) {
    this.redis = new Redis(config.get<string>('REDIS_URL') ?? 'redis://localhost:6379', { lazyConnect: true });
  }

  async onModuleDestroy() {
    this.redis.disconnect();
  }

  private keys(uploadId: string) {
    return { meta: `mailing_upload:${uploadId}:meta`, chunks: `mailing_upload:${uploadId}:chunks` };
  }

  private async load(workspaceId: string, uploadId: string): Promise<UploadMeta> {
    if (!/^[0-9a-f-]{36}$/.test(uploadId)) throw new BadRequestException('Завантаження не знайдено — почніть заново');
    const raw = await this.redis.get(this.keys(uploadId).meta);
    const meta = raw ? (JSON.parse(raw) as UploadMeta) : null;
    if (!meta || meta.workspaceId !== workspaceId) {
      throw new BadRequestException('Завантаження не знайдено або застаріло — почніть заново');
    }
    return meta;
  }

  async start(workspaceId: string, input: { fileName: string; mimeType: string; sizeBytes: number }) {
    const meta: UploadMeta = {
      workspaceId,
      fileName: sanitizeGiftFileName(input.fileName),
      mimeType: input.mimeType.trim().toLowerCase() || 'application/octet-stream',
      sizeBytes: input.sizeBytes,
    };
    const error = validateMailingMediaMeta(meta);
    if (error) throw new BadRequestException(error);
    const uploadId = randomUUID();
    await this.redis.set(this.keys(uploadId).meta, JSON.stringify(meta), 'EX', UPLOAD_TTL_SEC);
    return { uploadId, chunkSize: MAILING_MEDIA_CHUNK_BYTES, chunks: mailingMediaChunkCount(meta.sizeBytes) };
  }

  /** Повтор уже прийнятої частини — не помилка. */
  async chunk(workspaceId: string, uploadId: string, index: number, base64: string) {
    const meta = await this.load(workspaceId, uploadId);
    const keys = this.keys(uploadId);
    const total = mailingMediaChunkCount(meta.sizeBytes);
    const received = await this.redis.llen(keys.chunks);
    if (index < received) return { received };
    if (index > received) throw new BadRequestException('Частини файла прийшли не по порядку — почніть заново');
    if (index >= total) throw new BadRequestException('Зайва частина файла');
    const data = Buffer.from(base64, 'base64');
    const expected = index === total - 1 ? meta.sizeBytes - index * MAILING_MEDIA_CHUNK_BYTES : MAILING_MEDIA_CHUNK_BYTES;
    if (data.length !== expected) throw new BadRequestException('Частина файла пошкоджена — спробуйте ще раз');
    await this.redis.rpush(keys.chunks, data);
    await this.redis.expire(keys.chunks, UPLOAD_TTL_SEC);
    return { received: received + 1 };
  }

  async finish(workspaceId: string, uploadId: string) {
    const meta = await this.load(workspaceId, uploadId);
    const keys = this.keys(uploadId);
    const parts = await this.redis.lrangeBuffer(keys.chunks, 0, -1);
    const data = Buffer.concat(parts);
    if (parts.length !== mailingMediaChunkCount(meta.sizeBytes) || data.length !== meta.sizeBytes) {
      throw new BadRequestException('Файл завантажився не повністю — спробуйте ще раз');
    }
    const media = await this.prisma.botMailingMedia.create({
      data: { workspaceId, fileName: meta.fileName, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes, data },
      select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
    });
    await this.redis.del(keys.meta, keys.chunks);
    return { ...media, kind: mailingMediaKind(media.mimeType, media.sizeBytes) };
  }
}
