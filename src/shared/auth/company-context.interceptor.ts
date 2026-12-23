import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { CompanyContext } from '../tenancy.js';

/** Runs pipes and the handler inside the signed-in user's company (guards cannot wrap them). */
@Injectable()
export class CompanyContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const user = context.switchToHttp().getRequest().sessionUser;
    if (!user?.companyId) return next.handle();
    return new Observable((subscriber) =>
      CompanyContext.run({ companyId: user.companyId, userId: user.userId }, () => next.handle().subscribe(subscriber)),
    );
  }
}
