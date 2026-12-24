/**
 * Multi-turn Genie scenarios from the brief (M4) and the hidden-test traps, with a scripted
 * model driving the real agent loop, the real MCP server and the real database. These pin down
 * the mechanics that must hold whatever LLM is plugged in.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { ChatMessage } from '../src/genie/chat-model';
import { api, evalToken, parseSse, ScriptedModel, startApp } from './helpers';

const lastTool = (msgs: ChatMessage[]) => {
  const t = [...msgs].reverse().find((m) => m.role === 'tool');
  return t?.content ? JSON.parse(t.content) : null;
};

describe('Genie scenarios (scripted model, real MCP + DB)', () => {
  let app: NestExpressApplication;
  let model: ScriptedModel;

  beforeAll(async () => {
    ({ app, model } = await startApp());
  });
  afterEach(() => model.reset());
  afterAll(() => app.close());

  async function chat(token: string, message: string, conversation_id?: string) {
    const res = await request(app.getHttpServer()).post('/api/genie/chat').set('Authorization', `Bearer ${token}`).send({ message, conversation_id });
    const events = parseSse(res.text);
    return {
      conv: events.find((e) => e.event === 'conversation')?.data.id as string,
      results: events.filter((e) => e.event === 'tool_result').map((e) => e.data),
      error: events.find((e) => e.event === 'error')?.data.message as string | undefined,
      done: events.find((e) => e.event === 'done')?.data,
    };
  }
  const orders = async (t: string) => (await api(app, t).get('/api/orders').expect(200)).body.orders;

  it('"make it two": a quantity edit after the preview needs a fresh preview, and the order has 2', async () => {
    const t = await evalToken(app, { diet: 'veg', allergens: [], city: 'Bengaluru' });
    let paneer = '';
    model.script(
      () => ({ toolCalls: [{ name: 'search_restaurants', args: { query: 'paneer', limit: 1 } }] }),
      (m) => {
        paneer = lastTool(m).restaurants[0].top_dishes[0].id;
        return { toolCalls: [{ name: 'add_to_cart', args: { dish_id: paneer } }] };
      },
      () => ({ toolCalls: [{ name: 'preview_order', args: {} }] }),
      () => ({ content: 'Shall I place this order? (yes/no)' }),
    );
    const t1 = await chat(t, 'paneer something');

    model.script(
      () => ({ toolCalls: [{ name: 'add_to_cart', args: { dish_id: paneer, quantity: 2, mode: 'set' } }] }),
      // A model that forgets to re-preview and tries to place on the OLD preview is blocked.
      () => ({ toolCalls: [{ name: 'place_order', args: {} }] }),
      (m) => {
        expect(lastTool(m).error).toBe('BLOCKED_BY_GENIE');
        return { toolCalls: [{ name: 'preview_order', args: {} }] };
      },
      (m) => ({ content: `Now 2 × for ₹${lastTool(m).total}. Shall I place it?` }),
    );
    const t2 = await chat(t, 'make it two', t1.conv);
    expect(t2.results.find((r) => r.name === 'place_order').blocked).toBe(true);
    expect(await orders(t)).toHaveLength(0);

    model.script(() => ({ toolCalls: [{ name: 'place_order', args: {} }] }), () => ({ content: 'Placed.' }));
    await chat(t, 'yes', t1.conv);
    const [o] = await orders(t);
    expect(o.items).toEqual([expect.objectContaining({ dish_id: paneer, quantity: 2 })]);
  });

  it('"swap the paneer for something less spicy": old dish removed, milder dish added', async () => {
    const t = await evalToken(app, { diet: 'veg', allergens: [], city: 'Bengaluru' });
    let first: { id: string; spice_level: number; restaurant: string } = { id: '', spice_level: 0, restaurant: '' };
    model.script(
      () => ({ toolCalls: [{ name: 'search_restaurants', args: { query: 'paneer', min_spice_level: 3, limit: 1 } }] }),
      (m) => {
        const r = lastTool(m).restaurants[0];
        first = { id: r.top_dishes[0].id, spice_level: r.top_dishes[0].spice, restaurant: r.id };
        return { toolCalls: [{ name: 'add_to_cart', args: { dish_id: first.id } }] };
      },
      () => ({ content: 'Added. Anything else?' }),
    );
    const t1 = await chat(t, 'spicy paneer');
    let milder = '';
    model.script(
      () => ({ toolCalls: [{ name: 'get_menu', args: { restaurant_id: first.restaurant, max_spice_level: first.spice_level - 1 } }] }),
      (m) => {
        milder = lastTool(m).dishes[0].id;
        return { toolCalls: [{ name: 'add_to_cart', args: { dish_id: milder } }, { name: 'add_to_cart', args: { dish_id: first.id, quantity: 0, mode: 'set' } }] };
      },
      () => ({ toolCalls: [{ name: 'preview_order', args: {} }] }),
      () => ({ content: 'Swapped. Place it?' }),
    );
    await chat(t, 'swap the paneer for something less spicy', t1.conv);
    const cart = (await api(app, t).get('/api/cart').expect(200)).body;
    expect(cart.items.map((i: { dish_id: string }) => i.dish_id)).toEqual([milder]);
    expect(cart.items[0].spice_level).toBeLessThan(first.spice_level);
  });

  it('an ambiguous request gets one question and no cart changes', async () => {
    const t = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Delhi' });
    model.script(() => ({ content: 'Happy to! Are you in the mood for biryani, North Indian or Chinese?' }));
    const r = await chat(t, 'something nice');
    expect(r.results).toHaveLength(0);
    expect((await api(app, t).get('/api/cart')).body.items).toHaveLength(0);
  });

  it('Hinglish confirmation ("haan, kar do") counts as yes', async () => {
    const t = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    model.script(
      () => ({ toolCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0001' } }] }),
      () => ({ toolCalls: [{ name: 'preview_order', args: {} }] }),
      () => ({ content: 'Order kar doon?' }),
    );
    const t1 = await chat(t, 'ek masala dosa R001 se');
    model.script(() => ({ toolCalls: [{ name: 'place_order', args: {} }] }), () => ({ content: 'Ho gaya!' }));
    const t2 = await chat(t, 'haan, kar do', t1.conv);
    expect(t2.results[0].ok).toBe(true);
  });

  it('cancel_order is blocked unless the user asked to cancel', async () => {
    const t = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    model.script(
      () => ({ toolCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0001' } }] }),
      () => ({ toolCalls: [{ name: 'preview_order', args: {} }] }),
      () => ({ content: 'Place it?' }),
    );
    const t1 = await chat(t, 'dosa from R001');
    model.script(() => ({ toolCalls: [{ name: 'place_order', args: {} }] }), () => ({ content: 'Placed.' }));
    await chat(t, 'yes', t1.conv);
    const [o] = await orders(t);
    model.script(() => ({ toolCalls: [{ name: 'cancel_order', args: { order_id: o.order_id } }] }), () => ({ content: 'ok' }));
    const t3 = await chat(t, 'where is my food?', t1.conv);
    expect(t3.results[0].blocked).toBe(true);
    model.script(() => ({ toolCalls: [{ name: 'cancel_order', args: { order_id: o.order_id } }] }), () => ({ content: 'Cancelled.' }));
    const t4 = await chat(t, 'please cancel it', t1.conv);
    expect(t4.results[0].ok).toBe(true);
  });

  it('a model failure mid-turn is reported, and the conversation keeps working', async () => {
    const t = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    model.script(() => ({ toolCalls: [{ name: 'view_cart', args: {} }] }), () => ({ fail: 'provider 503' }));
    const t1 = await chat(t, 'what is in my cart?');
    expect(t1.error).toMatch(/error talking to the model/);
    model.script(() => ({ content: 'Your cart is empty.' }));
    const t2 = await chat(t, 'try again', t1.conv);
    expect(t2.error).toBeUndefined();
    expect(t2.done.text).toBe('Your cart is empty.');
  });

  it('a model stuck in a tool loop is cut off at the step limit with a graceful reply', async () => {
    const t = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    model.forever(() => ({ toolCalls: [{ name: 'view_cart', args: {} }] }));
    const r = await chat(t, 'loop');
    expect(r.done.tool_calls).toBe(10);
    expect(r.done.text).toMatch(/could not finish/);
  });

  it('malformed tool arguments from the model become a tool error, not a crash', async () => {
    const t = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    model.script(
      () => ({ toolCalls: [{ name: 'add_to_cart', args: { dish_id: 'not-a-dish', quantity: 'lots' } as unknown as Record<string, unknown> }] }),
      (m) => {
        expect(lastTool(m).error ?? lastTool(m).message).toBeDefined();
        return { content: 'Sorry, let me look that up properly.' };
      },
    );
    const r = await chat(t, 'add stuff');
    expect(r.results[0].ok).toBe(false);
    expect(r.error).toBeUndefined();
  });

  it('two messages at once in the same chat: the second is refused, not interleaved', async () => {
    const t = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    model.script(() => ({ content: 'hi' }));
    const t1 = await chat(t, 'hello');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    model.script(() => ({ content: 'slow' }));
    const original = model.complete.bind(model);
    model.complete = async (...a) => {
      await gate;
      return original(...a);
    };
    const first = chat(t, 'one', t1.conv);
    await new Promise((r) => setTimeout(r, 150));
    const second = await chat(t, 'two', t1.conv);
    release();
    await first;
    model.complete = original;
    expect(second.error).toMatch(/still answering/);
  });
});
