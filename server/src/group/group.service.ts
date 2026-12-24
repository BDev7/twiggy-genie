import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { CartService } from '../cart/cart.service';
import { CatalogService } from '../catalog/catalog.service';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import { CartEntity, CartItemEntity, GroupOrderEntity, GroupOrderItemEntity, UserEntity } from '../database/entities';

const GROUP_TTL_MS = 3 * 3600_000;
const MAX_LINES = 60;

export const createGroupSchema = z.object({
  restaurant_id: z.string().regex(/^R\d{3,}$/),
  note: z.string().trim().max(140).optional(),
});
export const groupItemSchema = z.object({
  participant_key: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'participant_key must be a random 16-64 char id'),
  participant_name: z.string().trim().min(1).max(40),
  dish_id: z.string().regex(/^D\d{4,}$/),
  quantity: z.number().int().min(0).max(20),
});

/**
 * Group orders (bonus). The host opens a group for one restaurant and shares the link;
 * anyone with the link adds dishes under their name; the host locks it and moves everything
 * into their own cart, then orders through the normal preview → "yes" flow.
 *
 * Safety: the order is placed and delivered under the host's account, so every dish is checked
 * against the HOST's diet and allergens, both when a friend adds it and again at checkout.
 */
@Injectable()
export class GroupOrderService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly catalog: CatalogService,
    private readonly cart: CartService,
  ) {}

  async create(host: UserEntity, input: z.infer<typeof createGroupSchema>) {
    await this.catalog.ensureLoaded();
    const r = this.catalog.getRestaurant(input.restaurant_id);
    this.catalog.assertCanOrderFrom(r, host);
    const id = randomBytes(12).toString('base64url');
    await this.ds.getRepository(GroupOrderEntity).insert({
      id,
      hostUserId: host.id,
      restaurantId: r.id,
      status: 'OPEN',
      note: input.note ?? null,
      expiresAt: new Date(Date.now() + GROUP_TTL_MS),
    });
    return this.view(id, host.id);
  }

  private async lockGroup(m: EntityManager, id: string): Promise<GroupOrderEntity> {
    const g = await m.getRepository(GroupOrderEntity).createQueryBuilder('g').setLock('pessimistic_write').where('g.id = :id', { id }).getOne();
    if (!g) throw new CommerceError('NOT_FOUND', 'Group order not found');
    return g;
  }

  private assertOpen(g: GroupOrderEntity) {
    if (g.status !== 'OPEN') throw new CommerceError('VALIDATION_ERROR', `This group order is ${g.status.toLowerCase().replace('_', ' ')}; it no longer takes dishes.`);
    if (g.expiresAt.getTime() < Date.now()) throw new CommerceError('VALIDATION_ERROR', 'This group order link has expired.');
  }

  /** Anyone with the link: set their quantity of a dish (0 removes it). */
  async setItem(id: string, input: z.infer<typeof groupItemSchema>) {
    await this.catalog.ensureLoaded();
    await this.ds.transaction(async (m) => {
      const g = await this.lockGroup(m, id);
      this.assertOpen(g);
      const dish = this.catalog.getDish(input.dish_id);
      if (dish.restaurantId !== g.restaurantId) throw new CommerceError('VALIDATION_ERROR', 'That dish is from a different restaurant.');
      const repo = m.getRepository(GroupOrderItemEntity);
      if (input.quantity === 0) {
        await repo.delete({ groupId: id, participantKey: input.participant_key, dishId: dish.id });
        return;
      }
      const host = await m.getRepository(UserEntity).findOneOrFail({ where: { id: g.hostUserId } });
      const v = this.catalog.violationsFor(dish, { diet: host.diet, allergens: host.allergens });
      if (v.length) {
        throw new CommerceError(v.some((x) => x.kind === 'allergen') ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION', `Can't add ${dish.name}: the host's profile doesn't allow it (${v.map((x) => x.message).join(' ')})`);
      }
      const lines = await repo.count({ where: { groupId: id } });
      const existing = await repo.findOne({ where: { groupId: id, participantKey: input.participant_key, dishId: dish.id } });
      if (!existing && lines >= MAX_LINES) throw new CommerceError('QUANTITY_LIMIT', 'This group order is full.');
      await m.query(
        `INSERT INTO group_order_items (group_id, participant_name, participant_key, dish_id, quantity) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (group_id, participant_key, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity, participant_name = EXCLUDED.participant_name`,
        [id, input.participant_name, input.participant_key, dish.id, input.quantity],
      );
      await m.update(GroupOrderEntity, { id }, { updatedAt: new Date() });
    });
    return this.view(id);
  }

  /** Host only: lock the group and move every dish into the host's cart (replacing it). */
  async checkout(host: UserEntity, id: string) {
    await this.catalog.ensureLoaded();
    await this.ds.transaction(async (m) => {
      const g = await this.lockGroup(m, id);
      if (g.hostUserId !== host.id) throw new CommerceError('NOT_FOUND', 'Group order not found');
      this.assertOpen(g);
      const items = await m.getRepository(GroupOrderItemEntity).find({ where: { groupId: id } });
      if (!items.length) throw new CommerceError('CART_EMPTY', 'Nobody has added anything yet.');
      const totals = new Map<string, number>();
      for (const i of items) totals.set(i.dishId, (totals.get(i.dishId) ?? 0) + i.quantity);
      const r = this.catalog.getRestaurant(g.restaurantId);
      this.catalog.assertCanOrderFrom(r, host);
      for (const [dishId, qty] of totals) {
        const d = this.catalog.getDish(dishId);
        if (qty > config.commerce.maxQuantityPerLine) throw new CommerceError('QUANTITY_LIMIT', `${qty} × ${d.name} is over the ${config.commerce.maxQuantityPerLine}-per-dish limit.`);
        if (this.catalog.violationsFor(d, { diet: host.diet, allergens: host.allergens }).length) {
          throw new CommerceError('DIET_VIOLATION', `${d.name} no longer fits your profile; ask whoever added it to remove it.`);
        }
      }
      const cart = await this.cart.lockCart(m, host.id);
      await m.delete(CartItemEntity, { cartId: cart.id });
      for (const [dishId, qty] of totals) await m.insert(CartItemEntity, { cartId: cart.id, dishId, quantity: qty });
      await m.update(CartEntity, { id: cart.id }, { restaurantId: g.restaurantId });
      await m.update(GroupOrderEntity, { id }, { status: 'CHECKED_OUT' });
    });
    return { group: await this.view(id, host.id), cart: await this.cart.view(host), next_step: 'Review the cart, then preview and confirm the order as usual.' };
  }

  async cancel(host: UserEntity, id: string) {
    const r = await this.ds.getRepository(GroupOrderEntity).update({ id, hostUserId: host.id, status: 'OPEN' }, { status: 'CANCELLED' });
    if (!r.affected) throw new CommerceError('NOT_FOUND', 'No open group order with that id');
    return this.view(id, host.id);
  }

  async listForHost(host: UserEntity) {
    const rows = await this.ds.getRepository(GroupOrderEntity).find({ where: { hostUserId: host.id }, order: { createdAt: 'DESC' }, take: 5 });
    return Promise.all(rows.map((g) => this.view(g.id, host.id)));
  }

  /** Public view (anyone with the link). Shows first names and dishes, nothing else about the host. */
  async view(id: string, viewerUserId?: string) {
    await this.catalog.ensureLoaded();
    const g = await this.ds.getRepository(GroupOrderEntity).findOne({ where: { id } });
    if (!g) throw new CommerceError('NOT_FOUND', 'Group order not found');
    const host = await this.ds.getRepository(UserEntity).findOneOrFail({ where: { id: g.hostUserId } });
    const r = this.catalog.getRestaurant(g.restaurantId);
    const items = await this.ds.getRepository(GroupOrderItemEntity).find({ where: { groupId: id }, order: { addedAt: 'ASC', id: 'ASC' } });
    const byPerson = new Map<string, { name: string; key: string; items: { dish_id: string; name: string; quantity: number; line_total: number }[] }>();
    for (const i of items) {
      const d = this.catalog.getDish(i.dishId);
      const p = byPerson.get(i.participantKey) ?? { name: i.participantName, key: i.participantKey, items: [] };
      p.items.push({ dish_id: d.id, name: d.name, quantity: i.quantity, line_total: d.price * i.quantity });
      byPerson.set(i.participantKey, p);
    }
    const menu = (await this.catalog.menu(host, { restaurant_id: r.id })).dishes;
    const expired = g.expiresAt.getTime() < Date.now();
    return {
      id: g.id,
      status: expired && g.status === 'OPEN' ? 'EXPIRED' : g.status,
      is_host: viewerUserId === g.hostUserId,
      host_first_name: host.name.split(' ')[0],
      note: g.note,
      restaurant: { id: r.id, name: r.name, cuisine: r.cuisine },
      rules: `Dishes are checked against the host's profile (${host.diet}${host.allergens.length ? `, no ${host.allergens.join(', ').replace(/_/g, ' ')}` : ''}).`,
      expires_at: g.expiresAt.toISOString(),
      participants: [...byPerson.values()].map((p) => ({ name: p.name, items: p.items, subtotal: p.items.reduce((s, x) => s + x.line_total, 0) })),
      total: items.reduce((s, i) => s + this.catalog.getDish(i.dishId).price * i.quantity, 0),
      menu: menu.map((d) => ({ id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens })),
    };
  }
}
