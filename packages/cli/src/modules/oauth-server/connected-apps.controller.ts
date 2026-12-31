import {
	ListConnectedAppsQueryDto,
	type ListConnectedAppsResponseDto,
	RevokeConnectedAppQueryDto,
} from '@n8n/api-types';
import { AuthenticatedRequest } from '@n8n/db';
import { Delete, Get, Param, Query, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { ConnectedAppsService } from './connected-apps.service';

@RestController('/connected-apps')
export class ConnectedAppsController {
	constructor(private readonly connectedAppsService: ConnectedAppsService) {}

	// No role scope required, as for API keys: every user may list their own apps. The service
	// restricts the apps of other users to `apiKey:manage` holders.
	@Get('/')
	async list(
		req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListConnectedAppsQueryDto,
	): Promise<ListConnectedAppsResponseDto> {
		return await this.connectedAppsService.list(req.user, query);
	}

	// No role scope required: a user can always revoke their own apps. The service restricts
	// the apps of other users to `apiKey:manage` holders.
	@Delete('/:clientId')
	async revoke(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('clientId') clientId: string,
		@Query query: RevokeConnectedAppQueryDto,
	): Promise<{ success: boolean }> {
		await this.connectedAppsService.revoke(req.user, clientId, query.userId);
		return { success: true };
	}
}
