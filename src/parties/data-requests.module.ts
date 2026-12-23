import { Module } from '@nestjs/common';
import { DataRequestsService } from './data-requests.service.js';
import { PartyRecordsService } from './parties.service.js';

/** In the app for the requests, in the worker for the job that runs them. */
@Module({ providers: [PartyRecordsService, DataRequestsService], exports: [DataRequestsService] })
export class DataRequestsModule {}
