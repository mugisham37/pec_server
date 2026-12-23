import { Module } from '@nestjs/common';
import { AccountsController } from './accounts/accounts.controller.js';
import { AccountsService } from './accounts/accounts.service.js';
import { SetupMoneyService } from './accounts/setup-money.service.js';
import { BillsController } from './bills/bills.controller.js';
import { BillsService } from './bills/bills.service.js';
import { BudgetsController } from './budgets/budgets.controller.js';
import { BudgetsService } from './budgets/budgets.service.js';
import { InvoicesController } from './invoices/invoices.controller.js';
import { InvoicesService } from './invoices/invoices.service.js';
import { MonthCloseService } from './reconciliation/month-close.service.js';
import { ReconciliationController } from './reconciliation/reconciliation.controller.js';
import { ReconciliationService } from './reconciliation/reconciliation.service.js';
import { ReportsController } from './reports/reports.controller.js';
import { ReportsService } from './reports/reports.service.js';
import { TransactionsController } from './transactions/transactions.controller.js';
import { TransactionsService } from './transactions/transactions.service.js';

/** Exports: InvoicesService.createDraft and BillsService.createDraft for orders and purchase orders. */
@Module({
  controllers: [AccountsController, TransactionsController, InvoicesController, BillsController, BudgetsController, ReconciliationController, ReportsController],
  providers: [AccountsService, SetupMoneyService, TransactionsService, InvoicesService, BillsService, BudgetsService, ReconciliationService, MonthCloseService, ReportsService],
  exports: [AccountsService, InvoicesService, BillsService],
})
export class FinanceModule {}
