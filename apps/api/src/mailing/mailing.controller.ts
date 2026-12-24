import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { IsBase64, IsBoolean, IsInt, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { RequiresWorkspace } from '../common/decorators/auth.decorator';
import { CurrentUser, WorkspaceId, type AuthUser } from '../common/decorators/user.decorator';
import { MailingService } from './mailing.service';
import { MailingMediaService } from './mailing-media.service';
import { MAILING_BUTTON_TEXT_MAX, MAILING_MAX_TEXT, MAILING_MEDIA_MAX_BYTES } from './mailing-content';

class MailingAudienceDto {
  @IsString() @MinLength(8) @MaxLength(40)
  botConnectionId!: string;

  /** { kind: 'all' | 'link' | 'campaign' | 'gift', id? } — перевіряє parseAudience. */
  @IsObject()
  audience!: Record<string, unknown>;
}

class MailingContentDto {
  @IsString() @MinLength(8) @MaxLength(40)
  botConnectionId!: string;

  @IsString() @MinLength(1) @MaxLength(MAILING_MAX_TEXT + 200)
  content!: string;

  @IsOptional() @IsBoolean()
  withUnsubscribe?: boolean;

  @IsOptional() @IsString() @MaxLength(40)
  mediaId?: string | null;

  @IsOptional() @IsString() @MaxLength(MAILING_BUTTON_TEXT_MAX + 10)
  buttonText?: string | null;

  @IsOptional() @IsString() @MaxLength(2000)
  buttonUrl?: string | null;
}

class CreateMailingDto extends MailingContentDto {
  @IsOptional() @IsString() @MaxLength(120)
  name?: string;

  /** { kind: 'all' | 'link' | 'campaign' | 'gift', id? } — перевіряє parseAudience. */
  @IsObject()
  audience!: Record<string, unknown>;

  @IsOptional() @IsISO8601()
  scheduledAt?: string | null;
}

class StartMediaDto {
  @IsString() @MinLength(1) @MaxLength(255)
  fileName!: string;

  @IsString() @MaxLength(127)
  mimeType!: string;

  @IsInt() @Min(1) @Max(MAILING_MEDIA_MAX_BYTES)
  sizeBytes!: number;
}

class MediaChunkDto {
  @IsUUID()
  uploadId!: string;

  @IsInt() @Min(0) @Max(1000)
  index!: number;

  @IsBase64() @MaxLength(800_000)
  data!: string;
}

class FinishMediaDto {
  @IsUUID()
  uploadId!: string;
}

/** S4-07…S4-10: розсилки через бота клієнта. */
@Controller('api/mailings')
@RequiresWorkspace()
export class MailingController {
  constructor(private mailings: MailingService, private media: MailingMediaService) {}

  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.mailings.list(workspaceId);
  }

  @Get('options')
  options(@WorkspaceId() workspaceId: string) {
    return this.mailings.options(workspaceId);
  }

  @Post('preview')
  preview(@WorkspaceId() workspaceId: string, @Body() dto: MailingAudienceDto) {
    return this.mailings.preview(workspaceId, dto.botConnectionId, dto.audience);
  }

  @Post()
  create(@WorkspaceId() workspaceId: string, @CurrentUser() user: AuthUser, @Body() dto: CreateMailingDto) {
    return this.mailings.create(workspaceId, user?.id, dto);
  }

  /** Те саме повідомлення — лише собі в Telegram. */
  @Post('test')
  test(@WorkspaceId() workspaceId: string, @CurrentUser() user: AuthUser, @Body() dto: MailingContentDto) {
    return this.mailings.sendTest(workspaceId, user?.id, dto);
  }

  @Post('media/start')
  startMedia(@WorkspaceId() workspaceId: string, @Body() dto: StartMediaDto) {
    return this.media.start(workspaceId, dto);
  }

  @Post('media/chunk')
  mediaChunk(@WorkspaceId() workspaceId: string, @Body() dto: MediaChunkDto) {
    return this.media.chunk(workspaceId, dto.uploadId, dto.index, dto.data);
  }

  @Post('media/finish')
  finishMedia(@WorkspaceId() workspaceId: string, @Body() dto: FinishMediaDto) {
    return this.media.finish(workspaceId, dto.uploadId);
  }

  @Post(':id/cancel')
  cancel(@WorkspaceId() workspaceId: string, @CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.mailings.cancel(workspaceId, id, user?.id);
  }
}
