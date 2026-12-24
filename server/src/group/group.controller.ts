import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { parseOrThrow } from '../common/validation';
import type { UserEntity } from '../database/entities';
import { createGroupSchema, groupItemSchema, GroupOrderService } from './group.service';

@Controller('api/group-orders')
export class GroupOrderController {
  constructor(private readonly groups: GroupOrderService) {}

  @UseGuards(AuthGuard)
  @Post()
  create(@CurrentUser() user: UserEntity, @Body() body: unknown) {
    return this.groups.create(user, parseOrThrow(createGroupSchema, body));
  }

  @UseGuards(AuthGuard)
  @Get()
  mine(@CurrentUser() user: UserEntity) {
    return this.groups.listForHost(user);
  }

  /** Public: the share link is the capability. */
  @Get(':id')
  view(@Param('id') id: string) {
    return this.groups.view(id);
  }

  /** Public: friends add or change their own dishes. */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post(':id/items')
  @HttpCode(200)
  setItem(@Param('id') id: string, @Body() body: unknown) {
    return this.groups.setItem(id, parseOrThrow(groupItemSchema, body));
  }

  @UseGuards(AuthGuard)
  @Post(':id/checkout')
  @HttpCode(200)
  checkout(@CurrentUser() user: UserEntity, @Param('id') id: string) {
    return this.groups.checkout(user, id);
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  cancel(@CurrentUser() user: UserEntity, @Param('id') id: string) {
    return this.groups.cancel(user, id);
  }
}
