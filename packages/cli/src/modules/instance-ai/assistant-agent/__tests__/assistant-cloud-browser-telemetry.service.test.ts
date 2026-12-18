import type { Logger } from '@n8n/backend-common';
import { EventService, type PostHogClient, type TelemetryProxy } from '@n8n/backend-services';
import type { Settings, SettingsRepository } from '@n8n/db';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import type { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import type { SystemAgentEndedBackgroundJob } from '@/modules/agents/system-agents/system-agent.types';

import type { RelayEventMap } from '@/events/maps/relay.event-map';

import type { InstanceAiSettingsService } from '../../instance-ai-settings.service';
import { AssistantCloudBrowserTelemetryService } from '../assistant-cloud-browser-telemetry.service';

interface Configuration {
	agentEnabled: boolean;
	supported: boolean;
	rolledOut: boolean;
	enabledByAdmin: boolean;
	/** The configuration that a report stored before. */
	stored: string | null;
}

function setup(overrides: Partial<Configuration> = {}) {
	const configuration: Configuration = {
		agentEnabled: true,
		supported: true,
		rolledOut: true,
		enabledByAdmin: true,
		stored: null,
		...overrides,
	};
	const eventService = new EventService();
	const telemetry = mock<TelemetryProxy>();
	const settingsService = mock<InstanceAiSettingsService>({
		isAgentEnabled: () => configuration.agentEnabled,
		isCloudBrowserEnabled: () => configuration.enabledByAdmin,
		getCloudBrowserSavedLoginPolicy: () => ({ mode: 'only', sites: ['github.com', 'gitlab.com'] }),
	});
	const settingsRepository = mock<SettingsRepository>();
	settingsRepository.findByKey.mockImplementation(async () =>
		configuration.stored === null ? null : mock<Settings>({ value: configuration.stored }),
	);
	settingsRepository.upsertByKey.mockImplementation(async (_key, value) => {
		configuration.stored = value;
	});
	const postHogClient = mock<PostHogClient>();
	postHogClient.getFeatureFlagForInstance.mockImplementation(async () => configuration.rolledOut);

	const service = new AssistantCloudBrowserTelemetryService(
		mock<Logger>({ scoped: () => mock<Logger>() }),
		eventService,
		telemetry,
		settingsService,
		settingsRepository,
		postHogClient,
		mock<SystemAgentRegistrationService>({
			isCloudBrowserSupported: () => configuration.supported,
		}),
	);
	return { service, telemetry, eventService, configuration };
}

/** Waits for the queued configuration reports. */
async function reportsDone() {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

function configurationEvents(telemetry: TelemetryProxy) {
	const calls: unknown[][] = vi.mocked(telemetry.track).mock.calls;
	return calls
		.filter(([event]) => event === TELEMETRY_EVENT.INSTANCE_AI.CLOUD_BROWSER_CONFIGURATION_CHANGED)
		.map(([, properties]) => properties);
}

const adminSave = {
	mcpSettingsChanged: false,
	credentialSelections:
		mock<NonNullable<RelayEventMap['assistant-settings-updated']['credentialSelections']>>(),
};

const scope = { userId: 'user-1', threadId: 'thread-1' };

describe('tasks', () => {
	it('reports that a task started', () => {
		const { service, telemetry } = setup();

		service.trackTaskStarted(scope, 'job-1');

		expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_STARTED, {
			user_id: 'user-1',
			thread_id: 'thread-1',
			task_id: 'job-1',
		});
	});

	it('reports that a task ended, with its outcome and duration', () => {
		const { service, telemetry } = setup();

		service.trackTaskEnded(scope, {
			id: 'job-1',
			status: 'completed',
			result: 'succeeded: the price is 10 EUR',
			createdAt: new Date('2026-12-09T10:00:00Z'),
			settledAt: new Date('2026-12-09T10:01:30Z'),
		} as SystemAgentEndedBackgroundJob);

		expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_ENDED, {
			user_id: 'user-1',
			thread_id: 'thread-1',
			task_id: 'job-1',
			outcome: 'succeeded',
			duration_ms: 90000,
		});
	});
});

describe('sessions', () => {
	const job = { ...scope, jobId: 'job-1' };
	const session = { sessionId: 'session-1', openedWithSavedLogin: true };
	const sessionProperties = {
		user_id: 'user-1',
		thread_id: 'thread-1',
		task_id: 'job-1',
		session_id: 'session-1',
	};

	it('reports that a session started', () => {
		const { service, telemetry } = setup();

		service.trackSessionEvent(job, { type: 'sessionStarted', ...session });

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SESSION_STARTED,
			{ ...sessionProperties, opened_with_saved_login: true },
		);
	});

	it('reports that a session ended, with its duration and reason', () => {
		const { service, telemetry } = setup();

		service.trackSessionEvent(job, {
			type: 'sessionEnded',
			...session,
			reason: 'runEnded',
			durationMs: 5000,
		});

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SESSION_ENDED,
			{
				...sessionProperties,
				opened_with_saved_login: true,
				duration_ms: 5000,
				end_reason: 'task_ended',
			},
		);
	});

	it.each([
		{
			details: { type: 'userTookControl' as const },
			telemetryEvent: TELEMETRY_EVENT.INSTANCE_AI.USER_INITIATED_BROWSER_TAKEOVER,
			properties: {},
		},
		{
			details: { type: 'agentAskedForControl' as const, isLoginRequest: true },
			telemetryEvent: TELEMETRY_EVENT.INSTANCE_AI.ASSISTANT_INITIATED_BROWSER_TAKEOVER,
			properties: { is_login_request: true },
		},
		{
			details: { type: 'userReturnedControl' as const, initiatedBy: 'agent' as const },
			telemetryEvent: TELEMETRY_EVENT.INSTANCE_AI.USER_RETURNED_BROWSER_CONTROL,
			properties: { initiated_by: 'assistant' },
		},
	])('reports the control event $details.type', ({ details, telemetryEvent, properties }) => {
		const { service, telemetry } = setup();

		service.trackSessionEvent(job, { ...details, ...session });

		expect(telemetry.track).toHaveBeenCalledWith(telemetryEvent, {
			...sessionProperties,
			...properties,
		});
	});
});

