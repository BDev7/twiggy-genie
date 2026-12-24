import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { AuthGuard, AuthedRequest } from '../auth/auth.guard';
import { CommerceError } from '../common/errors';
import { parseOrThrow } from '../common/validation';
import { GenieEvent, GenieService } from './genie.service';

const chatSchema = z.object({
  conversation_id: z.string().uuid().optional(),
  message: z.string().trim().min(1).max(1000),
});

@UseGuards(AuthGuard)
@Controller('api/genie')
export class GenieController {
  constructor(private readonly genie: GenieService) {}

  /** Streams one agent turn as Server-Sent Events (text deltas, tool calls, cart, done). */
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('chat')
  async chat(@Req() req: AuthedRequest, @Res() res: Response, @Body() body: unknown) {
    const { conversation_id, message } = parseOrThrow(chatSchema, body);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let open = true;
    req.on('close', () => (open = false));
    const emit = (e: GenieEvent) => {
      if (open) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    try {
      await this.genie.runTurn(req.user, req.authToken, conversation_id, message, emit);
    } catch (e) {
      emit({ type: 'error', message: e instanceof CommerceError ? e.message : 'Unexpected error' });
    }
    res.end();
  }

  @Get('conversations')
  list(@Req() req: AuthedRequest) {
    return this.genie.listConversations(req.user.id);
  }

  @Get('conversations/:id')
  get(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.genie.getConversation(req.user.id, id);
  }
}
