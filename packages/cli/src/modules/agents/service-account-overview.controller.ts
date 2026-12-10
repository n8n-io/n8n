import {
	ServiceAccountOverviewQueryDto,
	type ServiceAccountOverviewResponse,
} from '@n8n/api-types';
import { Get, GlobalScope, Query, RestController } from '@n8n/decorators';

import { ServiceAccountOverviewService } from './service-account-overview.service';

/**
 * The service accounts list of the users settings. Its own path, so it cannot
 * collide with the `/service-accounts/:id` route of the service accounts module.
 */
@RestController('/service-accounts-overview')
export class ServiceAccountOverviewController {
	constructor(private readonly overview: ServiceAccountOverviewService) {}

	@Get('/')
	@GlobalScope('user:update')
	async list(
		_req: unknown,
		_res: unknown,
		@Query query: ServiceAccountOverviewQueryDto,
	): Promise<ServiceAccountOverviewResponse> {
		return await this.overview.list(query);
	}
}
