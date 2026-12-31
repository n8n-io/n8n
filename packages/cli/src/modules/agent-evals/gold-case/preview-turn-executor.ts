import { OutputLimitReachedError } from '@n8n/agents';
import type { User } from '@n8n/db';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { ModelOverride } from '@/modules/agents/agent-context.contracts';
import type {
	AgentTestRunResult,
	AgentTestRunService,
} from '@/modules/agents/agent-test-run.service';
import { createAgentCredentialProvider } from '@/modules/agents/utils/agent-credential-provider';

import type { ExecuteTurn, TurnOutcome } from './conversation';

/**
 * The source that the executions of a replay record. The preview chat continues only threads whose
 * first source is one of its own (`PREVIEW_THREAD_SOURCES`), and the orchestrator checks that on every
 * turn. A replay is a preview chat, so it uses the source of the preview chat. A replay session
 * therefore shows in the preview chat list of its user.
 */
export const GOLD_CASE_REPLAY_SOURCE = 'chat';

function toOutcome(result: AgentTestRunResult): TurnOutcome {
	if (result.status === 'session_not_found') {
		return { kind: 'error', source: 'setup', message: 'The replay session was not found.' };
	}
	if (result.status === 'agent_misconfigured') {
		return {
			kind: 'error',
			source: 'setup',
			message: `The agent is not runnable. Missing: ${result.missing.join(', ')}`,
		};
	}
	if (result.status === 'suspended') return { kind: 'needs_approval' };
	if (result.maxIterations) {
		return {
			kind: 'error',
			source: 'agent',
			message: 'The agent stopped at its iteration limit.',
		};
	}
	return { kind: 'reply', response: result.response, executionId: result.executionId };
}

/**
 * Runs the turns of a replay on the preview path of the agent, as the preview chat does. Reads then
 * go through the guard and writes go to the gym. All turns share one session, so the agent sees the
 * whole conversation. The first turn makes the session with the id that the caller chose. Later turns
 * continue it.
 */
export function createPreviewTurnExecutor(
	deps: { testRunService: AgentTestRunService; credentialsService: CredentialsService },
	input: {
		agentId: string;
		projectId: string;
		user: User;
		sessionId: string;
		abortSignal?: AbortSignal;
		/** Runs every turn on this model. The saved agent stays unchanged. */
		modelOverride?: ModelOverride;
		/** Runs every turn with this value of the safe testing flag. No turn reads the flag again. */
		safeTestingEnabled?: boolean;
	},
): ExecuteTurn {
	const { agentId, projectId, user, sessionId, abortSignal, modelOverride, safeTestingEnabled } =
		input;
	let firstTurn = true;
	return async (message) => {
		const newSession = firstTurn;
		firstTurn = false;
		try {
			const result = await deps.testRunService.executeDraftRun({
				agentId,
				projectId,
				user,
				message,
				sessionId,
				newSession,
				previewChat: true,
				source: GOLD_CASE_REPLAY_SOURCE,
				credentialProvider: createAgentCredentialProvider(deps.credentialsService, projectId, user),
				...(abortSignal ? { abortSignal } : {}),
				...(modelOverride ? { modelOverride } : {}),
				...(safeTestingEnabled !== undefined ? { safeTestingEnabled } : {}),
			});
			return toOutcome(result);
		} catch (error) {
			// Only a known failure of the model counts against it. Most errors here come from the provider.
			const source = error instanceof OutputLimitReachedError ? 'agent' : 'setup';
			return { kind: 'error', source, message: getErrorMessage(error) };
		}
	};
}
