import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { AgentSessionDetail } from '@/modules/agents/agent-context.contracts';

import type { AgentOwnModelResolver } from '../checker-model-resolver';
import { checkSessionGoal, type SessionGoalResult } from '../session-goal-check';
import { SessionGoalChecker } from '../session-goal-checker.service';

vi.mock('../session-goal-check', () => ({ checkSessionGoal: vi.fn() }));

describe('SessionGoalChecker', () => {
	it('passes the resolver and the logger to checkSessionGoal and returns its result', async () => {
		const logger = mock<Logger>();
		const resolver = mock<AgentOwnModelResolver>();
		const session = mock<AgentSessionDetail>();
		const ctx = { agentId: 'agent-1', projectId: 'project-1', user: mock<User>() };
		const result: SessionGoalResult = {
			status: 'completed',
			goal: 'Book a room',
			verdict: 'achieved',
			reason: 'It worked.',
			usage: null,
			latencyMs: 5,
		};
		vi.mocked(checkSessionGoal).mockResolvedValue(result);

		const checked = await new SessionGoalChecker(logger, resolver).check(session, ctx);

		expect(checked).toBe(result);
		expect(checkSessionGoal).toHaveBeenCalledWith({ resolver, logger }, session, ctx, undefined);
	});
});
