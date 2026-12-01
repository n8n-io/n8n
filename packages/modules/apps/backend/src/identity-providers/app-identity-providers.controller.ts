import { CreateAppIdentityProviderDto, UpdateAppIdentityProviderDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	GlobalScope,
	Param,
	Patch,
	Post,
	ProjectScope,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { AppIdentityProvidersService } from './app-identity-providers.service';

/** Admins manage the identity providers of the instance. */
@RestController('/apps/identity-providers')
export class AppIdentityProvidersController {
	constructor(private readonly providers: AppIdentityProvidersService) {}

	@Get('/')
	@GlobalScope('appIdentityProvider:list')
	async list() {
		return await this.providers.list();
	}

	@Post('/')
	@GlobalScope('appIdentityProvider:create')
	async create(
		_req: AuthenticatedRequest,
		_res: Response,
		@Body dto: CreateAppIdentityProviderDto,
	) {
		return await this.providers.create(dto);
	}

	@Get('/:providerId')
	@GlobalScope('appIdentityProvider:read')
	async get(_req: AuthenticatedRequest, _res: Response, @Param('providerId') id: string) {
		return await this.providers.get(id);
	}

	@Patch('/:providerId')
	@GlobalScope('appIdentityProvider:update')
	async update(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('providerId') id: string,
		@Body dto: UpdateAppIdentityProviderDto,
	) {
		return await this.providers.update(id, dto);
	}

	@Delete('/:providerId')
	@GlobalScope('appIdentityProvider:delete')
	async delete(_req: AuthenticatedRequest, _res: Response, @Param('providerId') id: string) {
		await this.providers.delete(id);
	}
}

/** App editors choose a provider for an app. They see only its name. */
@RestController('/projects/:projectId/app-identity-providers')
export class ProjectAppIdentityProvidersController {
	constructor(private readonly providers: AppIdentityProvidersService) {}

	@Get('/')
	@ProjectScope('app:update')
	async list() {
		return await this.providers.listSummaries();
	}
}
