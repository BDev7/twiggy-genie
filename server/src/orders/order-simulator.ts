import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { config } from '../config';
import { OrdersService } from './orders.service';

/**
 * Drives orders through PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED.
 * Each order stores when its next transition is due; this ticker applies due transitions
 * and publishes events. Reads also call advance(), so status is correct even right after
 * a restart or if the ticker is disabled (e.g. in tests).
 */
@Injectable()
export class OrderSimulator implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('OrderSimulator');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly orders: OrdersService) {}

  onApplicationBootstrap() {
    if (!config.simulator.enabled) return;
    this.timer = setInterval(() => void this.tick(), config.simulator.tickMs);
    this.timer.unref();
    this.log.log(`Running every ${config.simulator.tickMs}ms at ${config.simulator.timeScale}x speed`);
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.orders.advanceDue();
    } catch (e) {
      this.log.warn(`Tick failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
