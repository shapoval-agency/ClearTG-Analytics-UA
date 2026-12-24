import { Module } from '@nestjs/common';
import { ClientBotConnectionController } from './client-bot-connection.controller';
import { ClientBotConnectionService } from './client-bot-connection.service';
import { ClientBotRuntimeService } from './client-bot-runtime.service';
import { TelegramModule } from '../telegram/telegram.module';
import { LeadMagnetModule } from '../lead-magnet/lead-magnet.module';

@Module({
  imports: [TelegramModule, LeadMagnetModule],
  controllers: [ClientBotConnectionController],
  providers: [ClientBotConnectionService, ClientBotRuntimeService],
  exports: [ClientBotConnectionService, ClientBotRuntimeService],
})
export class ClientBotModule {}
