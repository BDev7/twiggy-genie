import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

/**
 * Hourly housekeeping so short-lived security records don't pile up:
 * expired OAuth requests and codes, unused expired order confirmations,
 * long-dead tokens, and stale eval users created by automated test runs.
 */
@Injectable()
export class MaintenanceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Maintenance');
  private timers: NodeJS.Timeout[] = [];

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timers.push(setTimeout(() => void this.run(), 60_000).unref(), setInterval(() => void this.run(), 3600_000).unref());
  }

  onApplicationShutdown() {
    this.timers.forEach(clearTimeout);
  }

  async run(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const exec = async (name: string, sql: string) => {
      const r = await this.ds.query(sql);
      counts[name] = Array.isArray(r) && typeof r[1] === 'number' ? r[1] : 0;
    };
    try {
      await exec('oauth_requests', `DELETE FROM oauth_requests WHERE expires_at < now()`);
      await exec('oauth_codes', `DELETE FROM oauth_codes WHERE expires_at < now() - interval '1 day'`);
      await exec('confirmations', `DELETE FROM order_confirmations c WHERE c.used_at IS NULL AND c.expires_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.confirmation_id = c.id)`);
      await exec('tokens', `DELETE FROM api_tokens WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days') OR (expires_at < now() - interval '30 days')`);
      await exec('eval_users', `DELETE FROM users WHERE is_eval_user AND created_at < now() - interval '14 days'`);
      this.log.log(`Cleanup: ${JSON.stringify(counts)}`);
    } catch (e) {
      this.log.warn(`Cleanup failed: ${(e as Error).message}`);
    }
    return counts;
  }
}
