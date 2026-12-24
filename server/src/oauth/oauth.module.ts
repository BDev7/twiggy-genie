import { Module } from '@nestjs/common';
import { OAuthController } from './oauth.controller';
import { TwiggyOAuthProvider } from './oauth.provider';

@Module({ controllers: [OAuthController], providers: [TwiggyOAuthProvider], exports: [TwiggyOAuthProvider] })
export class OAuthModule {}
