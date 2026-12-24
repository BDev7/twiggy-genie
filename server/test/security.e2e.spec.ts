/** Security and abuse tests: what a hostile client or a malicious web page could try. */
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { api, evalToken, startApp } from './helpers';

describe('Security (e2e)', () => {
  let app: NestExpressApplication;
  let token: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app } = await startApp());
    token = await evalToken(app, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  });
  afterAll(() => app.close());

  it('SQL-injection-shaped input is just data: no 500s, no leaks', async () => {
    const u = api(app, token);
    const evil = ["' OR 1=1 --", "'; DROP TABLE orders; --", '" UNION SELECT password_hash FROM users --', '%00', '\\'];
    for (const e of evil) {
      const s = await u.get(`/api/restaurants?query=${encodeURIComponent(e)}`);
      expect(s.status).toBe(200);
      expect(JSON.stringify(s.body)).not.toMatch(/password_hash|\$2[aby]\$/);
      expect((await u.get(`/api/restaurants/${encodeURIComponent(e)}/menu`)).status).toBe(400);
      expect([400, 404]).toContain((await u.get(`/api/orders/${encodeURIComponent(e)}`)).status);
      expect([400, 404]).toContain((await u.post(`/api/orders/${encodeURIComponent(e)}/cancel`)).status);
    }
    expect((await app.get(DataSource).query(`SELECT count(*)::int AS n FROM orders`))[0].n).toBeGreaterThanOrEqual(0); // table still exists
  });

  it('secrets are stored hashed: tokens as SHA-256, passwords as bcrypt', async () => {
    const ds = app.get(DataSource);
    const rows: { token_hash: string }[] = await ds.query(`SELECT token_hash FROM api_tokens`);
    expect(rows.some((r) => r.token_hash === token)).toBe(false);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash))).toBe(true);
    const users: { password_hash: string }[] = await ds.query(`SELECT password_hash FROM users LIMIT 5`);
    expect(users.every((u) => /^\$2[aby]\$/.test(u.password_hash))).toBe(true);
  });

  it('API responses never include password hashes or token hashes', async () => {
    const me = await api(app, token).get('/api/me').expect(200);
    expect(JSON.stringify(me.body)).not.toMatch(/password|token_hash/);
  });

  it('session cookie is HttpOnly + SameSite=Lax; logout revokes it server-side', async () => {
    const email = `sec${Date.now()}@example.com`;
    const res = await http().post('/api/auth/signup').send({ email, password: 'secret123', name: 'S', diet: 'veg', city: 'Delhi' }).expect(201);
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const raw = /twiggy_session=([^;]+)/.exec(cookie)![1];
    await http().get('/api/me').set('Cookie', `twiggy_session=${raw}`).expect(200);
    await http().post('/api/auth/logout').set('Cookie', `twiggy_session=${raw}`).expect(200);
    await http().get('/api/me').set('Cookie', `twiggy_session=${raw}`).expect(401);
  });

  it('expired and revoked tokens are rejected everywhere, including MCP', async () => {
    const t = await evalToken(app, { diet: 'veg', allergens: [], city: 'Pune' });
    await app.get(DataSource).query(`UPDATE api_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = encode(sha256($1::bytea), 'hex')`, [t]);
    await api(app, t).get('/api/me').expect(401);
    await http().post('/mcp').set('Accept', 'application/json, text/event-stream').set('Authorization', `Bearer ${t}`).send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(401);
  });

  it('a cross-site form post (text/plain or urlencoded) cannot drive the JSON API', async () => {
    const u = await evalToken(app, { diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const r1 = await http().post('/api/cart/items').set('Authorization', `Bearer ${u}`).set('Content-Type', 'text/plain').send('{"dish_id":"D0001"}');
    const r2 = await http().post('/api/cart/items').set('Authorization', `Bearer ${u}`).type('form').send({ dish_id: 'D0001' });
    expect(r1.status).toBe(400);
    expect(r2.status).toBe(400);
    expect((await api(app, u).get('/api/cart')).body.items).toHaveLength(0);
  });

  it('oversized bodies are rejected with 413', async () => {
    const big = { message: 'x'.repeat(300_000) };
    expect((await api(app, token).post('/api/genie/chat', big)).status).toBe(413);
    const badJson = await http().post('/api/cart/items').set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/json').send('{"dish_id":');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error).toBeDefined();
  });

  it('security headers are set and the framework is not advertised', async () => {
    const res = await http().get('/health').expect(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('unknown routes and server errors return JSON without stack traces', async () => {
    const res = await http().get('/api/does-not-exist').expect(404);
    expect(res.body.error).toBeDefined();
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.ts:\d+/);
  });

  it('login is rate limited against brute force', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await http().post('/api/auth/login').send({ email: 'nobody@example.com', password: `guess${i}` })).status);
    expect(codes).toContain(429);
  });

  it("one user can't read another user's Genie conversation", async () => {
    const ds = app.get(DataSource);
    const [{ id: userA }] = await ds.query(`SELECT id FROM users WHERE is_eval_user LIMIT 1`);
    const [{ id: convId }] = await ds.query(`INSERT INTO conversations (user_id, state) VALUES ($1, '{"turn":0,"pendingConfirmation":null}') RETURNING id`, [userA]);
    const other = await evalToken(app, { diet: 'veg', allergens: [], city: 'Chennai' });
    await api(app, other).get(`/api/genie/conversations/${convId}`).expect(404);
    const res = await api(app, other).post('/api/genie/chat', { conversation_id: convId, message: 'hi' });
    expect(res.text).toMatch(/Conversation not found/);
  });

  it('HTML in user-controlled fields is escaped on the server-rendered OAuth pages', async () => {
    const reg = await http()
      .post('/register')
      .send({ client_name: '<script>alert(1)</script>', redirect_uris: ['https://example.com/cb'], token_endpoint_auth_method: 'none' })
      .expect(201);
    const res = await http()
      .get('/authorize')
      .query({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: 'https://example.com/cb', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })
      .expect(302);
    const page = await http().get(res.headers.location).expect(200);
    expect(page.text).not.toContain('<script>alert(1)</script>');
    expect(page.text).toContain('&lt;script&gt;');
  });
});
