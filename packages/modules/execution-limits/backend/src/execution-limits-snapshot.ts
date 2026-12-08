import type { ProjectType } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { OnPubSubEvent, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { latestWins } from '@n8n/utils/promise/latest-wins';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import {
	instanceLimitsFrom,
	resolveProjectPolicies,
	toProjectLimits,
} from './execution-limit-rules';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import type { ApplicableLimits, ExecutionLimits, ProjectLimits } from './execution-limits.types';
import type { CachedUsageScope, UsageScope } from './execution-usage';

export const REFRESH_INTERVAL_MS = 60 * Time.seconds.toMilliseconds;

const MAX_LOGGED_PROJECT_IDS = 20;

/** A scope that has a maximum. `personalProjects` stands for every personal project. */
export type LimitedScope = UsageScope | { type: 'personalProjects' };

/**
 * The limits of one load. A load makes a new object and never changes it, so a reader can
 * keep the object it used and compare it by identity.
 */
export class LoadedLimits {
	/** Each scope that has a maximum, with its limit. */
	readonly limitedScopes: ReadonlyArray<{ scope: LimitedScope; limit: ExecutionLimits }>;

	constructor(
		private readonly instance: ExecutionLimits,
		private readonly projects: ReadonlyMap<string, ProjectLimits>,
		private readonly personalProjects: ProjectLimits | null,
	) {
		const scopes: Array<{ scope: LimitedScope; limit: ExecutionLimits }> = [];
		if (instance.maxExecutions !== null) {
			scopes.push({ scope: { type: 'instance' }, limit: instance });
		}
		for (const [projectId, limit] of projects) {
			if (limit.maxExecutions !== null) {
				scopes.push({ scope: { type: 'project', projectId }, limit });
			}
		}
		if (personalProjects && personalProjects.maxExecutions !== null) {
			scopes.push({ scope: { type: 'personalProjects' }, limit: personalProjects });
		}
		this.limitedScopes = scopes;
	}

	/** `null` when the scope has no maximum. */
	limitOf(scope: CachedUsageScope): ExecutionLimits | null {
		if (scope.type === 'project') {
			return this.projectLimitOf(scope.projectId, scope.projectType);
		}
		return this.instance.maxExecutions === null ? null : this.instance;
	}

	/**
	 * `null` when the project has no maximum. A personal project takes the `personalProjects`
	 * policy, even with an assignment of its own. An unknown type reads the assignments.
	 */
	projectLimitOf(projectId: string, projectType: ProjectType | null): ProjectLimits | null {
		const limit = projectType === 'personal' ? this.personalProjects : this.projects.get(projectId);
		return limit?.maxExecutions === null ? null : (limit ?? null);
	}
}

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
	private loaded: LoadedLimits | null = null;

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
	read(projectId: string | null, projectType: ProjectType | null): ApplicableLimits | null {
		if (!this.loaded) return null;

		return {
			instance: this.loaded.limitOf({ type: 'instance' }),
			project: projectId === null ? null : this.loaded.projectLimitOf(projectId, projectType),
		};
	}

	/** `null` until the first load succeeds. Each load makes a new object. */
	readLoaded(): LoadedLimits | null {
		return this.loaded;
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

		const [settings, assignments, personalProjectsPolicy] = await Promise.all([
			this.settingsStore.read({}),
			this.assignmentRepository.findAllAssignments({}),
			this.assignmentRepository.findScopePolicy('personalProjects', {}),
		]);
		const { byProject: projectPolicies, projectsWithMultiplePolicies } =
			resolveProjectPolicies(assignments);
		this.warnOfMultiplePolicies(projectsWithMultiplePolicies);

		this.loaded = new LoadedLimits(
			instanceLimitsFrom(settings),
			new Map([...projectPolicies.values()].map((row) => [row.projectId, toProjectLimits(row)])),
			personalProjectsPolicy && toProjectLimits(personalProjectsPolicy),
		);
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
