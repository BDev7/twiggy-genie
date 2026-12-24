import { Global, Module } from '@nestjs/common';
import { OrderEventsBus } from './order-events';
import { OrderSimulator } from './order-simulator';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Global()
@Module({
  controllers: [OrdersController],
  providers: [OrdersService, OrderSimulator, OrderEventsBus],
  exports: [OrdersService, OrderEventsBus, OrderSimulator],
})
export class OrdersModule {}
