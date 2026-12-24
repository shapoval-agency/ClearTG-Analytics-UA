import { BadRequestException, Controller, Delete, Get, Post, Patch, Body, Param } from '@nestjs/common';
import { LeadMagnetService } from './lead-magnet.service';
import { RequiresWorkspace } from '../common/decorators/auth.decorator';
import { WorkspaceId } from '../common/decorators/user.decorator';
import { IsBase64, IsBoolean, IsInt, IsOptional, IsString, IsUrl, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';

class CreateLeadMagnetDto {
  @IsString()
  channelId!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  contentUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3500)
  contentText?: string;

  /** Inline-кнопка Telegram — до 64 символів, тримаємо коротко. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  buttonText?: string;

  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  consentText!: string;

  /** S4-03: файл завантажать одразу після створення. */
  @IsOptional()
  @IsBoolean()
  withFile?: boolean;
  /** S4-02: бот клієнта, що видає подарунок; null або "" — спільний бот. Не вказано — бот клієнта, якщо підключений. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  botConnectionId?: string | null;
}

class UpdateLeadMagnetDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120)
  name?: string;

  @IsOptional() @IsString() @MaxLength(1000)
  description?: string;

  /** Порожній рядок — прибрати посилання. */
  @IsOptional() @IsString() @MaxLength(2000)
  contentUrl?: string;

  @IsOptional() @IsString() @MaxLength(3500)
  contentText?: string;

  @IsOptional() @IsString() @MaxLength(40)
  buttonText?: string;

  @IsOptional() @IsString() @MinLength(10) @MaxLength(1000)
  consentText?: string;

  @IsOptional() @IsBoolean()
  isActive?: boolean;
  /** S4-02: null або "" — спільний бот. */
  @IsOptional() @IsString() @MaxLength(40)
  botConnectionId?: string | null;
}

class StartFileUploadDto {
  @IsString() @MinLength(1) @MaxLength(255)
  fileName!: string;

  @IsString() @MaxLength(127)
  mimeType!: string;

  @IsInt() @Min(1) @Max(50 * 1024 * 1024)
  sizeBytes!: number;
}

class FileChunkDto {
  @IsUUID()
  uploadId!: string;

  @IsInt() @Min(0) @Max(1000)
  index!: number;

  /** ~700 КБ base64 на частину 512 КБ. */
  @IsBase64() @MaxLength(800_000)
  data!: string;
}

class FinishFileUploadDto {
  @IsUUID()
  uploadId!: string;
}

class PublishLeadMagnetDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  text!: string;
}

@Controller('api/lead-magnets')
export class LeadMagnetController {
  constructor(private leadMagnet: LeadMagnetService) {}

  @RequiresWorkspace()
  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.leadMagnet.list(workspaceId);
  }

  @RequiresWorkspace()
  @Post()
  create(@Body() dto: CreateLeadMagnetDto, @WorkspaceId() workspaceId: string) {
    return this.leadMagnet.create(workspaceId, dto);
  }

  @RequiresWorkspace()
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateLeadMagnetDto, @WorkspaceId() workspaceId: string) {
    if (dto.contentUrl?.trim() && !/^https?:\/\/\S+$/i.test(dto.contentUrl.trim())) {
      throw new BadRequestException('Посилання на матеріал має починатися з https://');
    }
    return this.leadMagnet.update(workspaceId, id, dto);
  }

  @RequiresWorkspace()
  @Get(':id/stats')
  stats(@Param('id') id: string, @WorkspaceId() workspaceId: string) {
    return this.leadMagnet.getStats(workspaceId, id);
  }

  @RequiresWorkspace()
  @Post(':id/publish')
  publish(@Param('id') id: string, @Body() dto: PublishLeadMagnetDto, @WorkspaceId() workspaceId: string) {
    return this.leadMagnet.publishToChannel(workspaceId, id, dto.text);
  }

  // S4-03: файл частинами (див. LeadMagnetService.startFileUpload).
  @RequiresWorkspace()
  @Post(':id/file/start')
  startFile(@Param('id') id: string, @Body() dto: StartFileUploadDto, @WorkspaceId() workspaceId: string) {
    return this.leadMagnet.startFileUpload(workspaceId, id, dto);
  }

  @RequiresWorkspace()
  @Post(':id/file/chunk')
  fileChunk(@Param('id') id: string, @Body() dto: FileChunkDto, @WorkspaceId() workspaceId: string) {
    return this.leadMagnet.appendFileChunk(workspaceId, id, dto.uploadId, dto.index, dto.data);
  }

  @RequiresWorkspace()
  @Post(':id/file/finish')
  finishFile(@Param('id') id: string, @Body() dto: FinishFileUploadDto, @WorkspaceId() workspaceId: string) {
    return this.leadMagnet.finishFileUpload(workspaceId, id, dto.uploadId);
  }

  @RequiresWorkspace()
  @Delete(':id/file')
  removeFile(@Param('id') id: string, @WorkspaceId() workspaceId: string) {
    return this.leadMagnet.removeFile(workspaceId, id);
  }
}
