/**
 * Task type that routes durable-scheduler occurrences to the agent-task handler.
 * The agent (`ownerId`) owns a job of this type through one of its scheduled
 * tasks (`ownerMemberId`).
 */
export const AGENT_TASK_TASK_TYPE = 'agent:scheduled-task';

/**
 * Stamped on every agent-task job and copied onto each occurrence. It carries
 * no version id. The handler reads the `activeVersionId` of the agent again at
 * fire time. For a one-time job, runAt must still match the published schedule.
 */
export interface AgentTaskJobPayload {
	agentId: string;
	taskId: string;
	runAt?: string;
}

const isNonEmptyString = (value: unknown): value is string =>
	typeof value === 'string' && value !== '';

export const isAgentTaskJobPayload = (
	payload: Record<string, unknown>,
): payload is Record<string, unknown> & AgentTaskJobPayload =>
	isNonEmptyString(payload.agentId) &&
	isNonEmptyString(payload.taskId) &&
	(payload.runAt === undefined ||
		(isNonEmptyString(payload.runAt) && Number.isFinite(Date.parse(payload.runAt))));

/** Unique job name for one agent task. Task ids are unique within an agent. */
export function agentTaskJobName(agentId: string, taskId: string): string {
	return `agent-task:${agentId}:${taskId}`;
}
