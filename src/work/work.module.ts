import { Module } from '@nestjs/common';
import { SupportService } from './support.service.js';
import { AccountSupportController, ContactController, SupportController, WorkController } from './work.controller.js';
import { WorkService } from './work.service.js';

@Module({ controllers: [WorkController, SupportController, ContactController, AccountSupportController], providers: [WorkService, SupportService], exports: [WorkService, SupportService] })
export class WorkModule {}
