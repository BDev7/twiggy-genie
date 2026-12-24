import { Body, Controller, Delete, Get, Post, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { parseOrThrow } from '../common/validation';
import type { UserEntity } from '../database/entities';
import { addToCartSchema } from './cart.schemas';
import { CartService } from './cart.service';

@UseGuards(AuthGuard)
@Controller('api/cart')
export class CartController {
  constructor(private readonly cart: CartService) {}

  @Get()
  view(@CurrentUser() user: UserEntity) {
    return this.cart.view(user);
  }

  @Post('items')
  add(@CurrentUser() user: UserEntity, @Body() body: unknown) {
    return this.cart.addItem(user, parseOrThrow(addToCartSchema, body));
  }

  @Delete()
  clear(@CurrentUser() user: UserEntity) {
    return this.cart.clear(user);
  }
}
