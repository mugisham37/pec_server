import { Module } from '@nestjs/common';
import { AuditLogController } from './audit-log.controller.js';
import { AuditLogService } from './audit-log.service.js';
import { DocumentsController, UploadsController } from './documents.controller.js';
import { DocumentsRepository } from './documents.repository.js';
import { DocumentsService } from './documents.service.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  controllers: [UploadsController, DocumentsController, NotificationsController, AuditLogController],
  providers: [DocumentsRepository, DocumentsService, NotificationsService, AuditLogService],
})
export class RecordsModule {}
