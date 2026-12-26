import {
	InsightsSourceBreakdownQueryDto,
	InsightsSourceQueryDto,
	type InsightsSourceBreakdownPage,
	type InsightsSourceDescriptor,
	type InsightsSourceReport,
} from '@n8n/api-types';
import { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Licensed, Param, Query, RestController } from '@n8n/decorators';

import { InsightsSourcesService } from './insights-sources.service';

/** The service also checks the `readScope` of the source. */
@RestController('/insights/sources')
export class InsightsSourcesController {
	constructor(private readonly sourcesService: InsightsSourcesService) {}

	@Get('/')
	@GlobalScope('insights:list')
	@Licensed('feat:insights:viewDashboard')
	list(req: AuthenticatedRequest): InsightsSourceDescriptor[] {
		return this.sourcesService.list(req.user);
	}

	/** The service checks the license, because a source can have data that does not need it. */
	@Get('/:sourceId')
	@GlobalScope('insights:list')
	async getReport(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Query query: InsightsSourceQueryDto,
	): Promise<InsightsSourceReport> {
		return await this.sourcesService.getReport(req.user, sourceId, query);
	}

	@Get('/:sourceId/breakdowns/:dimension')
	@GlobalScope('insights:list')
	@Licensed('feat:insights:viewDashboard')
	async getBreakdown(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Param('dimension') dimension: string,
		@Query query: InsightsSourceBreakdownQueryDto,
	): Promise<InsightsSourceBreakdownPage> {
		return await this.sourcesService.getBreakdown(req.user, sourceId, dimension, query);
	}
}
