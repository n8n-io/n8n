import { INSTANCE_AI_CLOUD_BROWSER_FLAG } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, PostHogClient, TelemetryProxy } from '@n8n/backend-services';
import { SettingsRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { createEventQueue } from '@n8n/utils/create-event-queue';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import type {
	SystemAgentCloudBrowserSessionEvent,
	SystemAgentEndedBackgroundJob,
} from '@/modules/agents/system-agents/system-agent.types';

import { cloudBrowserJobOutcome } from './assistant-background-job-results';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';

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

const SAVED_LOGIN_REASONS = {
	notAllowedBySetting: 'not_allowed_by_setting',
	providerError: 'provider_error',
	sessionDisconnected: 'session_disconnected',
	otherSitesNotCleared: 'other_sites_not_cleared',
} as const satisfies Record<
	NonNullable<Extract<SystemAgentCloudBrowserSessionEvent, { type: 'loginSettled' }>['reason']>,
	string
>;

/** Never cleared. The configuration that the instance reported last. */
const REPORTED_CONFIGURATION_KEY = 'instanceAi.cloudBrowserConfigurationReported';

/** Who changed the configuration. The first report is sent as 'initial'. */
type ConfigurationChangeSource = 'admin' | 'system';

type Configuration = Omit<
	InferTelemetryProps<typeof TELEMETRY_EVENT.INSTANCE_AI.CLOUD_BROWSER_CONFIGURATION_CHANGED>,
	'source'
>;

/** The telemetry of the Assistant's cloud browser: its tasks, their sessions, and its configuration. */
@Service()
export class AssistantCloudBrowserTelemetryService {
	/** The last report that this process knows. `undefined` until it is read. */
	private lastReported?: string | null;

	/** One report at a time, so that two reports cannot send the same change. */
	private readonly configurationReports = createEventQueue<ConfigurationChangeSource>(
		async (source) => await this.reportConfiguration(source),
	);

	constructor(
		private readonly logger: Logger,
		eventService: EventService,
		private readonly telemetry: TelemetryProxy,
		private readonly settingsService: InstanceAiSettingsService,
		private readonly settingsRepository: SettingsRepository,
		private readonly postHogClient: PostHogClient,
		private readonly systemAgents: SystemAgentRegistrationService,
	) {
		this.logger = this.logger.scoped('instance-ai');
		// Telemetry is ready only when the server started.
		eventService.on('server-started', () => this.reportConfigurationChange('system'));
		// A reload in another main process has no credential selections, so only the main where
		// the admin saved reports the change.
		eventService.on('assistant-settings-updated', ({ credentialSelections }) => {
			if (credentialSelections) this.reportConfigurationChange('admin');
		});
	}

	trackTaskStarted({ userId, threadId }: TaskScope, jobId: string) {
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_STARTED, {
			user_id: userId,
			thread_id: threadId,
			task_id: jobId,
		});
		// The rollout flag can turn on while n8n runs, so a task start checks for a change.
		this.reportConfigurationChange('system');
	}

	trackTaskEnded({ userId, threadId }: TaskScope, job: SystemAgentEndedBackgroundJob) {
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_TASK_ENDED, {
			user_id: userId,
			thread_id: threadId,
			task_id: job.id,
			outcome: cloudBrowserJobOutcome(job),
			duration_ms: job.settledAt ? job.settledAt.getTime() - job.createdAt.getTime() : null,
		});
	}

	trackSessionEvent(
		{ userId, threadId, jobId }: TaskScope & { jobId: string },
		event: SystemAgentCloudBrowserSessionEvent,
	) {
		const session = {
			user_id: userId,
			thread_id: threadId,
			task_id: jobId,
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
					opened_with_saved_login: event.openedWithSavedLogin,
					duration_ms: event.durationMs,
					end_reason: SESSION_END_REASONS[event.reason],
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
			case 'loginSettled':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED, {
					...session,
					result: event.status === 'notSaved' ? 'save_failed' : event.status,
					...(event.reason && { reason: SAVED_LOGIN_REASONS[event.reason] }),
				});
				return;
			case 'loginSaveDeclined':
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED, {
					...session,
					result: 'save_declined',
				});
				return;
		}
	}

	trackSavedLoginDeleted(userId: string) {
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BROWSER_SAVED_LOGIN_UPDATED, {
			user_id: userId,
			result: 'deleted',
		});
	}

	/**
	 * Reports whether the Assistant can use the cloud browser on this instance, and the rules for
	 * saved logins: one time for each instance, and then only when they change. Never throws.
	 */
	private reportConfigurationChange(source: ConfigurationChangeSource) {
		this.configurationReports.enqueue(source);
	}

	private async reportConfiguration(source: ConfigurationChangeSource) {
		try {
			if (!this.settingsService.isAgentEnabled()) return;
			const configuration = await this.readConfiguration();
			const fingerprint = JSON.stringify(configuration);
			if (fingerprint === this.lastReported) return;

			// Another main process can have reported it already.
			const stored = await this.settingsRepository.findByKey(REPORTED_CONFIGURATION_KEY);
			const lastReported = stored?.value ?? null;
			this.lastReported = lastReported;
			if (fingerprint === lastReported) return;

			// Stored first, so that a failed write cannot send the event again at each start.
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

	private async readConfiguration(): Promise<Configuration> {
		const { mode, sites } = this.settingsService.getCloudBrowserSavedLoginPolicy();
		return {
			cloud_browser_state: await this.readState(),
			saved_logins_mode: mode,
			saved_login_site_count: sites.length,
		};
	}

	/** The same checks, in the same order, as a turn of the Assistant. */
	private async readState(): Promise<Configuration['cloud_browser_state']> {
		if (!this.systemAgents.isCloudBrowserSupported()) return 'unsupported';
		const rolloutFlag = await this.postHogClient.getFeatureFlagForInstance(
			INSTANCE_AI_CLOUD_BROWSER_FLAG,
		);
		if (rolloutFlag !== true) return 'not_rolled_out';
		return this.settingsService.isCloudBrowserEnabled() ? 'available' : 'disabled_by_admin';
	}
}
