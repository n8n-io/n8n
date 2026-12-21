/**
 * Task type that routes durable-scheduler occurrences to the agent wakeup timer
 * handler. The session thread (`ownerId`) owns a job of this type through one
 * of its wakeup timers (`ownerMemberId`).
 */
export const AGENT_WAKEUP_TIMER_TASK_TYPE = 'agent:wakeup-timer';

export interface AgentWakeupTimerJobPayload {
	timerId: string;
	threadId: string | null;
	agentId: string;
}

const isNonEmptyString = (value: unknown): value is string =>
	typeof value === 'string' && value !== '';

export const isAgentWakeupTimerJobPayload = (
	payload: Record<string, unknown>,
): payload is Record<string, unknown> & AgentWakeupTimerJobPayload =>
	isNonEmptyString(payload.timerId) &&
	(payload.threadId === null || isNonEmptyString(payload.threadId)) &&
	isNonEmptyString(payload.agentId);

/** Unique job name for one wakeup timer. Timer ids are UUIDs. */
export function agentWakeupTimerJobName(timerId: string): string {
	return `agent-wakeup:${timerId}`;
}

/** Target thread ID a wakeup timer dispatches into when it fires. */
export function wakeupTargetThreadId(timer: {
	id: string;
	threadId: string | null;
	mode: 'same_session' | 'new_session';
}): string {
	return timer.mode === 'new_session' || timer.threadId === null
		? `wakeup-${timer.id}`
		: timer.threadId;
}
