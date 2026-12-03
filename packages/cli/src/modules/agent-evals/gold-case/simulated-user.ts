import type { Logger } from '@n8n/backend-common';
import { createAgentUserProxy, type AgentUserProxy } from '@n8n/instance-ai/simulated-user';

import type { CheckerContext, CheckerModelResolver } from '../session-goal/checker-model-resolver';

/**
 * Builds the simulated user of a gold case replay with the model of the resolver, so it runs with the
 * credential of the user. The model is the same for every candidate model of a comparison: it comes
 * from the saved config of the agent and not from the model under test.
 */
export async function createGoldCaseUser(
	deps: { resolver: CheckerModelResolver; logger: Logger },
	ctx: CheckerContext,
): Promise<AgentUserProxy> {
	const resolvedModel = await deps.resolver.resolve(ctx);
	return createAgentUserProxy({
		resolvedModel,
		// A warning holds the error of the model call. It never holds the messages of the conversation.
		logger: {
			warn: (message) => deps.logger.warn(`[GoldCaseUser] ${message}`, { agentId: ctx.agentId }),
		},
	});
}
