import { Controller, Sse } from '@nestjs/common';
import { AppError } from '../errors.js';
import { CompanyContext } from '../tenancy.js';
import { RealtimeService } from './realtime.service.js';
import { SignedIn } from '../auth/decorators.js';

@SignedIn()
@Controller('events')
export class EventStreamController {
  constructor(private readonly realtime: RealtimeService) {}

  @Sse('stream')
  stream() {
    const { companyId, userId } = CompanyContext.require();
    if (!userId) throw new AppError('forbidden', 'Sign in first.');
    return this.realtime.stream(companyId, userId);
  }
}
