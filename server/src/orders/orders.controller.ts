import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, AuthedRequest, CurrentUser } from '../auth/auth.guard';
import { parseOrThrow } from '../common/validation';
import type { UserEntity } from '../database/entities';
import { OrderEventsBus } from './order-events';
import { cancelOrderSchema, placeOrderSchema } from './orders.schemas';
import { OrdersService } from './orders.service';

@UseGuards(AuthGuard)
@Controller('api/orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly bus: OrderEventsBus,
  ) {}

  @Post('preview')
  @HttpCode(200)
  preview(@CurrentUser() user: UserEntity) {
    return this.orders.preview(user);
  }

  @Post()
  place(@CurrentUser() user: UserEntity, @Body() body: unknown) {
    return this.orders.place(user, parseOrThrow(placeOrderSchema, body));
  }

  @Get()
  list(@CurrentUser() user: UserEntity, @Query('limit') limit?: string) {
    return this.orders.list(user, Math.min(Math.max(Number(limit) || 10, 1), 50));
  }

  /** G3: live status updates for all of the user's orders, as Server-Sent Events. */
  @Get('stream')
  stream(@Req() req: AuthedRequest, @Res() res: Response) {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write(`event: ready\ndata: {}\n\n`);
    const unsubscribe = this.bus.subscribe(req.user.id, async (e) => {
      try {
        const order = await this.orders.get(req.user, e.orderId);
        res.write(`event: order\ndata: ${JSON.stringify(order)}\n\n`);
      } catch {
        /* order vanished; ignore */
      }
    });
    const ping = setInterval(() => res.write(`: ping\n\n`), 20_000);
    req.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  }

  @Get(':id')
  get(@CurrentUser() user: UserEntity, @Param('id') id: string) {
    return this.orders.get(user, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: UserEntity, @Param('id') id: string, @Body() body: unknown) {
    const { reason } = parseOrThrow(cancelOrderSchema, { ...(body as object), order_id: id });
    return this.orders.cancel(user, id, reason);
  }
}
