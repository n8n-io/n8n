import {
	ModelUsageCallsQueryDto,
	ModelUsageRangeQueryDto,
	type ModelUsageCallsResponse,
	type ModelUsageSummaryResponse,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Query, RestController } from '@n8n/decorators';

import { ModelUsageService } from './model-usage.service';

/** The model calls of the instance, for the settings page. Owners and admins only. */
@RestController('/model-usage')
export class ModelUsageController {
	constructor(private readonly modelUsageService: ModelUsageService) {}

	@Get('/calls')
	@GlobalScope('modelUsage:read')
	async listCalls(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Query query: ModelUsageCallsQueryDto,
	): Promise<ModelUsageCallsResponse> {
		return await this.modelUsageService.listCalls(query);
	}

	@Get('/summary')
	@GlobalScope('modelUsage:read')
	async getSummary(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Query query: ModelUsageRangeQueryDto,
	): Promise<ModelUsageSummaryResponse> {
		return await this.modelUsageService.getSummary(query);
	}
}
