import { Controller, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { Public } from '../shared/auth/decorators.js';
import { hookProvider } from './payments.schemas.js';
import { WebhooksService } from './webhooks.service.js';
import type { z } from 'zod';

type RawRequest = IncomingMessage & { rawBody?: Buffer; body?: unknown };

@Controller('api/hooks')
export class HooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  private handle(provider: z.output<typeof hookProvider>, req: RawRequest) {
    const query = Object.fromEntries(new URL(req.url ?? '/', 'http://localhost').searchParams);
    return this.webhooks.receive(provider, { headers: req.headers, raw: req.rawBody?.toString('utf8') ?? '', body: req.body, query });
  }

  @Public()
  @Post(':provider')
  @HttpCode(200)
  post(@Param('provider', { schema: hookProvider }) provider: z.output<typeof hookProvider>, @Req() req: RawRequest) {
    return this.handle(provider, req);
  }

  /** MTN MoMo delivers callbacks with PUT. */
  @Public()
  @Put(':provider')
  @HttpCode(200)
  put(@Param('provider', { schema: hookProvider }) provider: z.output<typeof hookProvider>, @Req() req: RawRequest) {
    return this.handle(provider, req);
  }
}
