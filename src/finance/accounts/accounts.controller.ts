import { ifMatch } from '../../identity/users.controller.js';
import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { Can } from '../../shared/auth/decorators.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { accountSchema, ledgerAccountPatch, ledgerAccountSchema, ref, setupAccountSchema, transferSchema, uuid } from '../finance.schemas.js';
import { AccountsService } from './accounts.service.js';
import { SetupMoneyService } from './setup-money.service.js';

@Controller()
export class AccountsController {
  constructor(
    private readonly service: AccountsService,
    private readonly setup: SetupMoneyService,
  ) {}

  @Get('ledger-accounts')
  @Can('transactions', 'view')
  chart() {
    return this.service.chart();
  }

  @Post('ledger-accounts')
  @Can('accounts', 'edit')
  createLedgerAccount(@Body({ schema: ledgerAccountSchema }) body: z.output<typeof ledgerAccountSchema>) {
    return this.service.createLedgerAccount(body);
  }

  @Patch('ledger-accounts/:code')
  @Can('accounts', 'edit')
  rename(@Param('code', { schema: ref }) code: string, @Body({ schema: ledgerAccountPatch }) body: z.output<typeof ledgerAccountPatch>, @Headers('if-match') match?: string) {
    return this.service.renameLedgerAccount(code, body.name, ifMatch(match));
  }

  @Get('accounts')
  @Can('accounts', 'view')
  list() {
    return this.service.list();
  }

  @Post('accounts')
  @Can('accounts', 'edit')
  @Idempotent()
  create(@Body({ schema: accountSchema }) body: z.output<typeof accountSchema>) {
    return this.service.create(body);
  }

  @Post('transfers')
  @Can('accounts', 'edit')
  @Idempotent()
  transfer(@Body({ schema: transferSchema }) body: z.output<typeof transferSchema>) {
    return this.service.transfer(body);
  }

  @Post('transfers/:id/reverse')
  @HttpCode(200)
  @Can('accounts', 'edit')
  @Idempotent()
  reverse(@Param('id', { schema: uuid }) id: string) {
    return this.service.reverseTransfer(id);
  }

  @Post('setup/money/accounts')
  @Can('settings.company', 'edit')
  @Idempotent()
  addSetupAccount(@Body({ schema: setupAccountSchema }) body: z.output<typeof setupAccountSchema>) {
    return this.setup.save(body);
  }

  @Put('setup/money/accounts/:id')
  @Can('settings.company', 'edit')
  @Idempotent()
  saveSetupAccount(@Param('id', { schema: uuid }) id: string, @Body({ schema: setupAccountSchema }) body: z.output<typeof setupAccountSchema>, @Headers('if-match') match?: string) {
    return this.setup.save(body, id, ifMatch(match));
  }

  @Delete('setup/money/accounts/:id')
  @Can('settings.company', 'edit')
  removeSetupAccount(@Param('id', { schema: uuid }) id: string) {
    return this.setup.remove(id);
  }

  @Post('setup/money/accounts/:id/restore')
  @HttpCode(200)
  @Can('settings.company', 'edit')
  restoreSetupAccount(@Param('id', { schema: uuid }) id: string) {
    return this.setup.restore(id);
  }
}
