import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { CommerceError } from './errors';

/** Every error leaves the API as { error, message, details? } with the right status. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;
    if (exception instanceof CommerceError) {
      res.status(exception.status).json(exception.toJSON());
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const message = typeof body === 'string' ? body : ((body as { message?: unknown }).message ?? exception.message);
      res.status(status).json({ error: status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR', message });
      return;
    }
    // Errors from body parsing (invalid JSON, too large, bad encoding) carry a client status.
    const e = exception as { status?: number; statusCode?: number; expose?: boolean; type?: string; message?: string };
    const clientStatus = e?.status ?? e?.statusCode;
    if (e?.expose && clientStatus && clientStatus >= 400 && clientStatus < 500) {
      const code = e.type === 'entity.too.large' ? 'PAYLOAD_TOO_LARGE' : e.type === 'entity.parse.failed' ? 'INVALID_JSON' : 'BAD_REQUEST';
      res.status(clientStatus).json({ error: code, message: e.message ?? 'Bad request' });
      return;
    }
    this.log.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(500).json({ error: 'INTERNAL', message: 'Something went wrong' });
  }
}
