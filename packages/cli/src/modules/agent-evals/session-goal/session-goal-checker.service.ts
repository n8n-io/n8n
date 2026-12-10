import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import type { AgentSessionDetail } from '@/modules/agents/agent-context.contracts';

import { AgentOwnModelResolver, type CheckerContext } from './checker-model-resolver';
import { checkSessionGoal, type SessionGoalResult } from './session-goal-check';

/**
 * Entry point for callers (the replay runner, the gold case selection). It binds the resolver that
 * chooses the checker model. To change the choice, inject another `CheckerModelResolver` here.
 */
@Service()
export class SessionGoalChecker {
	constructor(
		private readonly logger: Logger,
		private readonly resolver: AgentOwnModelResolver,
	) {}

	/** With a `goal`, the check grades the session against it and does not look for the goal. */
	async check(
		session: AgentSessionDetail,
		ctx: CheckerContext,
		goal?: string,
	): Promise<SessionGoalResult> {
		return await checkSessionGoal(
			{ resolver: this.resolver, logger: this.logger },
			session,
			ctx,
			goal,
		);
	}
}
