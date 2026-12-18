import type { TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import type {
	SystemAgentCloudBrowserSessionEvent,
	SystemAgentEndedBackgroundJob,
} from '@/modules/agents/system-agents/system-agent.types';

import { cloudBrowserJobOutcome } from './assistant-background-job-results';

/** The user and the thread of the turn that started a cloud browser task. */
interface TaskScope {
	userId: string;
	threadId: string;
}

const SESSION_END_REASONS = {
	replaced: 'replaced',
	runEnded: 'task_ended',
	shutdown: 'shutdown',
	idleTimeout: 'idle_timeout',
	userControlTimeout: 'user_control_timeout',
	connectionLost: 'connection_lost',
} as const satisfies Record<
	Extract<SystemAgentCloudBrowserSessionEvent, { type: 'sessionEnded' }>['reason'],
	string
>;

export function trackBrowserTaskStarted(
	telemetry: TelemetryProxy,
	{ userId, threadId }: TaskScope,
	jobId: string,
) {
	telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_STARTED, {
		user_id: userId,
		thread_id: threadId,
		task_id: jobId,
	});
}

export function trackBrowserTaskEnded(
	telemetry: TelemetryProxy,
	{ userId, threadId }: TaskScope,
	job: SystemAgentEndedBackgroundJob,
) {
	telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_ENDED, {
		user_id: userId,
		thread_id: threadId,
		task_id: job.id,
		outcome: cloudBrowserJobOutcome(job),
		duration_ms: job.settledAt ? job.settledAt.getTime() - job.createdAt.getTime() : null,
	});
}

export function trackBrowserSessionEvent(
	telemetry: TelemetryProxy,
	{ userId, threadId, jobId }: TaskScope & { jobId: string },
	event: SystemAgentCloudBrowserSessionEvent,
) {
	const properties = {
		user_id: userId,
		thread_id: threadId,
		task_id: jobId,
		session_id: event.sessionId,
		opened_with_saved_login: event.openedWithSavedLogin,
	};
	if (event.type === 'sessionStarted') {
		telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SESSION_STARTED, properties);
		return;
	}
	telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SESSION_ENDED, {
		...properties,
		duration_ms: event.durationMs,
		end_reason: SESSION_END_REASONS[event.reason],
	});
}
