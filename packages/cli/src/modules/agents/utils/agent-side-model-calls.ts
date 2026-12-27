import { runWithModelCallContext } from '@n8n/ai-utilities/model-usage';
import type { User } from '@n8n/db';

/**
 * Runs model calls that n8n makes for an agent outside its runs, such as eval judging or the
 * generation of test cases. They count as calls of the agent in the `evaluation` mode, so they
 * stay apart from the calls of its runs.
 */
export async function runAgentSideModelCalls<T>(
	ctx: { agentId: string; projectId: string; user: Pick<User, 'id'> },
	fn: () => Promise<T>,
): Promise<T> {
	return await runWithModelCallContext(
		{
			callerType: 'agent',
			executionMode: 'evaluation',
			agentId: ctx.agentId,
			projectId: ctx.projectId,
			userId: ctx.user.id,
		},
		fn,
	);
}
