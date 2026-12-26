import { isZodSchema } from '@n8n/agents';
import type {
	BuiltTool,
	InterruptibleToolContext,
	ToolContext,
	ToolSuspendOptions,
} from '@n8n/agents';
import { instanceAiApprovalAskReasonSchema } from '@n8n/api-types';
import type { InstanceAiApprovalAskReason, InstanceAiAutoApprovalDecider } from '@n8n/api-types';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import { z as z3 } from 'zod/v3';
import { z } from 'zod';

import { ApprovalJudgeError } from '../errors/approval-judge.error';
import { createToolRegistry } from '../tool-registry';
import type { InstanceAiContext, InstanceAiToolRegistry } from '../types';
import { renderApprovalJudgeAction } from './approval-judge';
import type { ApprovalJudgeFailure } from './approval-judge';
import { readPendingApproval, routeApproval } from './pending-approval';
import type { ApprovalRoute, PendingApproval } from './pending-approval';
import { runProbe } from './probe-telemetry';

export interface ApprovalJudgeDecision {
	decision: 'approve' | 'ask';
	reason: string;
}

export interface ApprovalReviewOutcome {
	decision: 'approve' | 'ask';
	decidedBy: InstanceAiAutoApprovalDecider;
	reason: string;
	route: ApprovalRoute;
	judgeFailed?: boolean;
	/** The cause, when the judge failed. */
	judgeFailure?: ApprovalJudgeFailure;
}

/**
 * What the host supplies for Auto mode. When it is absent, every approval
 * shows its card (Manual mode).
 */
export interface InstanceAiApprovalReviewer {
	/**
	 * The judge's decision for one pending approval. Throws when the judge fails; the card
	 * then shows. An `ApprovalJudgeError` gives the cause to the review.
	 */
	judge(approval: PendingApproval): Promise<ApprovalJudgeDecision>;
	/** Receives each reviewed approval before the action runs or the card shows. */
	onReviewed(approval: PendingApproval, outcome: ApprovalReviewOutcome): void | Promise<void>;
}

export const ALWAYS_ASK_REASON = 'Auto mode always asks you to confirm this action.';
export const LOW_RISK_REASON = 'Low-risk action that is easy to undo.';
export const TOO_LONG_REASON = 'This call is too long to check automatically, so you confirm it.';
const JUDGE_FAILED_REASON = 'The automatic check did not answer, so you confirm it.';

/** Thrown by the probe `suspend()` so that the tool stops where it asks for approval. */
class SuspendRequested extends Error {}

function isInterruptible(
	ctx: ToolContext | InterruptibleToolContext,
): ctx is InterruptibleToolContext {
	return 'suspend' in ctx && typeof ctx.suspend === 'function';
}

function isFirstCall(ctx: InterruptibleToolContext): boolean {
	return (
		ctx.resumeData === undefined &&
		ctx.cancellation === undefined &&
		ctx.suspendPayload === undefined
	);
}

/**
 * The decision of the fixed rules, or `undefined` when the judge decides.
 * The arguments of an MCP call mean what the server makes of them, so the
 * judge must see all of them: a cut call shows its card.
 */
export function decideByRule(approval: PendingApproval): ApprovalReviewOutcome | undefined {
	const route = routeApproval(approval);
	if (route === 'always-ask') {
		return { decision: 'ask', decidedBy: 'rule', reason: ALWAYS_ASK_REASON, route };
	}
	if (route === 'low-risk') {
		return { decision: 'approve', decidedBy: 'rule', reason: LOW_RISK_REASON, route };
	}
	if (approval.mcp && renderApprovalJudgeAction(approval).cut) {
		return { decision: 'ask', decidedBy: 'rule', reason: TOO_LONG_REASON, route };
	}
	return undefined;
}

async function review(
	approval: PendingApproval,
	reviewer: InstanceAiApprovalReviewer,
): Promise<ApprovalReviewOutcome> {
	const ruled = decideByRule(approval);
	if (ruled) return ruled;
	try {
		const judged = await reviewer.judge(approval);
		return { decision: judged.decision, decidedBy: 'judge', reason: judged.reason, route: 'judge' };
	} catch (error) {
		return {
			decision: 'ask',
			decidedBy: 'judge',
			reason: JUDGE_FAILED_REASON,
			route: 'judge',
			judgeFailed: true,
			judgeFailure: error instanceof ApprovalJudgeError ? error.failure : { reason: 'unknown' },
		};
	}
}

/** The field that carries the reason of a review on the payload of its card. */
const askReasonFieldSchema = z.object({ askReason: instanceAiApprovalAskReasonSchema.optional() });
// For tools whose suspend schema is still on zod 3, which cannot compose with zod 4.
const zod3AskReasonFieldSchema = z3.object({
	askReason: z3
		.custom<InstanceAiApprovalAskReason>(
			(value) => instanceAiApprovalAskReasonSchema.safeParse(value).success,
		)
		.optional(),
});

