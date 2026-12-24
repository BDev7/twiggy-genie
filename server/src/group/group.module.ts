import { Module } from '@nestjs/common';
import { GroupOrderController } from './group.controller';
import { GroupOrderService } from './group.service';

@Module({ controllers: [GroupOrderController], providers: [GroupOrderService] })
export class GroupModule {}
