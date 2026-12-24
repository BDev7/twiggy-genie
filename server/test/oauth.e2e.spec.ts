/** The OAuth 2.1 flow an MCP client like Claude performs, step by step, plus the attacks on it. */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash, randomBytes } from 'crypto';
import request from 'supertest';
import { startApp } from './helpers';

const b64url = (b: Buffer) => b.toString('base64url');

describe('OAuth 2.1 for MCP clients (e2e)', () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());
  const email = `oauth${Date.now()}@example.com`;
  const redirect = 'https://claude.ai/api/mcp/auth_callback';

  beforeAll(async () => {
    ({ app } = await startApp());
    await http().post('/api/auth/signup').send({ email, password: 'secret123', name: 'O', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }).expect(201);
  });
  afterAll(() => app.close());

  async function register() {
    const res = await http().post('/register').send({ client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }).expect(201);
    return res.body.client_id as string;
  }

  /** Runs authorize → login → consent; returns the code and the verifier. */
  async function authorize(clientId: string, agent = request.agent(app.getHttpServer())) {
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const auth = await agent
      .get('/authorize')
      .query({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'twiggy:order' })
      .expect(302);
    const consentUrl = auth.headers.location as string;
    expect(consentUrl).toMatch(/^\/oauth\/consent\?request=/);
    const requestId = new URL(consentUrl, 'http://x').searchParams.get('request')!;

    const loginPage = await agent.get(consentUrl).expect(200);
    expect(loginPage.text).toContain('Sign in to connect Claude');
    await agent.post('/oauth/login').type('form').send({ request: requestId, email, password: 'secret123' }).expect(303);

    const consent = await agent.get(consentUrl).expect(200);
    expect(consent.text).toContain('Allow <b>Claude</b>');
    expect(consent.headers['content-security-policy']).toContain('https://claude.ai');
    const csrf = /name="csrf" value="([^"]+)"/.exec(consent.text)![1];
    const back = await agent.post('/oauth/decision').type('form').send({ request: requestId, csrf, decision: 'allow' }).expect(302);
    const cb = new URL(back.headers.location);
    expect(cb.origin + cb.pathname).toBe(redirect);
    expect(cb.searchParams.get('state')).toBe('xyz');
    return { code: cb.searchParams.get('code')!, verifier, agent, requestId };
  }

  it('publishes RFC 8414 and RFC 9728 metadata', async () => {
    const as = await http().get('/.well-known/oauth-authorization-server').expect(200);
    expect(as.body.code_challenge_methods_supported).toContain('S256');
    expect(as.body.registration_endpoint).toMatch(/\/register$/);
    const pr = await http().get('/.well-known/oauth-protected-resource/mcp').expect(200);
    expect(pr.body.resource).toMatch(/\/mcp$/);
    expect(pr.body.authorization_servers).toHaveLength(1);
  });

  it('full flow: register → authorize → login → consent → token → MCP → refresh (rotating)', async () => {
    const clientId = await register();
    const { code, verifier } = await authorize(clientId);
    const tok = await http().post('/token').type('form').send({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirect }).expect(200);
    expect(tok.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });

    const mcp = await http()
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Authorization', `Bearer ${tok.body.access_token}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view_cart', arguments: {} } })
      .expect(200);
    expect(mcp.body.result.structuredContent.delivery_address).toContain('Bengaluru');

    // The code is single-use.
    const replay = await http().post('/token').type('form').send({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId }).expect(400);
    expect(replay.body.error).toBe('invalid_grant');

    // Refresh rotates: the old refresh token stops working.
    const r1 = await http().post('/token').type('form').send({ grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: clientId }).expect(200);
    await http().post('/token').type('form').send({ grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: clientId }).expect(400);
    expect(r1.body.access_token).not.toBe(tok.body.access_token);

    // A refresh token is not an access token.
    await http().post('/mcp').set('Accept', 'application/json, text/event-stream').set('Authorization', `Bearer ${r1.body.refresh_token}`).send({ jsonrpc: '2.0', id: 2, method: 'tools/list' }).expect(401);
  });

  it('rejects a wrong PKCE verifier and a code stolen by another client', async () => {
    const clientId = await register();
    const other = await register();
    const { code, verifier } = await authorize(clientId);
    await http().post('/token').type('form').send({ grant_type: 'authorization_code', code, code_verifier: b64url(randomBytes(32)), client_id: clientId }).expect(400);
    await http().post('/token').type('form').send({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: other }).expect(400);
  });

  it('rejects unregistered redirect URIs and forged consent submissions', async () => {
    const clientId = await register();
    const challenge = b64url(createHash('sha256').update('v'.repeat(43)).digest());
    await http()
      .get('/authorize')
      .query({ response_type: 'code', client_id: clientId, redirect_uri: 'https://evil.example/cb', code_challenge: challenge, code_challenge_method: 'S256' })
      .expect(400);

    // Logged-in victim, but the attacker doesn't know the CSRF value bound to the victim's session.
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get('/authorize').query({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256' }).expect(302);
    const requestId = new URL(auth.headers.location, 'http://x').searchParams.get('request')!;
    await agent.post('/oauth/login').type('form').send({ request: requestId, email, password: 'secret123' }).expect(303);
    await agent.post('/oauth/decision').type('form').send({ request: requestId, csrf: 'forged', decision: 'allow' }).expect(403);
  });

  it('wrong password re-shows the sign-in form; deny returns access_denied', async () => {
    const clientId = await register();
    const agent = request.agent(app.getHttpServer());
    const challenge = b64url(createHash('sha256').update('w'.repeat(43)).digest());
    const auth = await agent.get('/authorize').query({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 's1' }).expect(302);
    const requestId = new URL(auth.headers.location, 'http://x').searchParams.get('request')!;
    const bad = await agent.post('/oauth/login').type('form').send({ request: requestId, email, password: 'wrong-pass' }).expect(401);
    expect(bad.text).toContain('Wrong email or password');
    await agent.post('/oauth/login').type('form').send({ request: requestId, email, password: 'secret123' }).expect(303);
    const consent = await agent.get(`/oauth/consent?request=${requestId}`).expect(200);
    const csrf = /name="csrf" value="([^"]+)"/.exec(consent.text)![1];
    const denied = await agent.post('/oauth/decision').type('form').send({ request: requestId, csrf, decision: 'deny' }).expect(302);
    expect(new URL(denied.headers.location).searchParams.get('error')).toBe('access_denied');
  });
});
