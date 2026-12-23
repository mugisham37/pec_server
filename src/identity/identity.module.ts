import { Module } from '@nestjs/common';
import { AccessController } from './access.controller.js';
import { AccessService } from './access.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { DelegationsService } from './delegations.service.js';
import { LinksService } from './links.service.js';
import { LockoutService } from './lockout.service.js';
import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';
import { RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';
import { UiStateController } from './ui-state.controller.js';
import { UiStateService } from './ui-state.service.js';
import { UsersController } from './users.controller.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [AuthController, MeController, UsersController, RolesController, AccessController, UiStateController],
  providers: [AuthService, MeService, UsersService, UsersRepository, RolesService, AccessService, UiStateService, DelegationsService, LinksService, LockoutService],
  exports: [DelegationsService, LinksService],
})
export class IdentityModule {}
