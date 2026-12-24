import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { DemoSeeder } from './demo-seeder';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, AuthGuard, DemoSeeder],
  exports: [AuthService, AuthGuard],
})
export class AuthModule {}
