import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { OnPubSubEvent, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { latestWins } from '@n8n/utils/promise/latest-wins';

import {
	ExecutionLimitAssignmentRepository,
	type PolicyAssignmentRow,
} from './execution-limit-assignment.repository';
import { instanceLimitsFrom, resolveProjectPolicies } from './execution-limit-rules';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import type { ApplicableLimits, ExecutionLimits } from './execution-limits.types';

export const REFRESH_INTERVAL_MS = 60 * Time.seconds.toMilliseconds;

const MAX_LOGGED_PROJECT_IDS = 20;

/** Which scopes have a limit, and over which period, so a reader of usage loads only those. */
export type LimitedScopes = {
	/** `null` when the instance has no limit. */
	instancePeriodUnit: ExecutionLimitPeriodUnit | null;
	/** The period of each project whose policy has a maximum. */
	projectPeriodUnits: ReadonlyMap<string, ExecutionLimitPeriodUnit>;
};

/**
 * Every execution limit, held in memory so a read at an execution start does no I/O.
 * The database stays the source of truth.
 *
 * Kept fresh by events: the writing process reloads after its commit, and the others reload
 * on a pubsub command or when their pubsub connection comes back. A timer also reloads every
 * `REFRESH_INTERVAL_MS`, which recovers from a failed reload or a lost command.
 */
@Service()
export class ExecutionLimitsSnapshot {
	private loaded: {
		instance: ExecutionLimits;
		projectPolicies: ReadonlyMap<string, PolicyAssignmentRow>;
		limitedScopes: LimitedScopes;
	} | null = null;

	private refreshTimer: NodeJS.Timeout | undefined;

	private lastWarnedProjectIdsKey = '';

	constructor(
		private readonly settingsStore: ExecutionLimitSettingsStore,
		private readonly assignmentRepository: ExecutionLimitAssignmentRepository,
		private readonly publisher: Publisher,
		private readonly licenseState: LicenseState,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('policy');
	}

	/** A failed first load does not stop the boot: the timer tries again. */
	async start(): Promise<void> {
		await this.reload();

		this.refreshTimer ??= setInterval(async () => await this.reload(), REFRESH_INTERVAL_MS);
		this.refreshTimer.unref();
	}

	@OnShutdown()
	stop(): void {
		clearInterval(this.refreshTimer);
		this.refreshTimer = undefined;
	}

	/** `null` until the first load succeeds. A `null` project has no project limit. */
	read(projectId: string | null): ApplicableLimits | null {
		if (!this.loaded) return null;

		const policy = projectId === null ? undefined : this.loaded.projectPolicies.get(projectId);

		return {
			instanceMaxExecutions: this.loaded.instance.maxExecutions,
			projectMaxExecutions: policy?.maxExecutions ?? null,
		};
	}

	/** `null` until the first load succeeds. Each load makes a new object. */
	readLimitedScopes(): LimitedScopes | null {
		return this.loaded?.limitedScopes ?? null;
	}

	/** A failed reload keeps the limits that are loaded, and the next reload tries again. */
	@OnPubSubEvent('reload-execution-limits')
	@OnPubSubEvent('pubsub-reconnected')
	async reload(): Promise<void> {
		try {
			await this.loadLatest();
		} catch (error) {
			this.logger.error('Failed to load execution limits', { error });
		}
	}

	/** Call after a limit write commits, never inside its transaction. */
	async refreshAfterWrite(): Promise<void> {
		await this.reload();

		// Not awaited: a disconnected Redis queues the publish, and the write already committed.
		void this.publisher
			.publishCommand({ command: 'reload-execution-limits' })
			.catch((error: unknown) => {
				this.logger.warn('Failed to tell other processes to reload execution limits', { error });
			});
	}

	private readonly loadLatest = latestWins(async () => {
		if (!this.licenseState.isExecutionLimitsLicensed()) {
			this.loaded = null;
			return;
		}

		const [settings, assignments] = await Promise.all([
			this.settingsStore.read({}),
			this.assignmentRepository.findAllAssignments({}),
		]);
		const { byProject: projectPolicies, projectsWithMultiplePolicies } =
			resolveProjectPolicies(assignments);
		const instance = instanceLimitsFrom(settings);
		this.warnOfMultiplePolicies(projectsWithMultiplePolicies);

		this.loaded = {
			instance,
			projectPolicies,
			limitedScopes: {
				instancePeriodUnit: instance.maxExecutions === null ? null : instance.periodUnit,
				projectPeriodUnits: new Map(
					[...projectPolicies.values()]
						.filter(({ maxExecutions }) => maxExecutions !== null)
						.map(({ projectId, periodUnit }) => [projectId, periodUnit]),
				),
			},
		};
	});

	// Logs when the list changes, not at each reload.
	private warnOfMultiplePolicies(projectIds: string[]): void {
		const sorted = [...projectIds].sort();
		const key = sorted.join(',');
		if (key === this.lastWarnedProjectIdsKey) return;
		this.lastWarnedProjectIdsKey = key;
		if (sorted.length === 0) return;

		this.logger.warn('Projects have several execution limit policies, so the lowest applies', {
			projectCount: sorted.length,
			projectIds: sorted.slice(0, MAX_LOGGED_PROJECT_IDS),
		});
	}
}
