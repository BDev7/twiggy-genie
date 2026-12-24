import { Body, Controller, Get, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { createHash } from 'crypto';
import type { Request, Response } from 'express';
import { extractToken } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import { TwiggyOAuthProvider } from './oauth.provider';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Ties the Allow button to this session and this request, so another site can't submit it. */
const csrfFor = (sessionToken: string, requestId: string) => createHash('sha256').update(`${sessionToken}:${requestId}`).digest('base64url');

function page(res: Response, title: string, body: string, formTargets: string[] = []) {
  // Form posts here may end in a redirect to the client's callback, which CSP form-action must allow.
  const targets = [...new Set(formTargets.map((u) => new URL(u).origin))].join(' ');
  res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${targets}; frame-ancestors 'none'; base-uri 'none'`);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Twiggy</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbf6ee;color:#1f1a14;font:15px/1.5 system-ui,-apple-system,sans-serif}
.card{background:#fffdf9;border:1px solid #ecdfcb;border-radius:16px;padding:28px;width:min(420px,92vw)}
.brand{font-weight:800;font-size:22px;letter-spacing:-.03em}.brand span{color:#e8590c}
h1{font-size:20px;margin:16px 0 8px}p{margin:8px 0}.muted{color:#7a6e60;font-size:13px}
ul{padding-left:18px;margin:8px 0}label{display:block;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:#7a6e60;margin-top:12px}
input{width:100%;box-sizing:border-box;border:1px solid #ecdfcb;border-radius:10px;padding:9px 12px;font:inherit;margin-top:4px}
.row{display:flex;gap:8px;margin-top:18px}button{flex:1;border:0;border-radius:999px;padding:10px;font:inherit;font-weight:600;cursor:pointer}
.primary{background:#e8590c;color:#fff}.ghost{background:#f3e8d6}.err{color:#c92a2a;background:#fff0f0;border-radius:8px;padding:8px 12px}
</style></head><body><div class="card"><div class="brand">twiggy<span>genie</span></div>${body}</div></body></html>`);
}

/**
 * The human part of OAuth: sign in, see what the app is asking for, Allow or Deny.
 * Server-rendered on purpose: it has to work for any MCP client that opens a browser.
 */
@Controller('oauth')
export class OAuthController {
  constructor(
    private readonly provider: TwiggyOAuthProvider,
    private readonly auth: AuthService,
  ) {}

  @Get('consent')
  async consent(@Query('request') requestId: string, @Req() req: Request, @Res() res: Response) {
    const info = requestId ? await this.provider.describeRequest(String(requestId)) : null;
    if (!info) return expired(res);
    const session = extractToken(req);
    const user = await this.auth.resolveToken(session);
    if (!user || !session) return this.loginPage(res, String(requestId), info.clientName);

    const p = user;
    page(
      res,
      'Allow access',
      `<h1>Allow <b>${esc(info.clientName)}</b> to order food for you?</h1>
       <p>Signed in as <b>${esc(p.email)}</b>.</p>
       <p>It will be able to:</p>
       <ul><li>search restaurants and menus</li><li>manage your cart</li><li>place, track and cancel your orders</li></ul>
       <p class="muted">Your diet (${esc(p.diet)}), allergies (${esc(p.allergens.join(', ') || 'none')}) and delivery address stay enforced by Twiggy. Every order still needs a preview and your “yes”.</p>
       <p class="muted">Redirects to ${esc(new URL(info.request.redirectUri).origin)}</p>
       <form method="post" action="/oauth/decision">
         <input type="hidden" name="request" value="${esc(requestId)}">
         <input type="hidden" name="csrf" value="${csrfFor(session, requestId)}">
         <div class="row"><button class="ghost" name="decision" value="deny">Deny</button><button class="primary" name="decision" value="allow">Allow</button></div>
       </form>`,
      [info.request.redirectUri],
    );
  }

  private loginPage(res: Response, requestId: string, clientName: string, error?: string) {
    page(
      res,
      'Sign in',
      `<h1>Sign in to connect ${esc(clientName)}</h1>
       ${error ? `<p class="err">${esc(error)}</p>` : ''}
       <form method="post" action="/oauth/login">
         <input type="hidden" name="request" value="${esc(requestId)}">
         <label>Email<input name="email" type="email" autocomplete="email" required></label>
         <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
         <div class="row"><button class="primary">Sign in</button></div>
       </form>
       <p class="muted">No account? <a href="/" target="_blank">Create one in the Twiggy app</a>, then come back to this page.</p>`,
    );
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  async login(@Body() body: Record<string, string>, @Res() res: Response) {
    const requestId = String(body?.request ?? '');
    try {
      const { token } = await this.auth.login(String(body?.email ?? ''), String(body?.password ?? ''));
      res.cookie(config.auth.sessionCookie, token, { httpOnly: true, sameSite: 'lax', secure: config.auth.cookieSecure, path: '/', maxAge: config.auth.sessionTtlDays * 86_400_000 });
      res.redirect(303, `/oauth/consent?request=${encodeURIComponent(requestId)}`);
    } catch (e) {
      const info = await this.provider.describeRequest(requestId);
      if (!info) return expired(res);
      this.loginPage(res.status(401), requestId, info.clientName, e instanceof CommerceError ? e.message : 'Sign-in failed');
    }
  }

  @Post('decision')
  async decision(@Body() body: Record<string, string>, @Req() req: Request, @Res() res: Response) {
    const requestId = String(body?.request ?? '');
    const session = extractToken(req);
    const user = await this.auth.resolveToken(session);
    if (!user || !session || body?.csrf !== csrfFor(session, requestId)) {
      return page(res.status(403), 'Not allowed', `<h1>Couldn't verify this request</h1><p>Start the connection again from your AI assistant.</p>`);
    }
    try {
      const target = body.decision === 'allow' ? await this.provider.approve(requestId, user.id) : await this.provider.deny(requestId);
      if (!target) throw new Error('expired');
      res.redirect(302, target);
    } catch {
      expired(res);
    }
  }
}

function expired(res: Response) {
  page(res.status(400), 'Link expired', `<h1>This link has expired</h1><p>Start the connection again from your AI assistant.</p>`);
}
