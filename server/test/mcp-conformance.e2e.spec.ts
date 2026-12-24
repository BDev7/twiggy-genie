/** MCP protocol conformance at the HTTP level: what any client (or a hostile one) can send. */
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { evalToken, startApp } from './helpers';

const ACCEPT = 'application/json, text/event-stream';

describe('MCP conformance (raw JSON-RPC over Streamable HTTP)', () => {
  let app: NestExpressApplication;
  let token: string;
  const rpc = (body: unknown, auth = true) => {
    const r = request(app.getHttpServer()).post('/mcp').set('Accept', ACCEPT).set('Content-Type', 'application/json');
    if (auth) r.set('Authorization', `Bearer ${token}`);
    return r.send(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };

  beforeAll(async () => {
    ({ app } = await startApp());
    token = await evalToken(app, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  });
  afterAll(() => app.close());

  it('initialize returns server info, tools capability and instructions', async () => {
    const res = await rpc(init).expect(200);
    expect(res.body.result.serverInfo.name).toBe('twiggy');
    expect(res.body.result.capabilities.tools).toBeDefined();
    expect(res.body.result.instructions).toMatch(/preview_order/);
  });

  it('401 without or with a bad token, and points clients at OAuth discovery', async () => {
    const res = await rpc(init, false).expect(401);
    expect(res.headers['www-authenticate']).toMatch(/Bearer/);
    expect(res.headers['www-authenticate']).toMatch(/resource_metadata=/);
    await request(app.getHttpServer()).post('/mcp').set('Accept', ACCEPT).set('Authorization', 'Bearer nope').send(init).expect(401);
  });

  it('malformed JSON gets a JSON-RPC parse error, not an HTML page', async () => {
    const res = await rpc('{"jsonrpc":"2.0", "id": 1, "method": ').expect(400);
    expect(res.body.jsonrpc).toBe('2.0');
    expect(res.body.error.code).toBe(-32700);
  });

  it('GET and DELETE are 405 (stateless server)', async () => {
    await request(app.getHttpServer()).get('/mcp').set('Authorization', `Bearer ${token}`).expect(405);
    await request(app.getHttpServer()).delete('/mcp').set('Authorization', `Bearer ${token}`).expect(405);
  });

  it('unknown tools and invalid arguments come back as errors, never crashes', async () => {
    const unknown = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'drop_tables', arguments: {} } }).expect(200);
    expect(unknown.body.error ?? unknown.body.result?.isError).toBeTruthy();
    for (const args of [{ dish_id: 'D0001', quantity: -1 }, { dish_id: "D0001'; DROP TABLE orders;--" }, { dish_id: 42 }, {}]) {
      const res = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'add_to_cart', arguments: args } }).expect(200);
      expect(res.body.error ?? res.body.result?.isError).toBeTruthy();
    }
  });

  it('notifications are accepted with 202', async () => {
    await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }).expect(202);
  });

  it('every tool and every input property is described for the model', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list' }).expect(200);
    const tools = res.body.result.tools as { name: string; description: string; inputSchema: { properties?: Record<string, { description?: string }> }; outputSchema: object; annotations: object }[];
    expect(tools).toHaveLength(8);
    for (const t of tools) {
      expect(t.outputSchema).toBeDefined();
      expect(t.annotations).toBeDefined();
      for (const [prop, schema] of Object.entries(t.inputSchema.properties ?? {})) {
        expect({ tool: t.name, prop, described: !!schema.description }).toEqual({ tool: t.name, prop, described: true });
      }
    }
  });

  it('a tool call result validates against its own advertised output schema shape', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'view_cart', arguments: {} } }).expect(200);
    expect(res.body.result.structuredContent.items).toEqual([]);
    expect(JSON.parse(res.body.result.content[0].text)).toEqual(res.body.result.structuredContent);
  });
});
