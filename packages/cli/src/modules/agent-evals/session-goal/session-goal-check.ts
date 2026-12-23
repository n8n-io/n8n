import type { Logger } from '@n8n/backend-common';

import type { AgentSessionDetail } from '@/modules/agents/agent-context.contracts';
import { runAgentSideModelCalls } from '@/modules/agents/utils/agent-side-model-calls';

import type { CheckerContext, CheckerModelResolver } from './checker-model-resolver';
import {
	buildSessionGoalPrompt,
	parseSessionGoalReply,
	type SessionGoalReply,
	type SessionGoalVerdict,
} from './session-goal-prompt';
import { buildSessionTranscript } from './session-goal-transcript';

export interface SessionGoalUsage {
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
	/** Estimated cost in USD, or `null` when the model has no price. */
	cost: number | null;
}

export interface SessionGoalResult {
	/** `error` means the check did not run. Any verdict, also `inconclusive`, is `completed`. */
	status: 'completed' | 'error';
	goal: string | null;
	verdict: SessionGoalVerdict | null;
	reason: string | null;
	usage: SessionGoalUsage | null;
	/** Time of the model call, in milliseconds. */
	latencyMs: number;
}

export const NO_USER_INPUT_REASON =
	'The session has no user message, so there is no goal to check.';
export const UNREADABLE_REPLY_REASON =
	'The checker gave no readable answer, so this session was not graded. Run it again.';

type CheckDependencies = { resolver: CheckerModelResolver; logger: Logger };

interface Captured {
	reply: SessionGoalReply | null;
	usage: SessionGoalUsage | null;
	latencyMs: number;
}

/**
 * Reads a session, finds the goal of the user (or takes `goal`), and says whether the goal was
 * reached. Never throws:
 * a failure is returned as `status: 'error'`, because the check runs on top of a session that already
 * ended. A reply that cannot be read is `inconclusive`, never `not_achieved`.
 */
export async function checkSessionGoal(
	{ resolver, logger }: CheckDependencies,
	session: AgentSessionDetail,
	ctx: CheckerContext,
	goal?: string,
): Promise<SessionGoalResult> {
	const started = Date.now();
	try {
		// Inside the `try`: a session that cannot be read is an error result, not a throw.
		const transcript = buildSessionTranscript(session);
		if (transcript === null) {
			return {
				status: 'completed',
				goal: null,
				verdict: 'inconclusive',
				reason: NO_USER_INPUT_REASON,
				usage: null,
				latencyMs: 0,
			};
		}

		const model = await resolver.resolve(ctx);
		// Lazy-loaded: `@n8n/agents` is heavy, and the check runs only when a caller asks for it.
		const { Eval } = await import('@n8n/agents');
		const captured: Captured = { reply: null, usage: null, latencyMs: 0 };
		const judge = new Eval('session-goal').model(model).judge(async ({ llm }) => {
			const calledAt = Date.now();
			const result = await llm(buildSessionGoalPrompt(transcript, goal));
			captured.latencyMs = Date.now() - calledAt;
			captured.usage = result.usage
				? {
						promptTokens: result.usage.promptTokens,
						completionTokens: result.usage.completionTokens,
						totalTokens: result.usage.totalTokens,
						cost: result.usage.cost ?? null,
					}
				: null;
			captured.reply = parseSessionGoalReply(result.text, goal);
			// The handler must return a score. The check reads the verdict from the reply instead.
			return {
				pass: captured.reply?.verdict === 'achieved',
				reasoning: captured.reply?.reason ?? '',
			};
		});
		await runAgentSideModelCalls(ctx, async () => await judge.run({ input: '', output: '' }));

		const { reply, usage, latencyMs } = captured;
		if (!reply) {
			return {
				status: 'completed',
				goal: null,
				verdict: 'inconclusive',
				reason: UNREADABLE_REPLY_REASON,
				usage,
				latencyMs,
			};
		}
		return {
			status: 'completed',
			goal: reply.goal,
			verdict: reply.verdict,
			reason: reply.reason,
			usage,
			latencyMs,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// The transcript and the goal stay out of the log.
		logger.error('[SessionGoalCheck] The check failed', { agentId: ctx.agentId, error: message });
		return {
			status: 'error',
			goal: null,
			verdict: null,
			reason: message,
			usage: null,
			latencyMs: Date.now() - started,
		};
	}
}
