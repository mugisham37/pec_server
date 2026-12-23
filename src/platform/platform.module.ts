import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { OrgModule } from '../org/org.module.js';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';

@Module({ imports: [IdentityModule, OrgModule], controllers: [PlatformController], providers: [PlatformService] })
export class PlatformModule {}
