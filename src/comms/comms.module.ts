import { Module } from '@nestjs/common';
import { CommsAdminService } from './comms-admin.service.js';
import { CommsController } from './comms.controller.js';

/** Staff endpoints. `CommsService` and `CommsWebhooks` are global (shared services). */
@Module({ controllers: [CommsController], providers: [CommsAdminService] })
export class CommsModule {}
