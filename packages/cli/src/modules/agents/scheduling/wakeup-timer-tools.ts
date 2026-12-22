import type { BuiltTool } from '@n8n/agents';
import { Tool } from '@n8n/agents/tool';
import { isoDateTime } from '@n8n/api-types';
import { ConflictError, UserError } from '@n8n/errors';
import { z } from 'zod';

import { decodeAgentSandboxHostMetadata } from '../agent-sandbox-principal';
import { WAKEUP_TIMERS_TOOL_NAME } from '../tools/built-in-tool-names';
import { hostMetadataExecutionId } from '../types/agent-queued-message';
import {
	integrationTypeFromMemoryResourceId,
	isTaskRunMemoryResourceId,
	userIdFromDraftChatMemoryResourceId,
	userIdFromProductionChatMemoryResourceId,
	userIdFromSystemChatMemoryResourceId,
} from '../utils/agent-memory-scope';
import type { AgentWakeupTimer } from '../entities/agent-wakeup-timer.entity';
import type { ScheduleWakeupParams } from './agent-wakeup-timer.service';

export { WAKEUP_TIMERS_TOOL_NAME };

export type WakeupTimerToolRecord = Pick<
	AgentWakeupTimer,
	'id' | 'wakeAt' | 'reason' | 'mode' | 'metadata'
>;

export interface WakeupTimersToolService {
	listPendingForThread(threadId: string): Promise<WakeupTimerToolRecord[]>;
	scheduleWakeup(params: ScheduleWakeupParams): Promise<WakeupTimerToolRecord>;
	cancelWakeup(timerId: string, threadId: string): Promise<boolean>;
	cancelAllForThread(
		threadId: string,
		scope?: { projectId: string; agentId: string },
	): Promise<number>;
}

function isSupportedWakeupResourceId(resourceId: string, allowEvalResourceId = false): boolean {
	if (allowEvalResourceId && resourceId.startsWith('eval-')) return true;

	return Boolean(
		userIdFromDraftChatMemoryResourceId(resourceId) ??
			userIdFromProductionChatMemoryResourceId(resourceId) ??
			userIdFromSystemChatMemoryResourceId(resourceId) ??
			integrationTypeFromMemoryResourceId(resourceId),
	);
}

export interface WakeupTimerToolsOptions {
	agentId: string;
	projectId: string;
	wakeupTimerService: WakeupTimersToolService;
	/** Clock override for eval runs with a pinned date; defaults to real time. */
	now?: () => Date;
	/** Allows eval resource IDs during instrumented eval runs only. */
	allowEvalResourceId?: boolean;
}

const wakeupDatetimeSchema = isoDateTime({ offset: true }).refine(
	(value) => !Number.isNaN(Date.parse(value)),
	'Invalid ISO-8601 datetime',
);

const wakeupTimersInputSchema = z.object({
	action: z
		.enum(['schedule', 'list', 'cancel'])
		.describe('Operation to perform: "schedule", "list", or "cancel".'),
	delaySeconds: z
		.number()
		.positive()
		.optional()
		.describe(
			'For action "schedule": seconds from now until wakeup (e.g. 1800 for 30 minutes). Provide either delaySeconds or wakeAt.',
		),
	wakeAt: z
		.string()
		.optional()
		.describe(
			'For action "schedule": ISO-8601 timestamp when the agent should wake up (e.g. "2026-12-14T15:30:00Z"). Provide either delaySeconds or wakeAt.',
		),
	reason: z
		.string()
		.min(1)
		.optional()
		.describe(
			'For action "schedule" (required): what to check, follow up on, or report to the user when the wakeup fires.',
		),
	mode: z
		.enum(['same_session', 'new_session'])
		.optional()
		.describe(
			'For action "schedule": "same_session" (default) resumes this conversation; "new_session" starts an isolated one-off session.',
		),
	metadata: z
		.record(z.string(), z.unknown())
		.optional()
		.describe(
			'For action "schedule": optional opaque JSON metadata object (e.g. { "source_app": "slack", "title": "Check deploy" }).',
		),
	timerId: z
		.string()
		.min(1)
		.optional()
		.describe('For action "cancel": ID of a specific pending wakeup timer to cancel.'),
	all: z
		.boolean()
		.optional()
		.describe(
			'For action "cancel": set true to cancel all pending wakeup timers for this session.',
		),
});

