import { AgentHitlOptionsQueryDto, AgentSlackAccessOptionsQueryDto } from '@n8n/api-types';
import { AgentsConfig, isHumanReviewEnabled } from '@n8n/config';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, Param, ProjectScope, Query, RestController } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';
import { AgentChannelHitlService } from './agent-channel-hitl.service';

@RestController('/projects/:projectId/agents/v2')
export class AgentHitlChannelsController {
	constructor(
		private readonly channels: AgentChannelHitlService,
		private readonly agentsConfig: AgentsConfig,
	) {}
	@Get('/:agentId/hitl/channels')
	@ProjectScope('agent:read')
	async list(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: unknown,
		@Param('agentId') agentId: string,
	) {
		await this.assertEnabled();
		return await this.channels.listChannels(req.user, req.params.projectId, agentId);
	}
	@Get('/:agentId/hitl/channel-options')
	@ProjectScope('agent:read')
	async options(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: unknown,
		@Param('agentId') agentId: string,
		@Query query: AgentHitlOptionsQueryDto,
	) {
		await this.assertEnabled();
		return await this.channels.listOptions(req.user, req.params.projectId, agentId, query);
	}

	@Get('/:agentId/integrations/slack/access-options')
	@ProjectScope('agent:update')
	async slackAccessOptions(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: unknown,
		@Param('agentId') agentId: string,
		@Query query: AgentSlackAccessOptionsQueryDto,
	) {
		return await this.channels.listOptions(
			req.user,
			req.params.projectId,
			agentId,
			{ ...query, channel: 'slack', field: 'recipient' },
			'chat-access',
		);
	}

	/** Approval lookups need the human review module. */
	private async assertEnabled() {
		if (!(await isHumanReviewEnabled(this.agentsConfig)))
			throw new NotFoundError('Human review is not enabled');
	}
}
