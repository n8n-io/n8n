import { Logger } from '@n8n/backend-common';
import { EventService, PostHogClient, TelemetryProxy } from '@n8n/backend-services';
import { SettingsRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { INSTANCE_AI_CLOUD_BROWSER_FLAG } from '@n8n/api-types';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import type {
	SystemAgentBackgroundJobScope,
	SystemAgentCloudBrowserSessionEvent,
	SystemAgentEndedBackgroundJob,
} from '@/modules/agents/system-agents/system-agent.types';

import { cloudBrowserJobOutcome } from './assistant-background-job-results';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';

type SessionEvent<TType extends SystemAgentCloudBrowserSessionEvent['type']> = Extract<
	SystemAgentCloudBrowserSessionEvent,
	{ type: TType }
>;

const SESSION_CLOSE_REASONS = {
	replaced: 'replaced',
	runEnded: 'task_ended',
	shutdown: 'shutdown',
	idleTimeout: 'idle_timeout',
	userControlTimeout: 'user_control_timeout',
	connectionLost: 'connection_lost',
} as const satisfies Record<SessionEvent<'sessionEnded'>['reason'], string>;

const SAVED_LOGIN_RESULTS = {
	saved: 'saved',
	notSaved: 'save_failed',
	removed: 'removed',
} as const satisfies Record<SessionEvent<'loginSettled'>['status'], string>;

const SAVED_LOGIN_REASONS = {
	notAllowedBySetting: 'not_allowed_by_setting',
	providerError: 'provider_error',
	sessionDisconnected: 'session_disconnected',
	otherSitesNotCleared: 'other_sites_not_cleared',
} as const satisfies Record<
	Extract<SessionEvent<'loginSettled'>, { reason: string }>['reason'],
	string
>;

type Configuration = Omit<
	InferTelemetryProps<typeof TELEMETRY_EVENT.INSTANCE_AI.CLOUD_BROWSER_CONFIGURATION_CHANGED>,
	'source'
>;

/** Never cleared. Holds the configuration that the instance reported last. */
const REPORTED_CONFIGURATION_KEY = 'instanceAi.cloudBrowserConfigurationReported';

/**
 * The telemetry of the Assistant's cloud browser: its tasks, its browser sessions, its saved
 * logins, and whether the instance can use it.
 */
@Service()
export class AssistantCloudBrowserTelemetryService {
	/** The stored last report. `undefined` until it is read, `null` when there is none. */
	private lastReported?: string | null;

	constructor(
		private readonly logger: Logger,
		eventService: EventService,
		private readonly telemetry: TelemetryProxy,
		private readonly settingsService: InstanceAiSettingsService,
		private readonly systemAgents: SystemAgentRegistrationService,
		private readonly postHogClient: PostHogClient,
		private readonly settingsRepository: SettingsRepository,
	) {
		this.logger = this.logger.scoped('instance-ai');
		// Telemetry is ready only when the server started. The configuration can differ from the
		// last report, for example after a change of an environment variable.
		eventService.on('server-started', async () => await this.reportConfiguration('system'));
		eventService.on(
			'assistant-settings-updated',
			async () => await this.reportConfiguration('admin'),
		);
	}

	/** The Assistant started a cloud browser task. `jobId` is the background job of the task. */
	trackTaskStarted({ userId, threadId }: SystemAgentBackgroundJobScope, jobId: string) {
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_STARTED, {
			user_id: userId,
			thread_id: threadId,
			task_id: jobId,
		});
	}

	/** The background job of a cloud browser task ended. */
	trackTaskEnded(
		{ userId, threadId }: SystemAgentBackgroundJobScope,
		job: SystemAgentEndedBackgroundJob,
	) {
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_ENDED, {
			user_id: userId,
			thread_id: threadId,
			task_id: job.id,
			outcome: cloudBrowserJobOutcome(job),
			duration_ms: job.settledAt ? job.settledAt.getTime() - job.createdAt.getTime() : null,
		});
	}

	/** Something happened in a browser session of a cloud browser task. */
	trackSessionEvent(event: SystemAgentCloudBrowserSessionEvent) {
		const session = {
			user_id: event.userId,
			thread_id: event.parentThreadId,
			task_id: event.jobId,
			session_id: event.sessionId,
		};
		switch (event.type) {
			case 'sessionStarted':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SESSION_STARTED, {
					...session,
					opened_with_saved_login: event.openedWithSavedLogin,
				});
				return;
			case 'sessionEnded':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SESSION_ENDED, {
					...session,
					duration_ms: event.durationMs,
					close_reason: SESSION_CLOSE_REASONS[event.reason],
					opened_with_saved_login: event.openedWithSavedLogin,
				});
				return;
			case 'userTookControl':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_INITIATED_BROWSER_TAKEOVER, session);
				return;
			case 'agentAskedForControl':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.ASSISTANT_INITIATED_BROWSER_TAKEOVER, {
					...session,
					is_login_request: event.isLoginRequest,
				});
				return;
			case 'userReturnedControl':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_RETURNED_BROWSER_CONTROL, {
					...session,
					initiated_by: event.initiatedBy === 'agent' ? 'assistant' : 'user',
				});
				return;
			case 'loginSaveDeclined':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED, {
					...session,
					result: 'save_declined',
				});
				return;
			case 'loginSettled':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED, {
					...session,
					result: SAVED_LOGIN_RESULTS[event.status],
					...(event.status !== 'saved' && { reason: SAVED_LOGIN_REASONS[event.reason] }),
				});
				return;
		}
	}

	/** The user deleted one of their saved logins in their settings. No task or session has a part in it. */
	trackSavedLoginDeleted(userId: string) {
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED, {
			user_id: userId,
			result: 'deleted',
		});
	}

	/**
	 * Reports whether the Assistant can use the cloud browser on this instance, and the rules for
	 * saved logins. The instance reports them one time, with the source `initial`, and after that
	 * only when they change. The last report is stored, so a restart does not report again.
	 * Reports nothing while the Assistant is off. Never throws into its callers.
	 */
	async reportConfiguration(source: 'admin' | 'system'): Promise<void> {
		try {
			if (!this.settingsService.isAgentEnabled()) return;
			const configuration = await this.readConfiguration();
			const fingerprint = JSON.stringify(configuration);
			const lastReported = await this.readLastReported();
			if (fingerprint === lastReported) return;

			// Stored before the event is sent, so that a failed write cannot cause a report at each start.
			await this.settingsRepository.upsertByKey(REPORTED_CONFIGURATION_KEY, fingerprint, false, {});
			this.lastReported = fingerprint;
			this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.CLOUD_BROWSER_CONFIGURATION_CHANGED, {
				source: lastReported === null ? 'initial' : source,
				...configuration,
			});
		} catch (error) {
			this.logger.warn('Failed to report the cloud browser configuration', {
				error: ensureError(error).message,
			});
		}
	}

	/** The configuration that the instance reported last. `null` when it never reported one. */
	private async readLastReported(): Promise<string | null> {
		if (this.lastReported === undefined) {
			const stored = await this.settingsRepository.findByKey(REPORTED_CONFIGURATION_KEY);
			this.lastReported = stored?.value ?? null;
		}
		return this.lastReported;
	}

	private async readConfiguration(): Promise<Configuration> {
		const { mode, sites } = this.settingsService.getCloudBrowserSavedLoginPolicy();
		return {
			cloud_browser_state: await this.readState(),
			saved_logins_mode: mode,
			saved_login_site_count: sites.length,
		};
	}

	/** The same checks, in the same sequence, as a turn of the Assistant makes. */
	private async readState(): Promise<Configuration['cloud_browser_state']> {
		if (!this.systemAgents.isCloudBrowserSupported()) return 'unsupported';

		const rolloutFlag = await this.postHogClient.getFeatureFlagForInstance(
			INSTANCE_AI_CLOUD_BROWSER_FLAG,
		);
		if (rolloutFlag !== true) return 'not_rolled_out';

		return this.settingsService.isCloudBrowserEnabled() ? 'available' : 'disabled_by_admin';
	}
}
