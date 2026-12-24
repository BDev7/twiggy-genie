/** G3: live order status pushed over SSE, and the simulator ticker driving it. */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AddressInfo } from 'net';
import { OrderSimulator } from '../src/orders/order-simulator';
import { api, evalToken, startApp } from './helpers';

describe('Live order tracking (e2e)', () => {
  let app: NestExpressApplication;
  beforeAll(async () => {
    ({ app } = await startApp());
  });
  afterAll(() => app.close());

  it('pushes every status change of the user’s order over /api/orders/stream, and only theirs', async () => {
    const token = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const other = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const port = (app.getHttpServer().address() as AddressInfo).port;
    const seen: string[] = [];
    const otherSeen: string[] = [];
    const listen = async (t: string, into: string[], ctrl: AbortController) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/orders/stream`, { headers: { authorization: `Bearer ${t}` }, signal: ctrl.signal });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          for (const m of buf.matchAll(/event: order\ndata: (.*)\n\n/g)) into.push(JSON.parse(m[1]).status);
          buf = buf.slice(buf.lastIndexOf('\n\n') + 2);
        }
      } catch {
        /* aborted */
      }
    };
    const c1 = new AbortController();
    const c2 = new AbortController();
    void listen(token, seen, c1);
    void listen(other, otherSeen, c2);
    await new Promise((r) => setTimeout(r, 200));

    const u = api(app, token);
    await u.post('/api/cart/items', { dish_id: 'D0001' }).expect(201);
    const p = (await u.post('/api/orders/preview').expect(200)).body;
    await u.post('/api/orders', { confirmation_id: p.confirmation_id }).expect(201);

    const sim = app.get(OrderSimulator);
    for (let i = 0; i < 80 && !seen.includes('DELIVERED'); i++) {
      await new Promise((r) => setTimeout(r, 100));
      await sim.tick();
    }
    c1.abort();
    c2.abort();
    expect(seen).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect(otherSeen).toEqual([]);
  });
});