describe('saved logins', () => {
	const job = { ...scope, jobId: 'job-1' };
	const session = { sessionId: 'session-1', openedWithSavedLogin: false };
	const sessionProperties = {
		user_id: 'user-1',
		thread_id: 'thread-1',
		task_id: 'job-1',
		session_id: 'session-1',
	};

	it.each([
		{
			details: { type: 'loginSettled' as const, status: 'saved' as const },
			properties: { result: 'saved' },
		},
		{
			details: {
				type: 'loginSettled' as const,
				status: 'notSaved' as const,
				reason: 'notAllowedBySetting' as const,
			},
			properties: { result: 'save_failed', reason: 'not_allowed_by_setting' },
		},
		{
			details: {
				type: 'loginSettled' as const,
				status: 'removed' as const,
				reason: 'otherSitesNotCleared' as const,
			},
			properties: { result: 'removed', reason: 'other_sites_not_cleared' },
		},
		{
			details: { type: 'loginSaveDeclined' as const },
			properties: { result: 'save_declined' },
		},
	])('reports the result $properties.result', ({ details, properties }) => {
		const { service, telemetry } = setup();

		service.trackSessionEvent(job, { ...details, ...session });

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED,
			{ ...sessionProperties, ...properties },
		);
	});

	it('reports a saved login that the user deleted in their settings, without a task or session', () => {
		const { service, telemetry } = setup();

		service.trackSavedLoginDeleted('user-1');

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED,
			{ user_id: 'user-1', result: 'deleted' },
		);
	});
});

describe('configuration', () => {
	it('reports the first configuration as initial, at server start', async () => {
		const { telemetry, eventService } = setup();

		eventService.emit('server-started', {});
		await reportsDone();

		expect(configurationEvents(telemetry)).toEqual([
			{
				source: 'initial',
				cloud_browser_state: 'available',
				saved_logins_mode: 'only',
				saved_login_site_count: 2,
			},
		]);
	});

	it('does not report a configuration that another main process or an earlier start reported', async () => {
		const first = setup();
		first.eventService.emit('server-started', {});
		await reportsDone();

		const { telemetry, eventService } = setup({ stored: first.configuration.stored });
		eventService.emit('server-started', {});
		await reportsDone();

		expect(configurationEvents(telemetry)).toHaveLength(0);
	});

	it('reports a change back to the configuration that this main process reported last', async () => {
		const { telemetry, eventService, configuration } = setup();
		eventService.emit('server-started', {});
		await reportsDone();

		// Another main process reported a change.
		configuration.stored = 'another configuration';
		eventService.emit('assistant-settings-updated', adminSave);
		await reportsDone();

		expect(configurationEvents(telemetry)).toMatchObject([
			{ source: 'initial', cloud_browser_state: 'available' },
			{ source: 'admin', cloud_browser_state: 'available' },
		]);
	});

	it('sends one report when two reports run at the same time', async () => {
		const { telemetry, eventService } = setup();

		eventService.emit('server-started', {});
		eventService.emit('server-started', {});
		await reportsDone();

		expect(configurationEvents(telemetry)).toHaveLength(1);
	});

	it('reports a change that an admin saves', async () => {
		const { telemetry, eventService, configuration } = setup();
		eventService.emit('server-started', {});
		await reportsDone();

		configuration.enabledByAdmin = false;
		eventService.emit('assistant-settings-updated', adminSave);
		await reportsDone();

		expect(configurationEvents(telemetry)[1]).toMatchObject({
			source: 'admin',
			cloud_browser_state: 'disabled_by_admin',
		});
	});

	it('ignores a settings reload, because the main process where the admin saved reports it', async () => {
		const { telemetry, eventService, configuration } = setup();
		eventService.emit('server-started', {});
		await reportsDone();

		configuration.enabledByAdmin = false;
		eventService.emit('assistant-settings-updated', { mcpSettingsChanged: false });
		await reportsDone();

		expect(configurationEvents(telemetry)).toHaveLength(1);
	});

	it('reports a rollout that started while n8n runs, when a task starts', async () => {
		const { service, telemetry, eventService, configuration } = setup({ rolledOut: false });
		eventService.emit('server-started', {});
		await reportsDone();

		configuration.rolledOut = true;
		service.trackTaskStarted(scope, 'job-1');
		await reportsDone();

		expect(configurationEvents(telemetry)).toMatchObject([
			{ source: 'initial', cloud_browser_state: 'not_rolled_out' },
			{ source: 'system', cloud_browser_state: 'available' },
		]);
	});

	it('does not report while the Assistant is off', async () => {
		const { telemetry, eventService } = setup({ agentEnabled: false });

		eventService.emit('server-started', {});
		await reportsDone();

		expect(configurationEvents(telemetry)).toHaveLength(0);
	});

	it.each([
		{ state: 'unsupported', overrides: { supported: false, rolledOut: false } },
		{ state: 'not_rolled_out', overrides: { rolledOut: false } },
		{ state: 'disabled_by_admin', overrides: { enabledByAdmin: false } },
	])('reports the state $state', async ({ state, overrides }) => {
		const { telemetry, eventService } = setup(overrides);

		eventService.emit('server-started', {});
		await reportsDone();

		expect(configurationEvents(telemetry)).toMatchObject([{ cloud_browser_state: state }]);
	});
});
