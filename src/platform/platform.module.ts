import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { IdentityModule } from '../identity/identity.module.js';
import { OrgModule } from '../org/org.module.js';
import { AnnouncementsService } from './announcements.service.js';
import { FeatureInterceptor } from './feature.interceptor.js';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';
import { PublicAnnouncementsController } from './public-announcements.controller.js';
import { SystemHealthService } from './system-health.service.js';

@Module({
  imports: [IdentityModule, OrgModule],
  controllers: [PlatformController, PublicAnnouncementsController],
  providers: [PlatformService, AnnouncementsService, SystemHealthService, { provide: APP_INTERCEPTOR, useClass: FeatureInterceptor }],
})
export class PlatformModule {}