export function createWakeupTimersTool(options: WakeupTimerToolsOptions): BuiltTool {
	return new Tool(WAKEUP_TIMERS_TOOL_NAME)
		.description(
			'Schedule, list, or cancel ephemeral future wakeups — either resuming the current session or starting a fresh one-off session later.',
		)
		.systemInstruction(
			'Use wakeup_timers to check back later, poll after a delay, or run a one-off follow-up. ' +
				'Use mode "same_session" (default) to reply in this conversation with full context, or "new_session" for an isolated one-off session that does not auto-reply in the current external chat thread. ' +
				'Use action "list" to inspect pending wakeups and "cancel" (with timerId or all: true) to stop them. ' +
				'After scheduling or cancelling, tell the user briefly in plain language (for example, "I\'ll check back in 30 minutes") and finish your turn. ' +
				'Do not mention timer IDs, mode names, or raw ISO/UTC timestamps unless asked.',
		)
		.input(wakeupTimersInputSchema)
		.handler(async (input, ctx) => {
			const threadId = ctx.persistence?.threadId;
			const resourceId = ctx.persistence?.resourceId;
			if (!threadId || !resourceId) {
				return {
					status: 'rejected',
					note: 'Wakeup timers require a persisted conversation session; none is active.',
				};
			}

			if (isTaskRunMemoryResourceId(resourceId)) {
				return {
					status: 'rejected',
					note: 'Wakeup timers are not available inside scheduled task sessions.',
				};
			}

			if (!isSupportedWakeupResourceId(resourceId, options.allowEvalResourceId)) {
				return {
					status: 'rejected',
					note: 'Wakeup timers are not available in this session type.',
				};
			}

			if (input.action === 'list') {
				const timers = await options.wakeupTimerService.listPendingForThread(threadId);
				return {
					status: 'ok',
					timers: timers.map((timer) => ({
						timerId: timer.id,
						wakeAt: timer.wakeAt.toISOString(),
						reason: timer.reason,
						mode: timer.mode,
						...(timer.metadata ? { metadata: timer.metadata } : {}),
					})),
				};
			}

			if (input.action === 'cancel') {
				if (!input.all && !input.timerId) {
					return {
						status: 'rejected',
						note: 'Provide either timerId or all: true when cancelling wakeup timers.',
					};
				}

				try {
					if (input.all) {
						const cancelledCount = await options.wakeupTimerService.cancelAllForThread(threadId, {
							projectId: options.projectId,
							agentId: options.agentId,
						});
						return { status: 'ok', cancelledCount };
					}

					const cancelled = await options.wakeupTimerService.cancelWakeup(input.timerId!, threadId);
					return cancelled
						? { status: 'ok', timerId: input.timerId, cancelled: true }
						: { status: 'not_found', timerId: input.timerId, cancelled: false };
				} catch (error) {
					return {
						status: 'rejected',
						note:
							error instanceof ConflictError || error instanceof UserError
								? error.message
								: 'Failed to cancel wakeup timer. Try again later.',
					};
				}
			}

			// action === 'schedule'
			const reason = input.reason?.trim();
			if (!reason) {
				return {
					status: 'rejected',
					note: 'Provide a non-empty reason describing what to check or follow up on when scheduling a wakeup timer.',
				};
			}

			if (input.delaySeconds !== undefined && input.wakeAt !== undefined) {
				return {
					status: 'rejected',
					note: 'Provide either delaySeconds or wakeAt, not both.',
				};
			}

			let wakeAt: Date;
			if (input.delaySeconds !== undefined) {
				const nowMs = options.now ? options.now().getTime() : Date.now();
				wakeAt = new Date(nowMs + input.delaySeconds * 1000);
			} else if (input.wakeAt !== undefined) {
				if (!wakeupDatetimeSchema.safeParse(input.wakeAt).success) {
					return {
						status: 'rejected',
						note: 'wakeAt must be a valid ISO-8601 timestamp with an explicit timezone offset (for example, "2026-12-14T15:30:00Z").',
					};
				}

				wakeAt = new Date(input.wakeAt);
			} else {
				return {
					status: 'rejected',
					note: 'Provide either delaySeconds or wakeAt to schedule a wakeup timer.',
				};
			}

			const sandboxScope = decodeAgentSandboxHostMetadata(ctx.persistence?.hostMetadata);
			const executionId = hostMetadataExecutionId(ctx.persistence?.hostMetadata) ?? null;

			if (ctx.abortSignal?.aborted) {
				return {
					status: 'rejected',
					note: 'Session was stopped.',
				};
			}

			try {
				const timer = await options.wakeupTimerService.scheduleWakeup({
					threadId,
					agentId: options.agentId,
					projectId: options.projectId,
					resourceId,
					principalHash: sandboxScope?.principalHash ?? null,
					executionId,
					wakeAt,
					reason,
					mode: input.mode ?? 'same_session',
					metadata: input.metadata ?? null,
				});
				return {
					status: 'scheduled',
					timerId: timer.id,
					wakeAt: timer.wakeAt.toISOString(),
					reason: timer.reason,
					mode: timer.mode,
					...(timer.metadata ? { metadata: timer.metadata } : {}),
				};
			} catch (error) {
				return {
					status: 'rejected',
					note:
						error instanceof UserError
							? error.message
							: 'Failed to schedule wakeup timer. Try again later.',
				};
			}
		})
		.build();
}
