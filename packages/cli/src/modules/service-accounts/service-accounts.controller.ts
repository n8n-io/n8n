import {
	CreateServiceAccountDto,
	PaginationDto,
	type ServiceAccountListResponse,
	type ServiceAccountResponse,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, GlobalScope, Param, Post, Query, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { ServiceAccountManagementService } from './service-account-management.service';

/** Registered only with the service accounts feature flag on. See `ServiceAccountsModule`. */
@RestController('/service-accounts')
export class ServiceAccountsController {
	constructor(private readonly serviceAccounts: ServiceAccountManagementService) {}

	@Post('/')
	@GlobalScope('serviceAccount:create')
	async create(
		req: AuthenticatedRequest,
		_res: Response,
		@Body body: CreateServiceAccountDto,
	): Promise<ServiceAccountResponse> {
		return await this.serviceAccounts.create(req.user, body, req.ctx ?? {});
	}

	@Get('/')
	@GlobalScope('serviceAccount:list')
	async list(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: PaginationDto,
	): Promise<ServiceAccountListResponse> {
		return await this.serviceAccounts.list(query);
	}

	@Get('/:id')
	@GlobalScope('serviceAccount:read')
	async get(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
	): Promise<ServiceAccountResponse> {
		return await this.serviceAccounts.get(id);
	}
}
