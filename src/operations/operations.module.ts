import { Module } from '@nestjs/common';
import { ApprovalFlowsController, ApprovalsDeskController } from './approvals-desk.controller.js';
import { ApprovalsDeskService } from './approvals-desk.service.js';
import { HomeController } from './home.controller.js';
import { HomeRepository } from './home.repository.js';
import { HomeService } from './home.service.js';
import { ReceiptsService } from './receipts.service.js';
import { ReceiptsController, RequisitionsController } from './requisitions.controller.js';
import { RequisitionsRepository } from './requisitions.repository.js';
import { RequisitionsService } from './requisitions.service.js';

/** Needs the global SharedServicesModule and LedgerModule. */
@Module({
  controllers: [RequisitionsController, ReceiptsController, ApprovalsDeskController, ApprovalFlowsController, HomeController],
  providers: [RequisitionsRepository, RequisitionsService, ReceiptsService, ApprovalsDeskService, HomeRepository, HomeService],
  exports: [RequisitionsService, RequisitionsRepository],
})
export class OperationsModule {}
