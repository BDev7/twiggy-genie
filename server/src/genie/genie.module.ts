import { Module } from '@nestjs/common';
import { CHAT_MODEL, OpenAiCompatibleModel } from './chat-model';
import { GenieController } from './genie.controller';
import { GenieService } from './genie.service';

@Module({
  controllers: [GenieController],
  providers: [GenieService, { provide: CHAT_MODEL, useFactory: () => new OpenAiCompatibleModel() }],
})
export class GenieModule {}
