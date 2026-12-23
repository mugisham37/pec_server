import { Module } from '@nestjs/common';
import { SignaturesService } from './signatures.service.js';
import { AccountSignaturesController, SignaturesController, TemplatesController } from './templates.controller.js';
import { TemplatesService } from './templates.service.js';

@Module({
  controllers: [TemplatesController, SignaturesController, AccountSignaturesController],
  providers: [TemplatesService, SignaturesService],
  exports: [TemplatesService, SignaturesService],
})
export class TemplatesModule {}
