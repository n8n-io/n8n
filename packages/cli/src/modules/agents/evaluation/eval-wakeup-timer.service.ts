import { UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import type { AgentWakeupTimerMode } from '../entities/agent-wakeup-timer.entity';
import {
	MAX_PENDING_WAKEUPS_PER_AGENT,
	MAX_PENDING_WAKEUPS_PER_THREAD,
	validateMetadata,
	validateReason,
	validateWakeAt,
	type ScheduleWakeupParams,
} from '../scheduling/agent-wakeup-timer.service';
import type {
	WakeupTimerToolRecord,
	WakeupTimersToolService,
} from '../scheduling/wakeup-timer-tools';

interface StoredEvalWakeupTimer {
	id: string;
	agentId: string;
	threadId: string | null;
	wakeAt: Date;
	reason: string;
	mode: AgentWakeupTimerMode;
	metadata: Record<string, unknown> | null;
	status: 'pending' | 'cancelled';
}

export interface EvalWakeupTimerStore {
	service(now?: () => Date): WakeupTimersToolService;
}

/**
 * In-memory wakeup timer store scoped to one eval world. It applies the same
 * validation rules and per-thread/per-agent limits as the production service
 * without persisting rows or arming real scheduler timers.
 */
export function createEvalWakeupTimerStore(): EvalWakeupTimerStore {
	const timers = new Map<string, StoredEvalWakeupTimer>();

	const countPendingByThread = (threadId: string): number => {
		let count = 0;
		for (const timer of timers.values()) {
			if (timer.status === 'pending' && timer.threadId === threadId) count += 1;
		}
		return count;
	};

	const countPendingByAgent = (agentId: string): number => {
		let count = 0;
		for (const timer of timers.values()) {
			if (timer.status === 'pending' && timer.agentId === agentId) count += 1;
		}
		return count;
	};

	const toRecord = (timer: StoredEvalWakeupTimer): WakeupTimerToolRecord => ({
		id: timer.id,
		wakeAt: timer.wakeAt,
		reason: timer.reason,
		mode: timer.mode,
		metadata: timer.metadata,
	});

	return {
		service(now: () => Date = () => new Date()): WakeupTimersToolService {
			return {
				// eslint-disable-next-line @typescript-eslint/require-await -- implements async WakeupTimersToolService
				async listPendingForThread(threadId: string): Promise<WakeupTimerToolRecord[]> {
					return [...timers.values()]
						.filter((timer) => timer.status === 'pending' && timer.threadId === threadId)
						.sort((a, b) => a.wakeAt.getTime() - b.wakeAt.getTime())
						.map(toRecord);
				},

				// eslint-disable-next-line @typescript-eslint/require-await -- implements async WakeupTimersToolService
				async scheduleWakeup(params: ScheduleWakeupParams): Promise<WakeupTimerToolRecord> {
					const mode: AgentWakeupTimerMode =
						params.mode ?? (params.threadId ? 'same_session' : 'new_session');

					if (mode === 'same_session' && !params.threadId) {
						throw new UserError('A threadId is required for same_session wakeups.');
					}

					validateWakeAt(params.wakeAt, now().getTime());
					const reason = validateReason(params.reason);
					const metadata = validateMetadata(params.metadata);

					if (
						params.threadId &&
						countPendingByThread(params.threadId) >= MAX_PENDING_WAKEUPS_PER_THREAD
					) {
						throw new UserError(
							`This session already has ${MAX_PENDING_WAKEUPS_PER_THREAD} pending wakeup timers. Cancel one before scheduling another.`,
						);
					}

					if (countPendingByAgent(params.agentId) >= MAX_PENDING_WAKEUPS_PER_AGENT) {
						throw new UserError(
							`This agent already has ${MAX_PENDING_WAKEUPS_PER_AGENT} pending wakeup timers. Cancel one before scheduling another.`,
						);
					}

					const stored: StoredEvalWakeupTimer = {
						id: randomUUID(),
						agentId: params.agentId,
						threadId: params.threadId,
						wakeAt: params.wakeAt,
						reason,
						mode,
						metadata,
						status: 'pending',
					};

					timers.set(stored.id, stored);
					return toRecord(stored);
				},

				// eslint-disable-next-line @typescript-eslint/require-await -- implements async WakeupTimersToolService
				async cancelWakeup(timerId: string, threadId: string): Promise<boolean> {
					const timer = timers.get(timerId);
					if (!timer || timer.threadId !== threadId || timer.status !== 'pending') {
						return false;
					}

					timer.status = 'cancelled';
					return true;
				},

				// eslint-disable-next-line @typescript-eslint/require-await -- implements async WakeupTimersToolService
				async cancelAllForThread(threadId: string): Promise<number> {
					let cancelledCount = 0;
					for (const timer of timers.values()) {
						if (timer.status === 'pending' && timer.threadId === threadId) {
							timer.status = 'cancelled';
							cancelledCount += 1;
						}
					}
					return cancelledCount;
				},
			};
		},
	};
}
