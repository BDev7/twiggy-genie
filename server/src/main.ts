import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express from 'express';
import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import helmet from 'helmet';
import { join } from 'path';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { AppModule } from './app.module';
import { OAUTH_SCOPE, TwiggyOAuthProvider } from './oauth/oauth.provider';
import { config } from './config';

/** Middleware shared by the real server and the e2e tests. */
export function configureApp(app: NestExpressApplication): NestExpressApplication {
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Access log with a request id (echoed as X-Request-Id). Never logs headers or bodies.
  const http = new Logger('HTTP');
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    const incoming = req.headers['x-request-id'];
    const rid = typeof incoming === 'string' && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', rid);
    const t0 = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path.startsWith('/health') || process.env.NODE_ENV === 'test') return;
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const line = `${req.method} ${req.path} ${res.statusCode} ${ms.toFixed(1)}ms rid=${rid}`;
      if (res.statusCode >= 500) http.error(line);
      else http.log(line);
    });
    next();
  });
  // MCP clients must get JSON-RPC errors, even for bodies that aren't JSON at all.
  app.use('/mcp', express.json({ limit: '256kb' }), (err: Error & { type?: string; status?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
      res.status(err.status ?? 400).json({ jsonrpc: '2.0', error: { code: -32700, message: err.type === 'entity.too.large' ? 'Request too large' : 'Parse error: invalid JSON' }, id: null });
      return;
    }
    next(err);
  });
  app.use(express.json({ limit: '256kb' }));
  app.use('/oauth', express.urlencoded({ extended: false, limit: '16kb' }));
  app.use(cookieParser());
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
        },
      },
    }),
  );

  // OAuth 2.1 for MCP clients (RFC 8414 metadata, RFC 9728 protected-resource metadata,
  // RFC 7591 dynamic registration, PKCE). Lets Claude's "Add custom connector" sign users in.
  app.use(
    mcpAuthRouter({
      provider: app.get(TwiggyOAuthProvider),
      issuerUrl: new URL(config.publicBaseUrl),
      resourceServerUrl: new URL(`${config.publicBaseUrl}/mcp`),
      scopesSupported: [OAUTH_SCOPE],
      resourceName: 'Twiggy food ordering',
      serviceDocumentationUrl: new URL(`${config.publicBaseUrl}/`),
    }),
  );

  // Serve the Genie web app (web/dist) from the same origin: one deploy, no CORS.
  const webDist = process.env.WEB_DIST ?? join(__dirname, '..', '..', 'web', 'dist');
  if (existsSync(webDist)) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'GET' || /^\/(api|mcp|oauth|authorize|token|register|revoke|\.well-known)(\/|$)/.test(req.path) || req.path.startsWith('/health')) return next();
      res.sendFile(join(webDist, 'index.html'));
    });
  }
  return app;
}

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ['log', 'warn', 'error'] });
  return configureApp(app);
}

async function bootstrap() {
  const app = await createApp();
  await app.listen(config.port, '0.0.0.0');
  const log = new Logger('Bootstrap');

  // Graceful shutdown that can't hang: live SSE streams (order tracking) never end on their
  // own, so stop accepting, give in-flight requests 2s, then drop the rest; hard exit at 8s.
  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return process.exit(1); // second Ctrl+C: leave now
    stopping = true;
    log.log(`${signal} received, shutting down`);
    const server = app.getHttpServer() as import('http').Server;
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 2000).unref();
    setTimeout(() => process.exit(1), 8000).unref();
    await app.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  log.log(`Twiggy listening on :${config.port}  (MCP at /mcp, web at /)`);
  if (!config.llm.apiKey) log.warn('LLM_API_KEY is not set: Genie chat is disabled, the API and MCP server still work.');
}

if (require.main === module) void bootstrap();