/** What the card says about a review that asked. */
function askReasonOf(outcome: ApprovalReviewOutcome): InstanceAiApprovalAskReason {
	if (outcome.judgeFailed) return { kind: 'judge-failed' };
	if (outcome.decidedBy === 'judge') return { kind: 'judge', text: outcome.reason };
	// The rules ask for two causes: the route of the action, or the length of an MCP call.
	return { kind: outcome.route === 'always-ask' ? 'always-ask' : 'too-long' };
}

type ApprovalReviewContext = Pick<InstanceAiContext, 'logger' | 'trackTelemetry'> & {
	approvalReviewer: InstanceAiApprovalReviewer;
};

/**
 * Auto mode for one tool. A tool asks for approval by calling `suspend()` and
 * runs the action when it is called again with `{ approved: true }`, so every
 * tool already supports being called twice. The first call runs with a probe
 * `suspend()` that records the request. A plain approval then goes to review.
 * When the review approves, the tool runs again at once with the approval, as
 * if the user had approved the card. In every other case the real `suspend()`
 * shows the card. When the review asks, the card carries the reason as
 * `askReason`. Telemetry that the probe tracks is sent only when the card
 * shows (see `holdProbeTelemetry`).
 */
function withApprovalReview(tool: BuiltTool, context: ApprovalReviewContext): BuiltTool {
	const { handler, suspendSchema } = tool;
	if (!handler || suspendSchema === undefined) return tool;
	const { approvalReviewer: reviewer, logger } = context;
	// The runtime stores only the fields that the suspend schema names, so the schema
	// must name `askReason`. A JSON Schema is not extended: its card shows no reason.
	const reviewedSuspendSchema = !isZodSchema(suspendSchema)
		? undefined
		: suspendSchema instanceof z.ZodType
			? z.intersection(suspendSchema, askReasonFieldSchema)
			: z3.intersection(suspendSchema, zod3AskReasonFieldSchema);

	return {
		...tool,
		...(reviewedSuspendSchema ? { suspendSchema: reviewedSuspendSchema } : {}),
		async handler(input, ctx) {
			// A resumed call carries a decision already.
			if (!isInterruptible(ctx) || !isFirstCall(ctx)) return await handler.call(tool, input, ctx);

			let requested: { payload: unknown; options?: ToolSuspendOptions } | undefined;
			const probe: InterruptibleToolContext = {
				...ctx,
				suspend: async (payload, options) => {
					requested = { payload, options };
					throw new SuspendRequested();
				},
			};
			const { held, outcome: probeOutcome } = await runProbe(
				async () => await handler.call(tool, input, probe),
			);
			const sendHeldTelemetry = () => {
				for (const [eventName, properties] of held) context.trackTelemetry?.(eventName, properties);
			};
			if (!requested) {
				// No approval was asked for: the probe was the real call.
				sendHeldTelemetry();
				if (!probeOutcome.ok) throw probeOutcome.error;
				return probeOutcome.value;
			}

			const approval = readPendingApproval(tool, input, requested.payload, ctx.toolCallId);
			if (!approval) {
				sendHeldTelemetry();
				return await ctx.suspend(requested.payload, requested.options);
			}

			const outcome = await review(approval, reviewer);
			// A stopped run must not report an approval for an action that does not run.
			if (outcome.decision === 'approve') ctx.abortSignal?.throwIfAborted();
			try {
				await reviewer.onReviewed(approval, outcome);
			} catch (error) {
				logger.warn('Failed to record an approval review', {
					toolName: tool.name,
					error: getErrorMessage(error),
				});
			}
			if (outcome.decision !== 'approve') {
				sendHeldTelemetry();
				const card =
					reviewedSuspendSchema && isRecord(requested.payload)
						? { ...requested.payload, askReason: askReasonOf(outcome) }
						: requested.payload;
				return await ctx.suspend(card, requested.options);
			}

			return await handler.call(tool, input, {
				...ctx,
				resumeData: { approved: true },
				suspendPayload: requested.payload,
				continuation: requested.options?.continuation,
				resumeSchema: requested.options?.resumeSchema,
				// Session grants of the SDK belong to decisions that a person makes. A tool can
				// still keep its own grant: an approved fetch allows its host for the rest of
				// the run, as "Allow once" does in Manual mode.
				approvalContext: undefined,
			});
		},
	};
}

/**
 * Applies Auto mode to the tools of one run. Without a reviewer in the context,
 * returns the tools unchanged (Manual mode).
 */
export function applyApprovalReview(
	tools: InstanceAiToolRegistry,
	context: Pick<InstanceAiContext, 'approvalReviewer' | 'logger' | 'trackTelemetry'>,
): InstanceAiToolRegistry {
	const { approvalReviewer } = context;
	if (!approvalReviewer) return tools;
	const reviewed = createToolRegistry();
	for (const [name, tool] of tools) {
		reviewed.set(name, withApprovalReview(tool, { ...context, approvalReviewer }));
	}
	return reviewed;
}
