import type { User } from '@n8n/db';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { CredentialsService } from '@/credentials/credentials.service';
import type {
	AgentTestRunResult,
	AgentTestRunService,
	PreparedDraftRunResult,
} from '@/modules/agents/agent-test-run.service';
import { createAgentCredentialProvider } from '@/modules/agents/utils/agent-credential-provider';

import type { ExecuteTurn, TurnOutcome } from './conversation';

/**
 * The source that the executions of a replay record. The thread gate of the preview chat accepts only
 * its own sources, so it refuses a later turn of a replay session. Later turns skip that gate: this
 * executor made the session and owns it. The distinct source keeps replays out of the preview chat list.
 */
export const GOLD_CASE_REPLAY_SOURCE = 'gold-case-replay';

function toOutcome(result: AgentTestRunResult | PreparedDraftRunResult): TurnOutcome {
	if (result.status === 'session_not_found') {
		return { kind: 'error', message: 'The replay session was not found.' };
	}
	if (result.status === 'agent_misconfigured') {
		return {
			kind: 'error',
			message: `The agent is not runnable. Missing: ${result.missing.join(', ')}`,
		};
	}
	if (result.status === 'suspended') return { kind: 'needs_approval' };
	if (result.maxIterations) {
		return { kind: 'error', message: 'The agent stopped at its iteration limit.' };
	}
	return { kind: 'reply', response: result.response, executionId: result.executionId };
}

/**
 * Runs the turns of a replay on the preview path of the agent, as the preview chat does. Reads then
 * go through the guard and writes go to the gym. All turns share one session, so the agent sees the
 * whole conversation. The first turn makes the session with the id that the caller chose. Later turns
 * run on the prepared path of that session, see `GOLD_CASE_REPLAY_SOURCE`.
 */
export function createPreviewTurnExecutor(
	deps: { testRunService: AgentTestRunService; credentialsService: CredentialsService },
	input: {
		agentId: string;
		projectId: string;
		user: User;
		sessionId: string;
		abortSignal?: AbortSignal;
	},
): ExecuteTurn {
	const { agentId, projectId, user, sessionId, abortSignal } = input;
	let firstTurn = true;
	return async (message) => {
		const newSession = firstTurn;
		firstTurn = false;
		try {
			const result = newSession
				? await deps.testRunService.executeDraftRun({
						agentId,
						projectId,
						user,
						message,
						sessionId,
						newSession: true,
						previewChat: true,
						source: GOLD_CASE_REPLAY_SOURCE,
						credentialProvider: createAgentCredentialProvider(
							deps.credentialsService,
							projectId,
							user,
						),
						...(abortSignal ? { abortSignal } : {}),
					})
				: await deps.testRunService.executePreparedDraftRun({
						agentId,
						projectId,
						user,
						message,
						sessionId,
						sessionMode: 'existing',
						previewChat: true,
						source: GOLD_CASE_REPLAY_SOURCE,
						...(abortSignal ? { abortSignal } : {}),
					});
			return toOutcome(result);
		} catch (error) {
			return { kind: 'error', message: getErrorMessage(error) };
		}
	};
}
