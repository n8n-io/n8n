import type { BuiltTool } from '@n8n/agents';
import { Tool } from '@n8n/agents/tool';
import { UserError } from '@n8n/errors';
import { z } from 'zod';

import { decodeAgentSandboxHostMetadata } from '../agent-sandbox-principal';
import { hostMetadataExecutionId } from '../types/agent-queued-message';
import {
	integrationTypeFromMemoryResourceId,
	isTaskRunMemoryResourceId,
	userIdFromDraftChatMemoryResourceId,
	userIdFromProductionChatMemoryResourceId,
	userIdFromSystemChatMemoryResourceId,
} from '../utils/agent-memory-scope';
import type { AgentWakeupTimerService } from './agent-wakeup-timer.service';

function isSupportedWakeupResourceId(resourceId: string): boolean {
	return Boolean(
		userIdFromDraftChatMemoryResourceId(resourceId) ??
			userIdFromProductionChatMemoryResourceId(resourceId) ??
			userIdFromSystemChatMemoryResourceId(resourceId) ??
			integrationTypeFromMemoryResourceId(resourceId),
	);
}

export const WAKEUP_TIMERS_TOOL_NAME = 'wakeup_timers';

export interface WakeupTimerToolsOptions {
	agentId: string;
	projectId: string;
	wakeupTimerService: AgentWakeupTimerService;
}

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
			'For action "schedule": whether to resume this conversation thread ("same_session", default) or start a fresh ephemeral session ("new_session", like a one-off scheduled run without requiring publishing).',
		),
	metadata: z
		.record(z.string(), z.unknown())
		.optional()
		.describe(
			'For action "schedule": optional JSON metadata object (e.g. { "source_app": "slack", "hidden": true }) for clients or calendar views.',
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
			'Use wakeup_timers when you need to check back on something later, poll an external process after a delay, or run a one-off follow-up at a future time. ' +
				'Use mode "same_session" (default) to wake up in this conversation with full context, or mode "new_session" to start a fresh ephemeral session at that time without modifying agent configuration. ' +
				'You can also use action "list" to inspect pending wakeups for this session, and action "cancel" (with timerId or all: true) to stop a previously scheduled wakeup if the user asks to cancel it or it is no longer needed. ' +
				'After scheduling or cancelling a wakeup, tell the user briefly in plain, natural language (for example, "I\'ll check back in 30 minutes" or "I\'ve cancelled the follow-up") and finish your current turn so the conversation stays responsive. ' +
				'Do not mention internal scheduling details — such as timer IDs, mode names ("same_session"/"new_session"), or raw ISO/UTC timestamps — unless the user explicitly asks for them.',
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

			if (!isSupportedWakeupResourceId(resourceId)) {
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
				if (input.all) {
					const cancelledCount = await options.wakeupTimerService.cancelAllForThread(threadId, {
						projectId: options.projectId,
						agentId: options.agentId,
					});
					return { status: 'ok', cancelledCount };
				}
				if (!input.timerId) {
					return {
						status: 'rejected',
						note: 'Provide either timerId or all: true when cancelling wakeup timers.',
					};
				}
				const cancelled = await options.wakeupTimerService.cancelWakeup(input.timerId, threadId);
				return cancelled
					? { status: 'ok', timerId: input.timerId, cancelled: true }
					: { status: 'not_found', timerId: input.timerId, cancelled: false };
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
				wakeAt = new Date(Date.now() + input.delaySeconds * 1000);
			} else if (input.wakeAt !== undefined) {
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
