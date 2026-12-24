import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { CartModule } from './cart/cart.module';
import { CatalogModule } from './catalog/catalog.module';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { config } from './config';
import { DatabaseModule } from './database/database.module';
import { GenieModule } from './genie/genie.module';
import { GroupModule } from './group/group.module';
import { McpModule } from './mcp/mcp.module';
import { OAuthModule } from './oauth/oauth.module';
import { OpsModule } from './ops/ops.module';
import { OrdersModule } from './orders/orders.module';

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.rateLimit.apiPerMinute }]),
    DatabaseModule,
    AuthModule,
    CatalogModule,
    CartModule,
    OrdersModule,
    McpModule,
    OAuthModule,
    GenieModule,
    GroupModule,
    OpsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
