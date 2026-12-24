import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';

export interface OrderStatusEvent {
  userId: string;
  orderId: string;
  status: string;
  at: string;
}

/**
 * In-process pub/sub for order status changes, feeding the SSE streams (G3).
 * With more than one server instance this would become Postgres LISTEN/NOTIFY or Redis.
 */
@Injectable()
export class OrderEventsBus {
  private readonly emitter = new EventEmitter().setMaxListeners(1000);

  publish(e: OrderStatusEvent) {
    this.emitter.emit(`user:${e.userId}`, e);
  }

  subscribe(userId: string, fn: (e: OrderStatusEvent) => void): () => void {
    this.emitter.on(`user:${userId}`, fn);
    return () => this.emitter.off(`user:${userId}`, fn);
  }
}
