import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CITIES, LOCALITIES } from '../catalog/geo';
import { CommerceError } from '../common/errors';
import { parseOrThrow } from '../common/validation';
import { config } from '../config';
import type { UserEntity } from '../database/entities';
import { DIETS, KNOWN_ALLERGENS } from '../guardrails/policy';
import { AuthGuard, CurrentUser, extractToken } from './auth.guard';
import { createTokenSchema, evalTokenSchema, loginSchema, signupSchema, updateProfileSchema } from './auth.schemas';
import { AuthService, toPublicUser } from './auth.service';

@Controller('api')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('meta')
  meta() {
    return {
      cities: CITIES,
      localities: Object.fromEntries(Object.entries(LOCALITIES).map(([c, l]) => [c, Object.keys(l)])),
      diets: DIETS,
      allergens: KNOWN_ALLERGENS,
      high_value_threshold: config.commerce.highValueThreshold,
    };
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/signup')
  async signup(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const { user, token } = await this.auth.signup(parseOrThrow(signupSchema, body));
    this.setSessionCookie(res, token);
    return { user: toPublicUser(user) };
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const { email, password } = parseOrThrow(loginSchema, body);
    const { user, token } = await this.auth.login(email, password);
    this.setSessionCookie(res, token);
    return { user: toPublicUser(user) };
  }

  @Post('auth/logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = extractToken(req);
    if (token) await this.auth.revokeRawToken(token);
    res.clearCookie(config.auth.sessionCookie, { path: '/' });
    return { ok: true };
  }

  /**
   * Required contract for automated tests. Creates a fresh user with the given
   * profile and returns a bearer token usable at /mcp.
   */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('eval/token')
  @HttpCode(200)
  async evalToken(@Body() body: unknown) {
    if (!config.auth.evalTokenEnabled) throw new CommerceError('NOT_FOUND', 'Eval tokens are disabled');
    const { user, token } = await this.auth.createEvalUser(parseOrThrow(evalTokenSchema, body ?? {}));
    return { token, user_id: user.id, profile: toPublicUser(user).profile };
  }

  @UseGuards(AuthGuard)
  @Get('me')
  me(@CurrentUser() user: UserEntity) {
    return { user: toPublicUser(user) };
  }

  @UseGuards(AuthGuard)
  @Patch('me/profile')
  async updateProfile(@CurrentUser() user: UserEntity, @Body() body: unknown) {
    const updated = await this.auth.updateProfile(user, parseOrThrow(updateProfileSchema, body));
    return { user: toPublicUser(updated) };
  }

  /** Personal MCP tokens for Claude Desktop / Cursor / MCP Inspector. Shown once. */
  @UseGuards(AuthGuard)
  @Post('me/tokens')
  async createMcpToken(@CurrentUser() user: UserEntity, @Body() body: unknown) {
    const { label } = parseOrThrow(createTokenSchema, body ?? {});
    const token = await this.auth.issueToken(user.id, 'mcp', label, 90);
    return { token, label, note: 'Copy it now; it will not be shown again.' };
  }

  @UseGuards(AuthGuard)
  @Get('me/tokens')
  async listTokens(@CurrentUser() user: UserEntity) {
    return { tokens: await this.auth.listMcpTokens(user.id) };
  }

  @UseGuards(AuthGuard)
  @Delete('me/tokens/:id')
  async revokeToken(@CurrentUser() user: UserEntity, @Param('id') id: string) {
    await this.auth.revokeTokenById(user.id, id);
    return { ok: true };
  }

  private setSessionCookie(res: Response, token: string) {
    res.cookie(config.auth.sessionCookie, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.auth.cookieSecure,
      path: '/',
      maxAge: config.auth.sessionTtlDays * 86_400_000,
    });
  }
}
