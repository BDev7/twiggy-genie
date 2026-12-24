import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { MaintenanceService } from '../src/ops/maintenance.service';
import { api, evalToken, startApp } from './helpers';

describe('Group orders + ops (e2e)', () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());
  const key = (n: string) => `participant-key-${n}-xxxxxxxx`;

  beforeAll(async () => {
    ({ app } = await startApp());
  });
  afterAll(() => app.close());

  it('host shares a link, friends add under their names, host checks out into the normal confirm flow', async () => {
    const hostT = await evalToken(app, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', name: 'Asha Rao' });
    const host = api(app, hostT);
    const g = (await host.post('/api/group-orders', { restaurant_id: 'R001', note: 'Friday lunch' }).expect(201)).body;
    expect(g).toMatchObject({ status: 'OPEN', is_host: true, host_first_name: 'Asha' });
    expect(g.menu.every((d: { veg_type: string; allergens: string[] }) => d.veg_type === 'veg' && !d.allergens.includes('peanut'))).toBe(true);

    // Friends use the public link (no account).
    const veg = g.menu[0].id;
    const other = g.menu[1].id;
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('ravi'), participant_name: 'Ravi', dish_id: veg, quantity: 2 }).expect(200);
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('meena'), participant_name: 'Meena', dish_id: veg, quantity: 1 }).expect(200);
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('meena'), participant_name: 'Meena', dish_id: other, quantity: 1 }).expect(200);
    // Host's rules apply: a non-veg dish from the same restaurant is refused.
    const bad = await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('ravi'), participant_name: 'Ravi', dish_id: 'D0002', quantity: 1 }).expect(422);
    expect(bad.body.error).toBe('DIET_VIOLATION');
    // Dish from another restaurant is refused.
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('ravi'), participant_name: 'Ravi', dish_id: 'D0030', quantity: 1 }).expect(400);
    // Removing your own line.
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('meena'), participant_name: 'Meena', dish_id: other, quantity: 0 }).expect(200);

    const view = (await http().get(`/api/group-orders/${g.id}`).expect(200)).body;
    expect(view.participants.map((p: { name: string }) => p.name)).toEqual(['Ravi', 'Meena']);
    expect(view.is_host).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/eval\+|@twiggy\.test|address/); // no host PII

    // Only the host can check out.
    const stranger = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
    await stranger.post(`/api/group-orders/${g.id}/checkout`).expect(404);
    const out = (await host.post(`/api/group-orders/${g.id}/checkout`).expect(200)).body;
    expect(out.cart.items).toEqual([expect.objectContaining({ dish_id: veg, quantity: 3 })]);
    expect(out.group.status).toBe('CHECKED_OUT');

    // Locked after checkout.
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('late'), participant_name: 'Late', dish_id: veg, quantity: 1 }).expect(400);

    // And the order still needs preview + confirmation id.
    await host.post('/api/orders', {}).expect(400);
    const p = (await host.post('/api/orders/preview').expect(200)).body;
    const o = (await host.post('/api/orders', { confirmation_id: p.confirmation_id }).expect(201)).body;
    expect(o.items[0].quantity).toBe(3);
  });

  it('rejects bad input on the public endpoint', async () => {
    const host = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
    const g = (await host.post('/api/group-orders', { restaurant_id: 'R001' }).expect(201)).body;
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: 'short', participant_name: 'X', dish_id: 'D0001', quantity: 1 }).expect(400);
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('a'), participant_name: '', dish_id: 'D0001', quantity: 1 }).expect(400);
    await http().post(`/api/group-orders/${g.id}/items`).send({ participant_key: key('a'), participant_name: 'A', dish_id: 'D0001', quantity: 21 }).expect(400);
    await http().get('/api/group-orders/does-not-exist').expect(404);
    await host.post('/api/group-orders', { restaurant_id: 'R013' }).expect(409); // closed
  });

  it('readiness probe checks the database; liveness is cheap', async () => {
    expect((await http().get('/health').expect(200)).body.ok).toBe(true);
    expect((await http().get('/health/ready').expect(200)).body.ok).toBe(true);
  });

  it('every response carries a request id, and a sane incoming one is echoed', async () => {
    const a = await http().get('/health');
    expect(a.headers['x-request-id']).toMatch(/[0-9a-f-]{36}/);
    const b = await http().get('/health').set('X-Request-Id', 'trace-123');
    expect(b.headers['x-request-id']).toBe('trace-123');
    const c = await http().get('/health').set('X-Request-Id', 'bad id <script>');
    expect(c.headers['x-request-id']).not.toContain('<');
  });

  it('housekeeping removes expired security records but never anything an order depends on', async () => {
    const ds = app.get(DataSource);
    const u = api(app, await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
    await u.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
    const stale = (await u.post('/api/orders/preview').expect(200)).body.confirmation_id;
    const used = (await u.post('/api/orders/preview').expect(200)).body.confirmation_id;
    const order = (await u.post('/api/orders', { confirmation_id: used }).expect(201)).body;
    await ds.query(`UPDATE order_confirmations SET expires_at = now() - interval '2 days' WHERE id = ANY($1)`, [[stale, used]]);
    await app.get(MaintenanceService).run();
    const left: { id: string }[] = await ds.query(`SELECT id FROM order_confirmations WHERE id = ANY($1)`, [[stale, used]]);
    expect(left.map((r) => r.id)).toEqual([used]);
    await u.get(`/api/orders/${order.order_id}`).expect(200);
  });
});
