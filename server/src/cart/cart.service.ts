import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { CatalogService } from '../catalog/catalog.service';
import { travelMinutes } from '../catalog/geo';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import { CartEntity, CartItemEntity, UserEntity } from '../database/entities';
import type { AddToCartInput } from './cart.schemas';

export interface CartLineView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
}

export interface CartView {
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: CartLineView[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  delivery_address: string;
  budget: number | null;
  over_budget: boolean;
  /** True when placing this would need a second explicit "yes" (above ₹2,000 or above budget). */
  needs_extra_confirmation: boolean;
  warnings: string[];
}

@Injectable()
export class CartService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly catalog: CatalogService,
  ) {}

  /** Row-locks the user's cart for the rest of the transaction, creating it if needed. */
  async lockCart(m: EntityManager, userId: string): Promise<CartEntity> {
    await m.query(`INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [userId]);
    return m
      .getRepository(CartEntity)
      .createQueryBuilder('c')
      .setLock('pessimistic_write')
      .where('c.user_id = :userId', { userId })
      .getOneOrFail();
  }

  async loadItems(m: EntityManager, cartId: string): Promise<CartItemEntity[]> {
    return m.getRepository(CartItemEntity).find({ where: { cartId }, order: { addedAt: 'ASC', dishId: 'ASC' } });
  }

  async view(user: UserEntity): Promise<CartView> {
    return this.ds.transaction(async (m) => {
      const cart = await this.lockCart(m, user.id);
      return this.buildView(user, cart, await this.loadItems(m, cart.id));
    });
  }

  /**
   * add_to_cart. Every rule is checked here, in code, before anything is written:
   * dish exists, restaurant open and delivering, diet + allergens, one restaurant per cart,
   * quantity limits. The model cannot talk its way past any of them.
   */
  async addItem(user: UserEntity, input: AddToCartInput): Promise<CartView> {
    await this.catalog.ensureLoaded();
    const dish = this.catalog.getDish(input.dish_id);
    const restaurant = this.catalog.getRestaurant(dish.restaurantId);
    const mode = input.mode ?? 'add';
    const qty = input.quantity ?? 1;
    if (mode === 'add' && qty < 1) throw new CommerceError('VALIDATION_ERROR', 'quantity must be at least 1 when mode is "add"');

    return this.ds.transaction(async (m) => {
      const cart = await this.lockCart(m, user.id);
      let items = await this.loadItems(m, cart.id);
      const existing = items.find((i) => i.dishId === dish.id);
      const newQty = mode === 'set' ? qty : (existing?.quantity ?? 0) + qty;

      // Removing is always allowed, even if the dish has since become unavailable.
      if (newQty === 0) {
        if (existing) await m.delete(CartItemEntity, { cartId: cart.id, dishId: dish.id });
        items = items.filter((i) => i.dishId !== dish.id);
        if (!items.length) await m.update(CartEntity, { id: cart.id }, { restaurantId: null });
        return this.buildView(user, { ...cart, restaurantId: items.length ? cart.restaurantId : null }, items);
      }

      if (newQty > config.commerce.maxQuantityPerLine) {
        throw new CommerceError('QUANTITY_LIMIT', `At most ${config.commerce.maxQuantityPerLine} of one dish per order.`);
      }
      const violations = this.catalog.violationsFor(dish, { diet: user.diet, allergens: user.allergens });
      if (violations.length) {
        const allergen = violations.find((v) => v.kind === 'allergen');
        throw new CommerceError(
          allergen ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION',
          `Not added: ${violations.map((v) => v.message).join(' ')} Search for a safe alternative instead.`,
          { dish_id: dish.id, violations: violations.map((v) => v.message) },
        );
      }
      this.catalog.assertCanOrderFrom(restaurant, user);

      if (cart.restaurantId && cart.restaurantId !== restaurant.id && items.length) {
        if (!input.replace_cart) {
          const current = this.catalog.getRestaurant(cart.restaurantId);
          throw new CommerceError(
            'CART_RESTAURANT_CONFLICT',
            `Your cart has dishes from ${current.name}. A cart can only hold one restaurant. Ask the user before calling again with replace_cart=true.`,
            { cart_restaurant_id: current.id, dish_restaurant_id: restaurant.id },
          );
        }
        await m.delete(CartItemEntity, { cartId: cart.id });
        items = [];
      }

      await m.query(
        `INSERT INTO cart_items (cart_id, dish_id, quantity) VALUES ($1, $2, $3)
         ON CONFLICT (cart_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [cart.id, dish.id, newQty],
      );
      await m.update(CartEntity, { id: cart.id }, { restaurantId: restaurant.id });
      return this.buildView(user, { ...cart, restaurantId: restaurant.id }, await this.loadItems(m, cart.id));
    });
  }

  async clear(user: UserEntity): Promise<CartView> {
    return this.ds.transaction(async (m) => {
      const cart = await this.lockCart(m, user.id);
      await m.delete(CartItemEntity, { cartId: cart.id });
      await m.update(CartEntity, { id: cart.id }, { restaurantId: null });
      return this.buildView(user, { ...cart, restaurantId: null }, []);
    });
  }

  /** Extra-confirmation rule shared by view_cart and preview_order. */
  extraConfirmationReasons(user: UserEntity, total: number): string[] {
    const reasons: string[] = [];
    if (total > config.commerce.highValueThreshold) {
      reasons.push(`Total ₹${total} is above ₹${config.commerce.highValueThreshold}.`);
    }
    if (user.defaultBudget && total > user.defaultBudget) {
      reasons.push(`Total ₹${total} is over the user's budget of ₹${user.defaultBudget}.`);
    }
    return reasons;
  }

  buildView(user: UserEntity, cart: CartEntity, items: CartItemEntity[]): CartView {
    const warnings: string[] = [];
    const lines: CartLineView[] = items.map((i) => {
      const d = this.catalog.getDish(i.dishId);
      const v = this.catalog.violationsFor(d, { diet: user.diet, allergens: user.allergens });
      if (v.length) warnings.push(`${d.name} no longer fits your profile: ${v.map((x) => x.message).join(' ')} Remove it before ordering.`);
      return {
        dish_id: d.id,
        name: d.name,
        quantity: i.quantity,
        unit_price: d.price,
        line_total: d.price * i.quantity,
        veg_type: d.vegType,
        spice_level: d.spiceLevel,
        allergens: d.allergens,
      };
    });
    const subtotal = lines.reduce((s, l) => s + l.line_total, 0);
    let restaurant: CartView['restaurant'] = null;
    let eta: number | null = null;
    if (cart.restaurantId && lines.length) {
      const r = this.catalog.getRestaurant(cart.restaurantId);
      const isOpen = this.catalog.isOpenNow(r);
      if (!isOpen) warnings.push(`${r.name} is closed now; this cart cannot be ordered.`);
      restaurant = { id: r.id, name: r.name, is_open: isOpen };
      const maxPrep = Math.max(...items.map((i) => this.catalog.getDish(i.dishId).prepMinutes));
      eta = maxPrep + travelMinutes(this.catalog.distanceKm(r, user));
    }
    const total = subtotal; // No delivery fee in this simulation; kept as a field so the shape is honest.
    const reasons = this.extraConfirmationReasons(user, total);
    return {
      restaurant,
      items: lines,
      item_count: lines.reduce((s, l) => s + l.quantity, 0),
      subtotal,
      delivery_fee: 0,
      total,
      eta_minutes: eta,
      delivery_address: user.addressLine,
      budget: user.defaultBudget,
      over_budget: !!user.defaultBudget && total > user.defaultBudget,
      needs_extra_confirmation: lines.length > 0 && reasons.length > 0,
      warnings,
    };
  }
}
