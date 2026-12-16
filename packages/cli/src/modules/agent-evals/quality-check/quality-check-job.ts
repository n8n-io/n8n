import { isRecord } from '@n8n/utils/is-record';
import type { CronExpression } from 'n8n-workflow';

import { stableInt } from '@/scheduling/seeded-cron';

/** Routes durable-scheduler occurrences to the quality-check handler. */
export const QUALITY_CHECK_TASK_TYPE = 'agent-quality-check';

/**
 * Stamped on the check job of an agent. The handler reads the schedule again at fire time, so a save
 * after the occurrence was made still applies.
 */
export interface QualityCheckJobPayload {
	agentId: string;
}

export const isQualityCheckJobPayload = (payload: unknown): payload is QualityCheckJobPayload =>
	isRecord(payload) && typeof payload.agentId === 'string' && payload.agentId !== '';

/** An agent has one check job. */
export function qualityCheckJobName(agentId: string): string {
	return `agent-quality-check:${agentId}`;
}

/**
 * The cron of the checks of an agent. The time comes from the agent id, so the checks of many agents
 * do not start at the same moment, and the cron stays the same at each save.
 */
export function qualityCheckCron(cadence: 'weekly' | 'monthly', agentId: string): CronExpression {
	const second = stableInt(agentId, 'second', 0, 60);
	const minute = stableInt(agentId, 'minute', 0, 60);
	const hour = stableInt(agentId, 'hour', 0, 24);
	if (cadence === 'weekly') {
		return `${second} ${minute} ${hour} * * ${stableInt(agentId, 'weekday', 0, 7)}`;
	}
	// 28 is the last day that every month has.
	return `${second} ${minute} ${hour} ${stableInt(agentId, 'day', 1, 29)} * *`;
}
