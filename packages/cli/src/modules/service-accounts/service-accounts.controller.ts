import {
	CreateServiceAccountCredentialDto,
	CreateServiceAccountDto,
	ListServiceAccountsQueryDto,
	type ServiceAccountCredentialCreatedResponse,
	type ServiceAccountCredentialResponse,
	type ServiceAccountListResponse,
	type ServiceAccountResponse,
	UpdateServiceAccountDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	GlobalScope,
	Param,
	Patch,
	Post,
	Query,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { ServiceAccountCredentialsService } from './service-account-credentials.service';
import { ServiceAccountManagementService } from './service-account-management.service';

/** Registered only with the service accounts feature flag on. See `ServiceAccountsModule`. */
@RestController('/service-accounts')
export class ServiceAccountsController {
	constructor(
		private readonly serviceAccounts: ServiceAccountManagementService,
		private readonly credentials: ServiceAccountCredentialsService,
	) {}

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
		@Query query: ListServiceAccountsQueryDto,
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

	@Patch('/:id')
	@GlobalScope('serviceAccount:update')
	async update(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
		@Body body: UpdateServiceAccountDto,
	): Promise<ServiceAccountResponse> {
		return await this.serviceAccounts.update(req.user, id, body, req.ctx ?? {});
	}

	@Post('/:id/disable')
	@GlobalScope('serviceAccount:update')
	async disable(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
	): Promise<ServiceAccountResponse> {
		return await this.serviceAccounts.disable(req.user, id, req.ctx ?? {});
	}

	@Post('/:id/enable')
	@GlobalScope('serviceAccount:update')
	async enable(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
	): Promise<ServiceAccountResponse> {
		return await this.serviceAccounts.enable(req.user, id, req.ctx ?? {});
	}

	@Delete('/:id')
	@GlobalScope('serviceAccount:delete')
	async delete(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
	): Promise<{ success: true }> {
		await this.serviceAccounts.delete(req.user, id, req.ctx ?? {});
		return { success: true };
	}

	@Get('/:id/credentials')
	@GlobalScope('serviceAccount:read')
	async listCredentials(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
	): Promise<ServiceAccountCredentialResponse[]> {
		return await this.credentials.list(id);
	}

	/** The response holds the secret. No other request shows it again. */
	@Post('/:id/credentials')
	@GlobalScope('serviceAccount:update')
	async createCredential(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
		@Body body: CreateServiceAccountCredentialDto,
	): Promise<ServiceAccountCredentialCreatedResponse> {
		return await this.credentials.create(req.user, id, body, req.ctx ?? {});
	}

	@Post('/:id/credentials/:credentialId/revoke')
	@GlobalScope('serviceAccount:update')
	async revokeCredential(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
		@Param('credentialId') credentialId: string,
	): Promise<ServiceAccountCredentialResponse> {
		return await this.credentials.revoke(req.user, id, credentialId, req.ctx ?? {});
	}
}
