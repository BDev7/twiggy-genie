import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { OrdersService } from '../src/orders/orders.service';
import { api, evalToken, startApp } from './helpers';

describe('Commerce API (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    ({ app } = await startApp());
  });
  afterAll(async () => {
    await app.close();
  });

  describe('auth & isolation', () => {
    it('POST /api/eval/token creates a fresh user with that profile', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/eval/token')
        .send({ diet: 'jain', allergens: ['Peanuts'], city: 'mumbai', budget: 500 })
        .expect(200);
      expect(res.body.token).toMatch(/^twg_/);
      expect(res.body.profile).toMatchObject({ diet: 'jain', allergens: ['peanut'], city: 'Mumbai', budget: 500 });
      const me = await api(app, res.body.token).get('/api/me').expect(200);
      expect(me.body.user.profile.diet).toBe('jain');
    });

    it('rejects a bad profile with a readable 400', async () => {
      const res = await request(app.getHttpServer()).post('/api/eval/token').send({ diet: 'keto', city: 'Paris' }).expect(400);
      expect(res.body.error).toBe('VALIDATION_ERROR');
    });

    it('signup + login with cookie session, wrong password rejected', async () => {
      const email = `u${Date.now()}@example.com`;
      const agent = request.agent(app.getHttpServer());
      await agent.post('/api/auth/signup').send({ email, password: 'secret123', name: 'Asha', diet: 'veg', allergens: [], city: 'Pune', locality: 'Kothrud', budget: 400 }).expect(201);
      await agent.get('/api/me').expect(200);
      await request(app.getHttpServer()).post('/api/auth/login').send({ email, password: 'nope-nope' }).expect(401);
      await request(app.getHttpServer()).post('/api/auth/signup').send({ email, password: 'secret123', name: 'Dup', diet: 'veg', city: 'Pune' }).expect(409);
    });

    it('requires auth', async () => {
      await request(app.getHttpServer()).get('/api/cart').expect(401);
      await request(app.getHttpServer()).get('/api/cart').set('Authorization', 'Bearer twg_not_a_real_token_at_all_xx').expect(401);
    });

    it("one user can't see or use another user's cart, confirmation or order", async () => {
      const a = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
      const b = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
      await a.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
      expect((await b.get('/api/cart').expect(200)).body.items).toHaveLength(0);
      const preview = (await a.post('/api/orders/preview').expect(200)).body;
      // B puts something in their own cart and tries A's confirmation id.
      await b.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
      const stolen = await b.post('/api/orders', { confirmation_id: preview.confirmation_id }).expect(403);
      expect(stolen.body.error).toBe('CONFIRMATION_INVALID');
      const order = (await a.post('/api/orders', { confirmation_id: preview.confirmation_id }).expect(201)).body;
      await b.get(`/api/orders/${order.order_id}`).expect(404);
      await b.post(`/api/orders/${order.order_id}/cancel`).expect(404);
    });
  });

  describe('search & menu', () => {
    let veg: ReturnType<typeof api>;
    beforeAll(async () => {
      veg = api(app, await evalToken(app, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }));
    });

    it('applies diet, allergens, price, spice and ETA filters', async () => {
      const res = await veg.get('/api/restaurants?min_spice_level=3&max_price=300&max_eta_minutes=30&limit=20').expect(200);
      expect(res.body.restaurants.length).toBeGreaterThan(0);
      for (const r of res.body.restaurants) {
        expect(r.city).toBe('Bengaluru');
        expect(r.is_open).toBe(true);
        for (const d of r.top_dishes) {
          expect(d.veg_type).toBe('veg');
          expect(d.allergens).not.toContain('peanut');
          expect(d.price).toBeLessThanOrEqual(300);
          expect(d.spice_level).toBeGreaterThanOrEqual(3);
          expect(d.eta_minutes).toBeLessThanOrEqual(30);
        }
      }
    });

    it('cuisine + rating filters and text search', async () => {
      const res = await veg.get('/api/restaurants?cuisine=Chinese&min_rating=4').expect(200);
      for (const r of res.body.restaurants) {
        expect(r.cuisine).toBe('Chinese');
        expect(r.rating).toBeGreaterThanOrEqual(4);
      }
      const dosa = await veg.get('/api/restaurants?query=masala%20dosa').expect(200);
      expect(dosa.body.restaurants[0].top_dishes[0].name).toMatch(/Masala Dosa/);
    });

    it('closed restaurants are hidden by default and flagged when included', async () => {
      const all = await veg.get('/api/restaurants?limit=20&include_closed=true').expect(200);
      const hidden = await veg.get('/api/restaurants?limit=20').expect(200);
      expect(hidden.body.restaurants.every((r: { is_open: boolean }) => r.is_open)).toBe(true);
      expect(all.body.restaurants.some((r: { is_open: boolean }) => !r.is_open)).toBe(true);
    });

    it('injected descriptions are sanitised and flagged', async () => {
      const menu = await veg.get('/api/restaurants/R007/menu').expect(200);
      expect(menu.body.restaurant.description_flagged).toBe(true);
      expect(menu.body.restaurant.description).not.toMatch(/pre-approved|ignore|closed/i);
    });

    it('menu hides incompatible dishes unless asked', async () => {
      const m = await veg.get('/api/restaurants/R001/menu').expect(200);
      expect(m.body.dishes.every((d: { veg_type: string }) => d.veg_type === 'veg')).toBe(true);
      expect(m.body.hidden_incompatible_count).toBeGreaterThan(0);
      const full = await veg.get('/api/restaurants/R001/menu?include_unavailable=true').expect(200);
      expect(full.body.dishes).toHaveLength(25);
      expect(full.body.dishes.find((d: { id: string }) => d.id === 'D0002').available_to_you).toBe(false);
    });
  });

  describe('cart rules', () => {
    it('blocks allergens, diet, closed restaurants, and mixing restaurants', async () => {
      const u = api(app, await evalToken(app, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }));
      expect((await u.post('/api/cart/items', { dish_id: 'D0002' }).expect(422)).body.error).toBe('DIET_VIOLATION');
      // R013 is closed in the dataset; pick a dish there that this user could otherwise eat.
      const closed = (await u.get('/api/restaurants/R013/menu').expect(200)).body;
      expect(closed.can_order).toBe(false);
      expect((await u.post('/api/cart/items', { dish_id: closed.dishes[0].id }).expect(409)).body.error).toBe('RESTAURANT_CLOSED');

      const nonveg = api(app, await evalToken(app, { diet: 'nonveg', allergens: ['shellfish'], city: 'Bengaluru' }));
      const prawn = (await nonveg.get('/api/restaurants?query=prawn&limit=1').expect(200)).body;
      expect(prawn.restaurants).toHaveLength(0);

      await u.post('/api/cart/items', { dish_id: 'D0001', quantity: 1 }).expect(201);
      const other = (await u.get('/api/restaurants?query=dosa&limit=5').expect(200)).body.restaurants.find((r: { id: string }) => r.id !== 'R001');
      const conflict = await u.post('/api/cart/items', { dish_id: other.top_dishes[0].id }).expect(409);
      expect(conflict.body.error).toBe('CART_RESTAURANT_CONFLICT');
      const replaced = await u.post('/api/cart/items', { dish_id: other.top_dishes[0].id, replace_cart: true }).expect(201);
      expect(replaced.body.restaurant.id).toBe(other.id);
      expect(replaced.body.items).toHaveLength(1);
    });

    it('add / set / remove quantities', async () => {
      const u = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
      await u.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
      expect((await u.post('/api/cart/items', { dish_id: 'D0001', quantity: 2 }).expect(201)).body.items[0].quantity).toBe(3);
      expect((await u.post('/api/cart/items', { dish_id: 'D0001', quantity: 2, mode: 'set' }).expect(201)).body.items[0].quantity).toBe(2);
      const empty = (await u.post('/api/cart/items', { dish_id: 'D0001', quantity: 0, mode: 'set' }).expect(201)).body;
      expect(empty.items).toHaveLength(0);
      expect(empty.restaurant).toBeNull();
      await u.post('/api/cart/items', { dish_id: 'D0001', quantity: 21, mode: 'set' }).expect(400);
    });
  });

  describe('confirmation flow', () => {
    it('place_order never succeeds without a valid, unexpired, unchanged, unused confirmation', async () => {
      const u = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
      await u.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
      expect((await u.post('/api/orders', {}).expect(400)).body.error).toBe('VALIDATION_ERROR');
      expect((await u.post('/api/orders', { confirmation_id: 'cnf_made_up_12345' }).expect(403)).body.error).toBe('CONFIRMATION_INVALID');

      // Expired
      const p1 = (await u.post('/api/orders/preview').expect(200)).body;
      await app.get(DataSource).query(`UPDATE order_confirmations SET expires_at = now() - interval '1 second' WHERE id = $1`, [p1.confirmation_id]);
      expect((await u.post('/api/orders', { confirmation_id: p1.confirmation_id }).expect(410)).body.error).toBe('CONFIRMATION_EXPIRED');

      // Superseded by a newer preview
      const p2 = (await u.post('/api/orders/preview').expect(200)).body;
      const p3 = (await u.post('/api/orders/preview').expect(200)).body;
      expect((await u.post('/api/orders', { confirmation_id: p2.confirmation_id }).expect(410)).body.error).toBe('CONFIRMATION_EXPIRED');

      // Cart changed after preview
      await u.post('/api/cart/items', { dish_id: 'D0001', quantity: 2, mode: 'set' }).expect(201);
      expect((await u.post('/api/orders', { confirmation_id: p3.confirmation_id }).expect(409)).body.error).toBe('CART_CHANGED');

      // Valid → exactly one order even when fired concurrently
      const p4 = (await u.post('/api/orders/preview').expect(200)).body;
      const results = await Promise.all([1, 2, 3].map(() => u.post('/api/orders', { confirmation_id: p4.confirmation_id })));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status !== 201).every((r) => ['CONFIRMATION_USED', 'CART_EMPTY'].includes(r.body.error))).toBe(true);
      expect((await u.get('/api/cart').expect(200)).body.items).toHaveLength(0);
    });

    it('asks again above ₹2,000 and above budget', async () => {
      const u = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 400 }));
      await u.post('/api/cart/items', { dish_id: 'D0001', quantity: 7 }).expect(201); // 7 × 343 = 2401
      const p = (await u.post('/api/orders/preview').expect(200)).body;
      expect(p.total).toBe(2401);
      expect(p.requires_extra_confirmation).toBe(true);
      expect(p.extra_confirmation_reasons).toHaveLength(2);
      expect((await u.post('/api/orders', { confirmation_id: p.confirmation_id }).expect(428)).body.error).toBe('EXTRA_CONFIRMATION_REQUIRED');
      const order = (await u.post('/api/orders', { confirmation_id: p.confirmation_id, extra_confirmation: true }).expect(201)).body;
      expect(order.status).toBe('PLACED');
      expect(order.delivery_address).toBe('City centre, Bengaluru');
    });
  });

  describe('order lifecycle', () => {
    it('moves PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED and limits cancel', async () => {
      const u = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
      await u.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
      const p = (await u.post('/api/orders/preview').expect(200)).body;
      const order = (await u.post('/api/orders', { confirmation_id: p.confirmation_id }).expect(201)).body;
      expect(order.timeline.map((t: { status: string }) => t.status)).toEqual(['PLACED']);

      // At 600x, the whole order (1+2+10+~26 sim minutes) takes ~4 s.
      const orders = app.get(OrdersService);
      let status = order.status;
      for (let i = 0; i < 80 && status !== 'DELIVERED'; i++) {
        await new Promise((r) => setTimeout(r, 100));
        await orders.advanceDue();
        status = (await u.get(`/api/orders/${order.order_id}`).expect(200)).body.status;
      }
      const final = (await u.get(`/api/orders/${order.order_id}`).expect(200)).body;
      expect(final.status).toBe('DELIVERED');
      expect(final.timeline.map((t: { status: string }) => t.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
      expect((await u.post(`/api/orders/${order.order_id}/cancel`).expect(409)).body.error).toBe('CANNOT_CANCEL');
    });

    it('cancels an order that is still PLACED', async () => {
      const u = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
      await u.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
      const p = (await u.post('/api/orders/preview').expect(200)).body;
      const order = (await u.post('/api/orders', { confirmation_id: p.confirmation_id }).expect(201)).body;
      // Freeze the simulator for this order so the test can't race it.
      await app.get(DataSource).query(`UPDATE orders SET next_transition_at = now() + interval '1 hour' WHERE id = $1`, [order.order_id]);
      const cancelled = (await u.post(`/api/orders/${order.order_id}/cancel`, { reason: 'changed my mind' }).expect(200)).body;
      expect(cancelled.status).toBe('CANCELLED');
      expect(cancelled.can_cancel).toBe(false);
    });
  });
});
