import type { ModelConfig } from '@n8n/agents';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import { AgentConfigService } from '@/modules/agents/agent-config.service';
import { resolveCredentialAwareModelConfig } from '@/modules/agents/json-config/model-config';
import { createAgentCredentialProvider } from '@/modules/agents/utils/agent-credential-provider';

export interface CheckerContext {
	agentId: string;
	projectId: string;
	user: User;
}

/**
 * Chooses the model that runs the goal check. The check does not know how the choice is made, so a
 * fixed small model or an instance setting is a new resolver and no change to the check.
 */
export interface CheckerModelResolver {
	resolve(ctx: CheckerContext): Promise<ModelConfig>;
}

/**
 * Uses the model and the credential of the agent, as `judgeAgentAnswer` does. For a replay this is the
 * model under test, so it can grade itself higher than another model would.
 */
@Service()
export class AgentOwnModelResolver implements CheckerModelResolver {
	constructor(
		private readonly agentConfigService: AgentConfigService,
		private readonly credentialsService: CredentialsService,
	) {}

	async resolve(ctx: CheckerContext): Promise<ModelConfig> {
		const config = await this.agentConfigService.getConfig(ctx.agentId, ctx.projectId);
		if (!config.model || !config.credential) {
			throw new BadRequestError('This agent has no configured model and credential to check with.');
		}
		// The agent id attributes gateway-credential usage to this agent, as on a normal execution.
		const credentialProvider = createAgentCredentialProvider(
			this.credentialsService,
			ctx.projectId,
			ctx.user,
			ctx.agentId,
		);
		return await resolveCredentialAwareModelConfig(
			config.model,
			config.credential,
			credentialProvider,
		);
	}
}
