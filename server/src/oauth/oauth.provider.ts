import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import type { Response } from 'express';
import { DataSource, IsNull } from 'typeorm';
import { AuthService, hashToken } from '../auth/auth.service';
import { ApiTokenEntity, OAuthClientEntity, OAuthCodeEntity, OAuthRequestEntity } from '../database/entities';

export const OAUTH_SCOPE = 'twiggy:order';
const ACCESS_TTL_SECONDS = 3600;
const REFRESH_TTL_DAYS = 30;
const REQUEST_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 5 * 60_000;

/**
 * OAuth 2.1 authorisation server for the MCP endpoint, plugged into the SDK's
 * spec-compliant handlers (metadata, dynamic client registration, PKCE, token, revoke).
 * This class only stores things: clients, pending requests, codes and tokens, all in Postgres,
 * so it works across restarts and multiple instances.
 */
@Injectable()
export class TwiggyOAuthProvider implements OAuthServerProvider {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly auth: AuthService,
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    const repo = this.ds.getRepository(OAuthClientEntity);
    return {
      getClient: async (clientId) => {
        const row = await repo.findOne({ where: { clientId } });
        return row ? (row.info as unknown as OAuthClientInformationFull) : undefined;
      },
      registerClient: async (client) => {
        const full = client as OAuthClientInformationFull;
        await repo.save(repo.create({ clientId: full.client_id, clientName: full.client_name ?? null, info: full as unknown as Record<string, unknown> }));
        return full;
      },
    };
  }

  /** Step 1: park the validated request and send the user to our login + consent page. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const id = randomBytes(24).toString('base64url');
    await this.ds.getRepository(OAuthRequestEntity).insert({
      id,
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state ?? null,
      scopes: params.scopes?.length ? params.scopes : [OAUTH_SCOPE],
      resource: params.resource?.href ?? null,
      expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
    });
    res.redirect(302, `/oauth/consent?request=${encodeURIComponent(id)}`);
  }

  /** Step 2 (called by the consent page once the user clicks Allow). Returns the redirect URL. */
  async approve(requestId: string, userId: string): Promise<string> {
    return this.ds.transaction(async (m) => {
      const req = await m.getRepository(OAuthRequestEntity).createQueryBuilder('r').setLock('pessimistic_write').where('r.id = :id', { id: requestId }).getOne();
      if (!req || req.expiresAt.getTime() < Date.now()) throw new InvalidGrantError('Authorization request expired. Start again from your MCP client.');
      await m.delete(OAuthRequestEntity, { id: req.id });
      const code = randomBytes(32).toString('base64url');
      await m.insert(OAuthCodeEntity, {
        codeHash: hashToken(code),
        clientId: req.clientId,
        userId,
        codeChallenge: req.codeChallenge,
        redirectUri: req.redirectUri,
        scopes: req.scopes,
        resource: req.resource,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      });
      const url = new URL(req.redirectUri);
      url.searchParams.set('code', code);
      if (req.state) url.searchParams.set('state', req.state);
      return url.toString();
    });
  }

  async deny(requestId: string): Promise<string | null> {
    const repo = this.ds.getRepository(OAuthRequestEntity);
    const req = await repo.findOne({ where: { id: requestId } });
    if (!req) return null;
    await repo.delete({ id: requestId });
    const url = new URL(req.redirectUri);
    url.searchParams.set('error', 'access_denied');
    if (req.state) url.searchParams.set('state', req.state);
    return url.toString();
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const row = await this.ds.getRepository(OAuthCodeEntity).findOne({ where: { codeHash: hashToken(authorizationCode) } });
    if (!row || row.clientId !== client.client_id) throw new InvalidGrantError('Invalid authorization code');
    return row.codeChallenge;
  }

  /** Step 3: single-use code → access + refresh token. PKCE was already verified by the SDK. */
  async exchangeAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string, _verifier?: string, redirectUri?: string): Promise<OAuthTokens> {
    const claim = await this.ds.transaction(async (m) => {
      const row = await m
        .getRepository(OAuthCodeEntity)
        .createQueryBuilder('c')
        .setLock('pessimistic_write')
        .where('c.code_hash = :h', { h: hashToken(authorizationCode) })
        .getOne();
      if (!row || row.clientId !== client.client_id) throw new InvalidGrantError('Invalid authorization code');
      if (row.usedAt) throw new InvalidGrantError('Authorization code already used');
      if (row.expiresAt.getTime() < Date.now()) throw new InvalidGrantError('Authorization code expired');
      if (redirectUri && redirectUri !== row.redirectUri) throw new InvalidGrantError('redirect_uri does not match');
      await m.update(OAuthCodeEntity, { codeHash: row.codeHash }, { usedAt: new Date() });
      return row;
    });
    return this.issueTokens(claim.userId, client, claim.scopes);
  }

  /** Refresh tokens rotate: the old one is revoked as the new pair is issued. */
  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[]): Promise<OAuthTokens> {
    const row = await this.auth.findLiveToken(refreshToken, ['oauth_refresh']);
    if (!row || row.clientId !== client.client_id) throw new InvalidGrantError('Invalid refresh token');
    const granted = scopes?.length ? scopes.filter((s) => row.scopes.includes(s)) : row.scopes;
    const r = await this.ds.getRepository(ApiTokenEntity).update({ id: row.id, revokedAt: IsNull() }, { revokedAt: new Date() });
    if (!r.affected) throw new InvalidGrantError('Invalid refresh token');
    return this.issueTokens(row.userId, client, granted);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const row = await this.auth.findLiveToken(token, ['oauth_access', 'mcp', 'eval', 'session']);
    if (!row) throw new InvalidTokenError('Invalid or expired token');
    return {
      token,
      clientId: row.clientId ?? 'twiggy-first-party',
      scopes: row.scopes.length ? row.scopes : [OAUTH_SCOPE],
      expiresAt: row.expiresAt ? Math.floor(row.expiresAt.getTime() / 1000) : undefined,
      extra: { userId: row.userId },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    await this.ds.getRepository(ApiTokenEntity).update({ tokenHash: hashToken(request.token), clientId: client.client_id }, { revokedAt: new Date() });
  }

  private async issueTokens(userId: string, client: OAuthClientInformationFull, scopes: string[]): Promise<OAuthTokens> {
    const label = `OAuth: ${client.client_name ?? client.client_id}`;
    const access = await this.auth.issueToken(userId, 'oauth_access', label, null, { clientId: client.client_id, scopes, ttlSeconds: ACCESS_TTL_SECONDS });
    const refresh = await this.auth.issueToken(userId, 'oauth_refresh', label, REFRESH_TTL_DAYS, { clientId: client.client_id, scopes });
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope: scopes.join(' ') };
  }

  async describeRequest(requestId: string) {
    const req = await this.ds.getRepository(OAuthRequestEntity).findOne({ where: { id: requestId } });
    if (!req || req.expiresAt.getTime() < Date.now()) return null;
    const client = await this.ds.getRepository(OAuthClientEntity).findOne({ where: { clientId: req.clientId } });
    return { request: req, clientName: client?.clientName ?? req.clientId };
  }
}
