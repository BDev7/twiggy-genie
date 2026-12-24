import { Module } from '@nestjs/common';
import { McpServerFactory } from './mcp-server.factory';
import { McpController } from './mcp.controller';

@Module({ controllers: [McpController], providers: [McpServerFactory], exports: [McpServerFactory] })
export class McpModule {}
