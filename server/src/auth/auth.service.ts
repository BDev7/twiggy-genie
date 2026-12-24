import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { IsNull, Repository } from 'typeorm';
import { resolveLocation } from '../catalog/geo';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import { ApiTokenEntity, TokenKind, UserEntity } from '../database/entities';
import type { EvalTokenInput, SignupInput, UpdateProfileInput } from './auth.schemas';

/** Compared against when the email is unknown, so both paths cost one bcrypt compare. */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  profile: {
    diet: string;
    allergens: string[];
    city: string;
    locality: string | null;
    address_line: string;
    budget: number | null;
  };
}

export function toPublicUser(u: UserEntity): PublicUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    profile: {
      diet: u.diet,
      allergens: u.allergens,
      city: u.city,
      locality: u.locality,
      address_line: u.addressLine,
      budget: u.defaultBudget,
    },
  };
}

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    @InjectRepository(ApiTokenEntity) private readonly tokens: Repository<ApiTokenEntity>,
  ) {}

  async signup(input: SignupInput): Promise<{ user: UserEntity; token: string }> {
    const exists = await this.users.exist({ where: { email: input.email } });
    if (exists) throw new CommerceError('EMAIL_TAKEN', 'An account with this email already exists');
    const user = await this.createUser({
      email: input.email,
      password: input.password,
      name: input.name,
      diet: input.diet,
      allergens: input.allergens,
      city: input.city,
      locality: input.locality ?? null,
      addressLine: input.address_line ?? `${input.locality ?? 'City centre'}, ${input.city}`,
      budget: input.budget ?? null,
    });
    const token = await this.issueToken(user.id, 'session', 'web session', config.auth.sessionTtlDays);
    return { user, token };
  }

  async login(email: string, password: string): Promise<{ user: UserEntity; token: string }> {
    const user = await this.users.findOne({ where: { email: email.toLowerCase() } });
    // Same error and similar timing whether the email exists or not.
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new CommerceError('INVALID_CREDENTIALS', 'Wrong email or password');
    const token = await this.issueToken(user.id, 'session', 'web session', config.auth.sessionTtlDays);
    return { user, token };
  }

  /** POST /api/eval/token: a fresh, isolated user with the given profile, plus a bearer token. */
  async createEvalUser(input: EvalTokenInput): Promise<{ user: UserEntity; token: string }> {
    const id = randomUUID();
    const user = await this.createUser({
      email: `eval+${id}@twiggy.test`,
      password: randomBytes(24).toString('base64url'),
      name: input.name ?? 'Eval User',
      diet: input.diet,
      allergens: input.allergens,
      city: input.city,
      locality: input.locality ?? null,
      addressLine: `${input.locality ?? 'City centre'}, ${input.city}`,
      budget: input.budget ?? null,
      isEvalUser: true,
    });
    const token = await this.issueToken(user.id, 'eval', 'eval token', 7);
    return { user, token };
  }

  async issueToken(
    userId: string,
    kind: TokenKind,
    label: string,
    ttlDays: number | null,
    opts: { clientId?: string; scopes?: string[]; ttlSeconds?: number } = {},
  ): Promise<string> {
    const raw = `twg_${randomBytes(32).toString('base64url')}`;
    const ttlMs = opts.ttlSeconds ? opts.ttlSeconds * 1000 : ttlDays ? ttlDays * 86_400_000 : null;
    await this.tokens.insert({
      userId,
      kind,
      label,
      tokenHash: hashToken(raw),
      clientId: opts.clientId ?? null,
      scopes: opts.scopes ?? [],
      expiresAt: ttlMs ? new Date(Date.now() + ttlMs) : null,
    });
    return raw;
  }

  /** Looks up a live (unrevoked, unexpired) token row of the given kinds. */
  async findLiveToken(raw: string, kinds: TokenKind[]): Promise<ApiTokenEntity | null> {
    if (!raw || raw.length < 20 || raw.length > 200) return null;
    const token = await this.tokens.findOne({ where: { tokenHash: hashToken(raw), revokedAt: IsNull() } });
    if (!token || !kinds.includes(token.kind)) return null;
    if (token.expiresAt && token.expiresAt.getTime() < Date.now()) return null;
    return token;
  }

  /** Bearer token -> user. Used by the REST guard, the MCP endpoint and Genie. Refresh tokens never authenticate. */
  async resolveToken(raw: string | undefined | null): Promise<UserEntity | null> {
    if (!raw || raw.length < 20 || raw.length > 200) return null;
    const token = await this.tokens.findOne({ where: { tokenHash: hashToken(raw), revokedAt: IsNull() } });
    if (!token || token.kind === 'oauth_refresh') return null;
    if (token.expiresAt && token.expiresAt.getTime() < Date.now()) return null;
    if (!token.lastUsedAt || Date.now() - token.lastUsedAt.getTime() > 60_000) {
      await this.tokens.update({ id: token.id }, { lastUsedAt: new Date() });
    }
    return this.users.findOne({ where: { id: token.userId } });
  }

  async revokeRawToken(raw: string): Promise<void> {
    await this.tokens.update({ tokenHash: hashToken(raw) }, { revokedAt: new Date() });
  }

  async listMcpTokens(userId: string) {
    const rows = await this.tokens.find({
      where: { userId, kind: 'mcp', revokedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
    return rows.map((t) => ({ id: t.id, label: t.label, created_at: t.createdAt, last_used_at: t.lastUsedAt }));
  }

  async revokeTokenById(userId: string, id: string): Promise<void> {
    const r = await this.tokens.update({ id, userId }, { revokedAt: new Date() });
    if (!r.affected) throw new CommerceError('NOT_FOUND', 'Token not found');
  }

  async updateProfile(user: UserEntity, input: UpdateProfileInput): Promise<UserEntity> {
    if (input.name !== undefined) user.name = input.name;
    if (input.diet !== undefined) user.diet = input.diet;
    if (input.allergens !== undefined) user.allergens = input.allergens;
    if (input.budget !== undefined) user.defaultBudget = input.budget ?? null;
    if (input.city !== undefined || input.locality !== undefined) {
      user.city = input.city ?? user.city;
      user.locality = input.locality === undefined ? user.locality : input.locality;
      const loc = resolveLocation(user.city, user.locality);
      user.lat = loc.lat;
      user.lng = loc.lng;
      if (input.address_line === undefined) user.addressLine = `${user.locality ?? 'City centre'}, ${user.city}`;
    }
    if (input.address_line !== undefined) user.addressLine = input.address_line;
    return this.users.save(user);
  }

  private async createUser(p: {
    email: string; password: string; name: string; diet: UserEntity['diet']; allergens: string[];
    city: string; locality: string | null; addressLine: string; budget: number | null; isEvalUser?: boolean;
  }): Promise<UserEntity> {
    const loc = resolveLocation(p.city, p.locality);
    const user = this.users.create({
      email: p.email.toLowerCase(),
      passwordHash: await bcrypt.hash(p.password, config.auth.bcryptRounds),
      name: p.name,
      diet: p.diet,
      allergens: p.allergens,
      city: p.city,
      locality: p.locality,
      addressLine: p.addressLine,
      lat: loc.lat,
      lng: loc.lng,
      defaultBudget: p.budget,
      isEvalUser: p.isEvalUser ?? false,
    });
    return this.users.save(user);
  }
}
