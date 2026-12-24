import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { DataSource, EntityManager, In, IsNull, LessThanOrEqual, Not } from 'typeorm';
import { CartService } from '../cart/cart.service';
import { CatalogService } from '../catalog/catalog.service';
import { travelMinutes } from '../catalog/geo';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import {
  CartEntity,
  CartItemEntity,
  CartSnapshotLine,
  OrderConfirmationEntity,
  OrderEntity,
  OrderEventEntity,
  OrderItemEntity,
  OrderStatus,
  UserEntity,
} from '../database/entities';
import { CANCELLABLE, NEXT_STATUS, nextTransitionAt, realMs, simMinutesIn } from './lifecycle';
import { OrderEventsBus, OrderStatusEvent } from './order-events';
import type { PlaceOrderInput } from './orders.schemas';

const ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function orderId(): string {
  const bytes = randomBytes(8);
  return 'TWG-' + [...bytes].map((b) => ID_ALPHABET[b % ID_ALPHABET.length]).join('');
}

/** Deterministic fingerprint of what the user agreed to: restaurant, lines, address. */
export function cartHash(restaurantId: string, lines: CartSnapshotLine[], address: string): string {
  const canonical = JSON.stringify({
    restaurantId,
    address,
    lines: [...lines].sort((a, b) => a.dishId.localeCompare(b.dishId)).map((l) => [l.dishId, l.quantity, l.unitPrice]),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

@Injectable()
export class OrdersService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly catalog: CatalogService,
    private readonly cart: CartService,
    private readonly bus: OrderEventsBus,
  ) {}

  /** Validates the current cart and returns its lines; throws if it can't be ordered. */
  private async validatedCart(m: EntityManager, user: UserEntity) {
    const cart = await this.cart.lockCart(m, user.id);
    const items = await this.cart.loadItems(m, cart.id);
    if (!items.length || !cart.restaurantId) throw new CommerceError('CART_EMPTY', 'The cart is empty. Add dishes first.');
    const restaurant = this.catalog.getRestaurant(cart.restaurantId);
    this.catalog.assertCanOrderFrom(restaurant, user);
    const lines: CartSnapshotLine[] = items.map((i) => {
      const d = this.catalog.getDish(i.dishId);
      const v = this.catalog.violationsFor(d, { diet: user.diet, allergens: user.allergens });
      if (v.length) {
        throw new CommerceError(v.some((x) => x.kind === 'allergen') ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION', `Cannot order: ${v.map((x) => x.message).join(' ')}`, {
          dish_id: d.id,
        });
      }
      return { dishId: d.id, name: d.name, quantity: i.quantity, unitPrice: d.price };
    });
    const total = lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
    const prep = Math.max(...lines.map((l) => this.catalog.getDish(l.dishId).prepMinutes));
    const travel = travelMinutes(this.catalog.distanceKm(restaurant, user));
    return { cart, restaurant, lines, total, prep, travel };
  }

  /**
   * preview_order: freezes the cart into a short-lived, single-use confirmation id.
   * This is the only way to mint one, and it is bound to this user and this exact cart.
   */
  async preview(user: UserEntity) {
    return this.ds.transaction(async (m) => {
      const { restaurant, lines, total, prep, travel } = await this.validatedCart(m, user);
      const reasons = this.cart.extraConfirmationReasons(user, total);
      const id = `cnf_${randomBytes(16).toString('base64url')}`;
      const expiresAt = new Date(Date.now() + config.commerce.confirmationTtlSeconds * 1000);
      // Only the newest preview is valid: expire any earlier unused ones.
      await m.update(OrderConfirmationEntity, { userId: user.id, usedAt: IsNull(), expiresAt: Not(LessThanOrEqual(new Date())) }, { expiresAt: new Date() });
      await m.insert(OrderConfirmationEntity, {
        id,
        userId: user.id,
        restaurantId: restaurant.id,
        cartSnapshot: lines,
        cartHash: cartHash(restaurant.id, lines, user.addressLine),
        total,
        requiresExtraConfirmation: reasons.length > 0,
        extraConfirmationReasons: reasons,
        expiresAt,
      });
      return {
        confirmation_id: id,
        expires_at: expiresAt.toISOString(),
        expires_in_seconds: config.commerce.confirmationTtlSeconds,
        restaurant: { id: restaurant.id, name: restaurant.name },
        items: lines.map((l) => ({ dish_id: l.dishId, name: l.name, quantity: l.quantity, unit_price: l.unitPrice, line_total: l.unitPrice * l.quantity })),
        subtotal: total,
        delivery_fee: 0,
        total,
        eta_minutes: prep + travel,
        delivery_address: user.addressLine,
        requires_extra_confirmation: reasons.length > 0,
        extra_confirmation_reasons: reasons,
        next_step: reasons.length
          ? 'Show this preview, point out the reasons above, and ask the user to confirm again explicitly. Then call place_order with this confirmation_id and extra_confirmation=true.'
          : 'Show this preview and ask the user for an explicit yes. Only then call place_order with this confirmation_id.',
      };
    });
  }

  /**
   * place_order. Never succeeds without a valid, unexpired, unused confirmation id that
   * belongs to this user and still matches the cart byte-for-byte. All checks and the
   * write happen in one transaction with the confirmation row locked, so two concurrent
   * calls with the same id can produce at most one order (plus a unique index backs it).
   */
  async place(user: UserEntity, input: PlaceOrderInput) {
    const events: OrderStatusEvent[] = [];
    const result = await this.ds.transaction(async (m) => {
      const conf = await m
        .getRepository(OrderConfirmationEntity)
        .createQueryBuilder('c')
        .setLock('pessimistic_write')
        .where('c.id = :id AND c.user_id = :userId', { id: input.confirmation_id, userId: user.id })
        .getOne();
      if (!conf) {
        throw new CommerceError('CONFIRMATION_INVALID', 'Unknown confirmation_id. Call preview_order, show the preview to the user, and use the id it returns.');
      }
      if (conf.usedAt) {
        const existing = await m.findOne(OrderEntity, { where: { confirmationId: conf.id } });
        throw new CommerceError('CONFIRMATION_USED', 'This confirmation id was already used to place an order.', { order_id: existing?.id });
      }
      if (conf.expiresAt.getTime() <= Date.now()) {
        throw new CommerceError('CONFIRMATION_EXPIRED', 'This confirmation id has expired or was replaced by a newer preview. Call preview_order again and re-confirm with the user.');
      }

      const { cart, restaurant, lines, total, prep, travel } = await this.validatedCart(m, user);
      if (cartHash(restaurant.id, lines, user.addressLine) !== conf.cartHash) {
        throw new CommerceError('CART_CHANGED', 'The cart (or delivery address) changed after the preview. Call preview_order again and re-confirm with the user.');
      }
      if (conf.requiresExtraConfirmation && input.extra_confirmation !== true) {
        throw new CommerceError(
          'EXTRA_CONFIRMATION_REQUIRED',
          `This order needs a second explicit confirmation: ${conf.extraConfirmationReasons.join(' ')} Ask the user again; if they say yes, call place_order with extra_confirmation=true.`,
          { reasons: conf.extraConfirmationReasons, total },
        );
      }

      const now = new Date();
      const order = m.create(OrderEntity, {
        id: orderId(),
        userId: user.id,
        restaurantId: restaurant.id,
        confirmationId: conf.id,
        status: 'PLACED',
        total,
        deliveryAddress: user.addressLine,
        etaMinutes: prep + travel,
        prepMinutes: prep,
        travelMinutes: travel,
        nextTransitionAt: nextTransitionAt(now, 'PLACED', { prepMinutes: prep, travelMinutes: travel }),
        placedAt: now,
      });
      await m.save(order);
      await m.insert(
        OrderItemEntity,
        lines.map((l) => ({ orderId: order.id, dishId: l.dishId, name: l.name, unitPrice: l.unitPrice, quantity: l.quantity })),
      );
      await m.insert(OrderEventEntity, { orderId: order.id, status: 'PLACED', note: 'Order placed after user confirmation', at: now });
      await m.update(OrderConfirmationEntity, { id: conf.id }, { usedAt: now });
      await m.delete(CartItemEntity, { cartId: cart.id });
      await m.update(CartEntity, { id: cart.id }, { restaurantId: null });
      events.push({ userId: user.id, orderId: order.id, status: 'PLACED', at: now.toISOString() });
      return order.id;
    });
    events.forEach((e) => this.bus.publish(e));
    return this.get(user, result);
  }

  async get(user: UserEntity, rawId: string) {
    const id = rawId.trim().toUpperCase();
    await this.advance(id);
    const order = await this.ds.getRepository(OrderEntity).findOne({
      where: { id, userId: user.id },
      relations: { items: true, events: true },
    });
    // Another user's order looks exactly like a missing one.
    if (!order) throw new CommerceError('NOT_FOUND', `Order ${id} not found`);
    return this.view(order);
  }

  async list(user: UserEntity, limit = 5) {
    const recent = await this.ds.getRepository(OrderEntity).find({ where: { userId: user.id }, order: { placedAt: 'DESC' }, take: limit, select: { id: true } });
    const orders = [];
    for (const o of recent) orders.push(await this.get(user, o.id));
    return { orders };
  }

  /** Atomic compare-and-set: only succeeds if the order is still PLACED or ACCEPTED. */
  async cancel(user: UserEntity, id: string, reason?: string) {
    const orderIdNorm = id.trim().toUpperCase();
    await this.advance(orderIdNorm);
    const now = new Date();
    const res = await this.ds.query(
      `UPDATE orders SET status = 'CANCELLED', next_transition_at = NULL, cancel_reason = $3, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = ANY($4) RETURNING id`,
      [orderIdNorm, user.id, reason ?? 'Cancelled by user', [...CANCELLABLE]],
    );
    const updated = (Array.isArray(res[0]) ? res[0] : res) as { id: string }[];
    if (!updated.length) {
      const current = await this.ds.getRepository(OrderEntity).findOne({ where: { id: orderIdNorm, userId: user.id } });
      if (!current) throw new CommerceError('NOT_FOUND', `Order ${id} not found`);
      throw new CommerceError('CANNOT_CANCEL', `Order ${current.id} is ${current.status} and can no longer be cancelled (only PLACED or ACCEPTED orders can).`, {
        status: current.status,
      });
    }
    await this.ds.getRepository(OrderEventEntity).insert({ orderId: orderIdNorm, status: 'CANCELLED', note: reason ?? 'Cancelled by user', at: now });
    this.bus.publish({ userId: user.id, orderId: orderIdNorm, status: 'CANCELLED', at: now.toISOString() });
    return this.get(user, orderIdNorm);
  }

  /** Move one order forward through every transition that is due. Safe to call from anywhere. */
  async advance(id: string): Promise<void> {
    const events: OrderStatusEvent[] = [];
    await this.ds.transaction(async (m) => {
      const o = await m
        .getRepository(OrderEntity)
        .createQueryBuilder('o')
        .setLock('pessimistic_write')
        .where('o.id = :id', { id })
        .getOne();
      if (!o || !o.nextTransitionAt) return;
      let changed = false;
      while (o.nextTransitionAt && o.nextTransitionAt.getTime() <= Date.now()) {
        const next = NEXT_STATUS[o.status];
        if (!next) break;
        const at = o.nextTransitionAt;
        o.status = next;
        o.nextTransitionAt = nextTransitionAt(at, next, o);
        await m.insert(OrderEventEntity, { orderId: o.id, status: next, note: null, at });
        events.push({ userId: o.userId, orderId: o.id, status: next, at: at.toISOString() });
        changed = true;
      }
      if (changed) await m.update(OrderEntity, { id: o.id }, { status: o.status, nextTransitionAt: o.nextTransitionAt });
    });
    events.forEach((e) => this.bus.publish(e));
  }

  async advanceDue(): Promise<number> {
    const due = await this.ds.getRepository(OrderEntity).find({
      where: { nextTransitionAt: LessThanOrEqual(new Date()), status: Not(In(['DELIVERED', 'CANCELLED'])) },
      select: { id: true },
      take: 200,
    });
    for (const o of due) await this.advance(o.id);
    return due.length;
  }

  /** User's past orders, for "your usual from X?" (G2). */
  async usualOrders(userId: string) {
    const rows: { restaurant_id: string; name: string; dish_id: string; times: string }[] = await this.ds.query(
      `SELECT o.restaurant_id, oi.name, oi.dish_id, COUNT(*)::text AS times
         FROM orders o JOIN order_items oi ON oi.order_id = o.id
        WHERE o.user_id = $1 AND o.status <> 'CANCELLED'
        GROUP BY o.restaurant_id, oi.name, oi.dish_id
        ORDER BY COUNT(*) DESC, MAX(o.placed_at) DESC
        LIMIT 5`,
      [userId],
    );
    return rows.map((r) => ({ restaurant_id: r.restaurant_id, restaurant_name: this.catalog.getRestaurant(r.restaurant_id).name, dish_id: r.dish_id, dish_name: r.name, times: Number(r.times) }));
  }

  private view(o: OrderEntity) {
    const r = this.catalog.getRestaurant(o.restaurantId);
    const timeline = [...(o.events ?? [])].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id - b.id).map((e) => ({ status: e.status, at: e.at.toISOString() }));
    // Remaining simulated time, scaled to real time for the countdown.
    let remainingMs = 0;
    if (o.status !== 'DELIVERED' && o.status !== 'CANCELLED') {
      let s: OrderStatus | null = o.status;
      remainingMs = Math.max(0, (o.nextTransitionAt?.getTime() ?? Date.now()) - Date.now());
      s = NEXT_STATUS[s];
      while (s && NEXT_STATUS[s]) {
        remainingMs += realMs(simMinutesIn(s, o));
        s = NEXT_STATUS[s];
      }
    }
    return {
      order_id: o.id,
      status: o.status,
      restaurant: { id: r.id, name: r.name },
      items: (o.items ?? []).map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice, line_total: i.unitPrice * i.quantity })),
      total: o.total,
      delivery_address: o.deliveryAddress,
      eta_minutes: o.etaMinutes,
      placed_at: o.placedAt.toISOString(),
      estimated_delivery_at: o.status === 'CANCELLED' ? null : new Date(Date.now() + remainingMs).toISOString(),
      can_cancel: CANCELLABLE.has(o.status),
      cancel_reason: o.cancelReason,
      timeline,
      simulation: { time_scale: config.simulator.timeScale, note: `Simulated: time runs ${config.simulator.timeScale}x faster than the quoted ETA.` },
    };
  }
}
