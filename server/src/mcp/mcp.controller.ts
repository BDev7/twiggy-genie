import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { All, Controller, Logger, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { extractToken } from '../auth/auth.guard';
import { config } from '../config';
import { AuthService } from '../auth/auth.service';
import { McpServerFactory } from './mcp-server.factory';

/**
 * Remote MCP endpoint (Streamable HTTP, stateless). Every request carries
 * `Authorization: Bearer <token>`; we resolve the user, build a server bound to that
 * user, handle the JSON-RPC message, and tear it down.
 */
@Throttle({ default: { limit: config.rateLimit.mcpPerMinute, ttl: 60_000 } })
@Controller('mcp')
export class McpController {
  private readonly log = new Logger('MCP');

  constructor(
    private readonly auth: AuthService,
    private readonly factory: McpServerFactory,
  ) {}

  @Post()
  async handle(@Req() req: Request, @Res() res: Response) {
    const header = req.headers.authorization;
    const token = header?.toLowerCase().startsWith('bearer ') ? extractToken(req) : null;
    const user = await this.auth.resolveToken(token);
    if (!user) {
      res
        .status(401)
        .set(
          'WWW-Authenticate',
          `Bearer error="invalid_token", error_description="Missing or invalid access token", resource_metadata="${getOAuthProtectedResourceMetadataUrl(new URL(`${config.publicBaseUrl}/mcp`))}"`,
        )
        .json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized: send Authorization: Bearer <token>. Sign in with OAuth (see WWW-Authenticate), or get a token from POST /api/eval/token or the Genie settings page.' }, id: null });
      return;
    }

    const server = this.factory.create(user);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      this.log.error((e as Error).stack);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  }

  /** Stateless server: no standalone SSE stream and no sessions to delete. */
  @All()
  notAllowed(@Res() res: Response) {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null });
  }
}
