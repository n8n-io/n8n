import { Logger } from '@n8n/backend-common';
import type { AgentUserProxy } from '@n8n/instance-ai/simulated-user';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { randomUUID } from 'node:crypto';

import { CredentialsService } from '@/credentials/credentials.service';
import type { AgentSessionDetail, ModelOverride } from '@/modules/agents/agent-context.contracts';
import { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import { toAgentSessionDetail } from '@/modules/agents/agent-session-read';
import { AgentTestRunService } from '@/modules/agents/agent-test-run.service';

import {
	assertGoldCaseSeed,
	runSimulatedConversation,
	type ConversationLimits,
	type ConversationTurn,
	type ExecuteTurn,
	type GoldCaseSeed,
	type StopReason,
} from './conversation';
import { createPreviewTurnExecutor } from './preview-turn-executor';
import { createGoldCaseUser } from './simulated-user';
import { AgentOwnModelResolver, type CheckerContext } from '../session-goal/checker-model-resolver';

export interface GoldCaseConversation {
	sessionId: string;
	turns: ConversationTurn[];
	stopReason: StopReason;
	/** The reason of a stop that is an error. */
	error?: string;
	/** The session as the goal check reads it. `null` when no turn ran or the thread cannot be read. */
	session: AgentSessionDetail | null;
}

export interface GoldCaseConversationOptions {
	limits?: Partial<ConversationLimits>;
	/**
	 * Runs after the session id is made and before the first call of the agent. The replay of recorded
	 * reads must start here: the tenant of the guard is made on the first call, and its run id is
	 * `${agentId}-${sessionId}`. An error of the hook propagates: nothing ran.
	 */
	beforeFirstTurn?: (sessionId: string) => Promise<void>;
	/** Runs once the first turn has ended. The thread of the session exists from then on. */
	afterFirstTurn?: (sessionId: string) => Promise<void>;
	abortSignal?: AbortSignal;
	/** Runs every turn of the agent on this model and credential. The simulated user keeps the saved model. */
	modelOverride?: ModelOverride;
	/**
	 * The safe testing flag of the user, when the caller already read it. Every turn runs with this
	 * value. When it is absent, each turn reads the flag.
	 */
	safeTestingEnabled?: boolean;
}

/**
 * Replays a gold case on the preview path of an agent with a simulated user, and returns the stop
 * reason, the turns and the session for the goal check. A failure of the agent or of the simulated
 * user is a stop reason and is never thrown.
 */
@Service()
export class GoldCaseConversationRunner {
	constructor(
		private readonly logger: Logger,
		private readonly testRunService: AgentTestRunService,
		private readonly executionService: AgentExecutionService,
		private readonly credentialsService: CredentialsService,
		private readonly resolver: AgentOwnModelResolver,
	) {}

	async run(
		goldCase: GoldCaseSeed,
		ctx: CheckerContext,
		options: GoldCaseConversationOptions = {},
	): Promise<GoldCaseConversation> {
		// A gold case that cannot be replayed must not start a replay session that nothing uses.
		assertGoldCaseSeed(goldCase);
		const sessionId = randomUUID();

		// Built before the hook: a replay must not start for a session that never runs.
		let user: AgentUserProxy;
		try {
			user = await createGoldCaseUser({ resolver: this.resolver, logger: this.logger }, ctx);
		} catch (error) {
			const message = getErrorMessage(error);
			this.logger.error('[GoldCaseConversation] The simulated user could not be built', {
				agentId: ctx.agentId,
				error: message,
			});
			return { sessionId, turns: [], stopReason: 'user_error', error: message, session: null };
		}

		await options.beforeFirstTurn?.(sessionId);
		const executePreviewTurn = createPreviewTurnExecutor(
			{ testRunService: this.testRunService, credentialsService: this.credentialsService },
			{
				agentId: ctx.agentId,
				projectId: ctx.projectId,
				user: ctx.user,
				sessionId,
				abortSignal: options.abortSignal,
				modelOverride: options.modelOverride,
				safeTestingEnabled: options.safeTestingEnabled,
			},
		);
		let firstTurnEnded = false;
		const executeTurn: ExecuteTurn = async (message) => {
			const outcome = await executePreviewTurn(message);
			if (!firstTurnEnded) {
				firstTurnEnded = true;
				await options.afterFirstTurn?.(sessionId);
			}
			return outcome;
		};
		const result = await runSimulatedConversation({
			user,
			executeTurn,
			goldCase,
			limits: options.limits,
		});
		return { sessionId, ...result, session: await this.readSession(sessionId, ctx) };
	}

	private async readSession(
		sessionId: string,
		ctx: CheckerContext,
	): Promise<AgentSessionDetail | null> {
		try {
			const thread = await this.executionService.getThreadDetail(
				sessionId,
				ctx.projectId,
				ctx.agentId,
				ctx.user.id,
			);
			return thread ? toAgentSessionDetail(thread) : null;
		} catch (error) {
			this.logger.warn('[GoldCaseConversation] The session could not be read', {
				agentId: ctx.agentId,
				error: getErrorMessage(error),
			});
			return null;
		}
	}
}
