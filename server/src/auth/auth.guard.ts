import { CanActivate, ExecutionContext, Injectable, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import type { UserEntity } from '../database/entities';
import { AuthService } from './auth.service';

export interface AuthedRequest extends Request {
  user: UserEntity;
  /** The raw bearer token for this request; Genie forwards it to the MCP server. */
  authToken: string;
}

/** Bearer header first (MCP clients, evals), then the httpOnly session cookie (web app). */
export function extractToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  const cookie = (req as Request & { cookies?: Record<string, string> }).cookies?.[config.auth.sessionCookie];
  return cookie ?? null;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = extractToken(req);
    const user = await this.auth.resolveToken(token);
    if (!user || !token) throw new CommerceError('UNAUTHORIZED', 'Sign in or send a valid bearer token');
    req.user = user;
    req.authToken = token;
    return true;
  }
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().user);
