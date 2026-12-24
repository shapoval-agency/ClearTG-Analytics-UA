import { Module, forwardRef } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { SeriesController } from './series.controller';
import { SeriesService } from './series.service';
import { SeriesProcessor, SeriesScheduler, SERIES_QUEUE } from './series.processor';
import { ClientBotModule } from '../client-bot/client-bot.module';
import { TelegramModule } from '../telegram/telegram.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [BullModule.registerQueue({ name: SERIES_QUEUE }), ClientBotModule, forwardRef(() => TelegramModule), AuditModule],
  controllers: [SeriesController],
  providers: [SeriesService, SeriesProcessor, SeriesScheduler],
})
export class SeriesModule {}
