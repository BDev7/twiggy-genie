import { Controller, Get, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import { CatalogService } from '../catalog/catalog.service';
import { config } from '../config';

@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly catalog: CatalogService,
  ) {}

  /** Liveness: the process is up. Cheap, no dependencies. */
  @Get()
  live() {
    return { ok: true, llm_configured: !!config.llm.apiKey, model: config.llm.model };
  }

  /** Readiness: the database answers and the catalogue is loaded. */
  @Get('ready')
  async ready(@Res() res: Response) {
    const t0 = Date.now();
    try {
      await this.ds.query('SELECT 1');
      await this.catalog.ensureLoaded();
      res.json({ ok: true, db_ms: Date.now() - t0 });
    } catch (e) {
      res.status(503).json({ ok: false, error: (e as Error).message });
    }
  }
}
