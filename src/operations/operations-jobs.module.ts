import { Module } from '@nestjs/common';
import { ReceiptChaser } from './receipt-chaser.js';

/** Imported by the worker; shared services and TxService are global. */
@Module({ providers: [ReceiptChaser] })
export class OperationsJobsModule {}
