import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { IsBoolean, IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { RequiresWorkspace } from '../common/decorators/auth.decorator';
import { CurrentUser, WorkspaceId, type AuthUser } from '../common/decorators/user.decorator';
import { MailingService } from './mailing.service';
import { MAILING_MAX_TEXT } from './mailing-content';

class MailingAudienceDto {
  @IsString() @MinLength(8) @MaxLength(40)
  botConnectionId!: string;

  /** { kind: 'all' | 'link' | 'campaign' | 'gift', id? } — перевіряє parseAudience. */
  @IsObject()
  audience!: Record<string, unknown>;
}

class CreateMailingDto extends MailingAudienceDto {
  @IsOptional() @IsString() @MaxLength(120)
  name?: string;

  @IsString() @MinLength(1) @MaxLength(MAILING_MAX_TEXT + 200)
  content!: string;

  @IsOptional() @IsBoolean()
  withUnsubscribe?: boolean;
}

/** S4-07…S4-10: розсилки через бота клієнта. */
@Controller('api/mailings')
@RequiresWorkspace()
export class MailingController {
  constructor(private mailings: MailingService) {}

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

  @Post(':id/cancel')
  cancel(@WorkspaceId() workspaceId: string, @CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.mailings.cancel(workspaceId, id, user?.id);
  }
}
