// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
import { McpDiscoveryVisitRequestDto, McpDiscoveryVisitV2RequestDto } from './mcp-discovery.dto';
import { AuthenticatedRequest } from '@n8n/db';
import { Body, GlobalScope, Post, RestController } from '@n8n/decorators';
import { Response } from 'express';

import { McpDiscoveryEnrollmentService } from './enrollment.service';

@RestController('/me/mcp-discovery')
export class McpDiscoveryController {
	constructor(private readonly enrollment: McpDiscoveryEnrollmentService) {}

	// This route reads or changes only the authenticated user's experiment state.
	@Post('/visit')
	async visit(req: AuthenticatedRequest, _: Response, @Body payload: McpDiscoveryVisitRequestDto) {
		return await this.enrollment.visit(req.user, payload);
	}

	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	@Post('/visit-v2')
	@GlobalScope('mcp:manage')
	async visitV2(
		req: AuthenticatedRequest,
		_: Response,
		@Body payload: McpDiscoveryVisitV2RequestDto,
	) {
		return await this.enrollment.visitV2(req.user, payload);
	}
	// EOF Experiment cleanup
}
// EOF Experiment cleanup
