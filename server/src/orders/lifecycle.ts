import { config } from '../config';
import type { OrderStatus } from '../database/entities';

/** PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. CANCELLED is a side exit. */
export const NEXT_STATUS: Record<OrderStatus, OrderStatus | null> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
  DELIVERED: null,
  CANCELLED: null,
};

/** Cancelling is allowed until the kitchen starts cooking. */
export const CANCELLABLE: ReadonlySet<OrderStatus> = new Set(['PLACED', 'ACCEPTED']);

/** Simulated minutes an order spends in each status. */
export function simMinutesIn(status: OrderStatus, o: { prepMinutes: number; travelMinutes: number }): number {
  switch (status) {
    case 'PLACED':
      return 1;
    case 'ACCEPTED':
      return 2;
    case 'PREPARING':
      return o.prepMinutes;
    case 'OUT_FOR_DELIVERY':
      return o.travelMinutes;
    default:
      return 0;
  }
}

/** Simulated minutes → real milliseconds, using SIM_TIME_SCALE. */
export function realMs(simMinutes: number): number {
  return Math.round((simMinutes * 60_000) / Math.max(config.simulator.timeScale, 0.01));
}

export function nextTransitionAt(from: Date, status: OrderStatus, o: { prepMinutes: number; travelMinutes: number }): Date | null {
  return NEXT_STATUS[status] ? new Date(from.getTime() + realMs(simMinutesIn(status, o))) : null;
}
