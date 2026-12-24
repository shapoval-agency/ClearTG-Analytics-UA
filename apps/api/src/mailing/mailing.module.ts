import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { MailingController } from './mailing.controller';
import { MailingService, MAILING_QUEUE } from './mailing.service';
import { MailingProcessor } from './mailing.processor';
import { ClientBotModule } from '../client-bot/client-bot.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [BullModule.registerQueue({ name: MAILING_QUEUE }), ClientBotModule, AuditModule],
  controllers: [MailingController],
  providers: [MailingService, MailingProcessor],
})
export class MailingModule {}
