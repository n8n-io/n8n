import type { Logger } from '@n8n/backend-common';
import type { EventService, PostHogClient, TelemetryProxy } from '@n8n/backend-services';
import type { SettingsRepository } from '@n8n/db';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import type {
	SystemAgentCloudBrowserJob,
	SystemAgentCloudBrowserSessionEvent,
	SystemAgentEndedBackgroundJob,
} from '@/modules/agents/system-agents/system-agent.types';

import type { InstanceAiSettingsService } from '../../instance-ai-settings.service';
import type { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import { AssistantCloudBrowserTelemetryService } from '../assistant-cloud-browser-telemetry.service';

const EVENTS = TELEMETRY_EVENT.INSTANCE_AI;

const scope = { userId: 'user-1', threadId: 'thread-1' };

/** The job and the session of each session event. */
const sessionJob: SystemAgentCloudBrowserJob & { sessionId: string } = {
	agentId: 'assistant-browser',
	userId: 'user-1',
	parentThreadId: 'thread-1',
	jobId: 'job-1',
	sessionId: 'session-1',
};

/** The properties that each session event must have. */
const sessionProperties = {
	user_id: 'user-1',
	thread_id: 'thread-1',
	task_id: 'job-1',
	session_id: 'session-1',
};

function endedJob(overrides: Partial<SystemAgentEndedBackgroundJob> = {}) {
	return {
		id: 'job-1',
		title: 'Check prices',
		status: 'completed',
		subAgentId: 'assistant-browser',
		childThreadId: 'job-thread-1',
		result: 'succeeded: the price is 10 EUR',
		error: null,
		files: null,
		skippedFiles: null,
		createdAt: new Date('2026-12-09T10:00:00Z'),
		settledAt: new Date('2026-12-09T10:01:30Z'),
		...overrides,
	} as SystemAgentEndedBackgroundJob;
}

function setup() {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const telemetry = mock<TelemetryProxy>();
	const cloudBrowserTelemetry = new AssistantCloudBrowserTelemetryService(
		logger,
		mock<EventService>(),
		telemetry,
		mock<InstanceAiSettingsService>(),
		mock<SystemAgentRegistrationService>(),
		mock<PostHogClient>(),
		mock<SettingsRepository>(),
	);
	return { telemetry, cloudBrowserTelemetry };
}

/** Tracks one session event and returns the calls that telemetry got. */
function trackedCalls(event: SystemAgentCloudBrowserSessionEvent) {
	const { telemetry, cloudBrowserTelemetry } = setup();
	cloudBrowserTelemetry.trackSessionEvent(event);
	return telemetry.track.mock.calls;
}

describe('trackTaskStarted', () => {
	it('tracks the start of a task with its user, thread and job', () => {
		const { telemetry, cloudBrowserTelemetry } = setup();

		cloudBrowserTelemetry.trackTaskStarted(scope, 'job-1');

		expect(telemetry.track.mock.calls).toEqual([
			[EVENTS.BROWSER_TASK_STARTED, { user_id: 'user-1', thread_id: 'thread-1', task_id: 'job-1' }],
		]);
	});
});

describe('trackTaskEnded', () => {
	it('tracks the outcome that the job reported and the time that the job took', () => {
		const { telemetry, cloudBrowserTelemetry } = setup();

		cloudBrowserTelemetry.trackTaskEnded(scope, endedJob());

		expect(telemetry.track.mock.calls).toEqual([
			[
				EVENTS.BROWSER_TASK_ENDED,
				{
					user_id: 'user-1',
					thread_id: 'thread-1',
					task_id: 'job-1',
					outcome: 'succeeded',
					duration_ms: 90000,
				},
			],
		]);
	});

	it('tracks no duration for a job that has no end time', () => {
		const { telemetry, cloudBrowserTelemetry } = setup();

		cloudBrowserTelemetry.trackTaskEnded(
			scope,
			endedJob({ id: 'job-2', status: 'cancelled', result: null, settledAt: null }),
		);

		expect(telemetry.track.mock.calls).toEqual([
			[
				EVENTS.BROWSER_TASK_ENDED,
				{
					user_id: 'user-1',
					thread_id: 'thread-1',
					task_id: 'job-2',
					outcome: 'cancelled',
					duration_ms: null,
				},
			],
		]);
	});
});

describe('trackSessionEvent', () => {
	it('tracks a session that started, with whether it uses a saved login', () => {
		expect(
			trackedCalls({ ...sessionJob, type: 'sessionStarted', openedWithSavedLogin: true }),
		).toEqual([
			[EVENTS.BROWSER_SESSION_STARTED, { ...sessionProperties, opened_with_saved_login: true }],
		]);
	});

	it('tracks a session that ended, with its duration, its close reason and whether it used a saved login', () => {
		expect(
			trackedCalls({
				...sessionJob,
				type: 'sessionEnded',
				reason: 'runEnded',
				durationMs: 4200,
				openedWithSavedLogin: true,
			}),
		).toEqual([
			[
				EVENTS.BROWSER_SESSION_ENDED,
				{
					...sessionProperties,
					duration_ms: 4200,
					close_reason: 'task_ended',
					opened_with_saved_login: true,
				},
			],
		]);
	});

	it('tracks that the user took control before the Assistant asked', () => {
		expect(trackedCalls({ ...sessionJob, type: 'userTookControl' })).toEqual([
			[EVENTS.USER_INITIATED_BROWSER_TAKEOVER, sessionProperties],
		]);
	});

	it('tracks that the Assistant asked for control, with whether it is for a sign-in', () => {
		expect(
			trackedCalls({ ...sessionJob, type: 'agentAskedForControl', isLoginRequest: true }),
		).toEqual([
			[
				EVENTS.ASSISTANT_INITIATED_BROWSER_TAKEOVER,
				{ ...sessionProperties, is_login_request: true },
			],
		]);
	});

	it.each([
		{ initiatedBy: 'agent', initiated_by: 'assistant' },
		{ initiatedBy: 'user', initiated_by: 'user' },
	] as const)(
		'tracks that the user returned control, first asked for by the $initiated_by',
		({ initiatedBy, initiated_by }) => {
			expect(trackedCalls({ ...sessionJob, type: 'userReturnedControl', initiatedBy })).toEqual([
				[EVENTS.USER_RETURNED_BROWSER_CONTROL, { ...sessionProperties, initiated_by }],
			]);
		},
	);

	it('tracks a saved login without a reason', () => {
		const calls = trackedCalls({ ...sessionJob, type: 'loginSettled', status: 'saved' });

		// `toStrictEqual` fails when a `reason` key is there, also with the value `undefined`.
		expect(calls).toStrictEqual([
			[EVENTS.BROWSER_SAVED_LOGIN_UPDATED, { ...sessionProperties, result: 'saved' }],
		]);
	});

	it.each([
		{ status: 'notSaved', result: 'save_failed' },
		{ status: 'removed', result: 'removed' },
	] as const)('tracks a login with status $status as $result', ({ status, result }) => {
		expect(
			trackedCalls({ ...sessionJob, type: 'loginSettled', status, reason: 'providerError' }),
		).toStrictEqual([
			[
				EVENTS.BROWSER_SAVED_LOGIN_UPDATED,
				{ ...sessionProperties, result, reason: 'provider_error' },
			],
		]);
	});

	it('tracks a login that the user chose not to save, without a reason', () => {
		expect(trackedCalls({ ...sessionJob, type: 'loginSaveDeclined' })).toStrictEqual([
			[EVENTS.BROWSER_SAVED_LOGIN_UPDATED, { ...sessionProperties, result: 'save_declined' }],
		]);
	});
});

describe('trackSavedLoginDeleted', () => {
	it('tracks a deleted login with the user only', () => {
		const { telemetry, cloudBrowserTelemetry } = setup();

		cloudBrowserTelemetry.trackSavedLoginDeleted('user-1');

		expect(telemetry.track.mock.calls).toStrictEqual([
			[EVENTS.BROWSER_SAVED_LOGIN_UPDATED, { user_id: 'user-1', result: 'deleted' }],
		]);
	});
});
