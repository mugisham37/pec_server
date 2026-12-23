import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { from, switchMap } from 'rxjs';
import { featureOfPath, FeatureService } from '../shared/features.js';

/**
 * 404s public and account routes of a module the company has switched off (staff routes: AccessGuard).
 * An interceptor, because it needs `req.party` from AccountGuard.
 */
@Injectable()
export class FeatureInterceptor implements NestInterceptor {
  constructor(private readonly features: FeatureService) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest();
    const hit = featureOfPath(req.url ?? '');
    if (!hit || hit.surface === 'staff') return next.handle();
    const check = async () => {
      const slug = req.headers['x-company'];
      const companyId = hit.surface === 'account' ? req.party?.companyId : await this.features.publicCompany(typeof slug === 'string' ? slug : undefined);
      // An unknown company is rejected further in.
      if (companyId) await this.features.assert(companyId, hit.feature);
    };
    return from(check()).pipe(switchMap(() => next.handle()));
  }
}
