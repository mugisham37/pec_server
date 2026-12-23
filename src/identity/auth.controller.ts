import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Public } from '../shared/auth/decorators.js';
import { AuthService, type Http } from './auth.service.js';
import { acceptInviteSchema, forgotSchema, resetSchema, signInSchema, token, verifySchema } from './identity.schemas.js';

const limited = { default: { limit: 10, ttl: 60_000 } };

@Public()
@Throttle(limited)
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('sign-in')
  @HttpCode(200)
  signIn(@Body({ schema: signInSchema }) body: z.output<typeof signInSchema>, @Req() req: Http['req'], @Res({ passthrough: true }) res: unknown) {
    return this.auth.signIn(body, { req, res });
  }

  @Get('2fa/pending')
  pending(@Req() req: Http['req']) {
    return this.auth.pendingSignIn({ req, res: undefined });
  }

  @Post('2fa/verify')
  @HttpCode(200)
  verify(@Body({ schema: verifySchema }) body: z.output<typeof verifySchema>, @Req() req: Http['req'], @Res({ passthrough: true }) res: unknown) {
    return this.auth.verify(body, { req, res });
  }

  @Post('sign-out')
  @HttpCode(204)
  async signOut() {
    await this.auth.signOut();
  }

  @Post('password/forgot')
  @HttpCode(204)
  async forgot(@Body({ schema: forgotSchema }) body: z.output<typeof forgotSchema>) {
    await this.auth.forgot(body.email);
  }

  @Get('password/reset/:token')
  checkReset(@Param('token', { schema: token }) value: string) {
    return this.auth.checkReset(value);
  }

  @Post('password/reset')
  @HttpCode(204)
  async reset(@Body({ schema: resetSchema }) body: z.output<typeof resetSchema>) {
    await this.auth.reset(body.token, body.password);
  }

  @Get('invites/:token')
  checkInvite(@Param('token', { schema: token }) value: string) {
    return this.auth.checkInvite(value);
  }

  @Post('invites/:token/accept')
  @HttpCode(200)
  accept(
    @Param('token', { schema: token }) value: string,
    @Body({ schema: acceptInviteSchema }) body: z.output<typeof acceptInviteSchema>,
    @Req() req: Http['req'],
    @Res({ passthrough: true }) res: unknown,
  ) {
    return this.auth.acceptInvite(value, body, { req, res });
  }
}
