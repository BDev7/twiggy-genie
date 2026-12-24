import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { parseOrThrow } from '../common/validation';
import type { UserEntity } from '../database/entities';
import { menuSchema, searchSchema } from './catalog.schemas';
import { CatalogService } from './catalog.service';

/** Query strings are all strings; coerce the numeric/boolean ones before validating. */
function coerceQuery(q: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === '') continue;
    if (v === 'true' || v === 'false') out[k] = v === 'true';
    else if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && k !== 'query') out[k] = Number(v);
    else if (k === 'exclude_allergens' && typeof v === 'string') out[k] = v.split(',');
    else out[k] = v;
  }
  return out;
}

@UseGuards(AuthGuard)
@Controller('api/restaurants')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  search(@CurrentUser() user: UserEntity, @Query() q: Record<string, unknown>) {
    return this.catalog.search(user, parseOrThrow(searchSchema, coerceQuery(q)));
  }

  @Get(':id/menu')
  menu(@CurrentUser() user: UserEntity, @Param('id') id: string, @Query() q: Record<string, unknown>) {
    return this.catalog.menu(user, parseOrThrow(menuSchema, { ...coerceQuery(q), restaurant_id: id }));
  }
}
