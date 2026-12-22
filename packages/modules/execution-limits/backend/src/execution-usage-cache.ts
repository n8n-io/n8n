import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { latestWins } from '@n8n/utils/promise/latest-wins';

import { ExecutionLimitUsageRepository } from './execution-limit-usage.repository';
import { ExecutionLimitsSnapshot, type LoadedLimits } from './execution-limits-snapshot';
import { addUtcDays, periodRange, toUtcDay, type UsagePeriod } from './execution-usage-period';
import {
	NO_USAGE,
	toUsage,
	type CachedUsageScope,
	type ExecutionUsage,
	type UsageTotals,
} from './execution-usage';

/** One fold cycle of the execution ledger. */
export const USAGE_REFRESH_INTERVAL_MS = 5 * Time.seconds.toMilliseconds;

const FAILURES_BETWEEN_LOGS = 12;

type ScopeTotals = {
	instance: UsageTotals;
	projects: ReadonlyMap<string, UsageTotals>;
};

type PeriodTotals = {
	period: UsagePeriod;
	/** The days of the period before today. They change rarely, so a refresh reuses them. */
	closedDays: ScopeTotals;
};

type Loaded = {
	today: string;
	/** The limits that this load read usage for. A scope that gets a limit later has no usage. */
	limits: LoadedLimits;
	/** One entry for each period unit that a limit uses. */
	periods: ReadonlyMap<ExecutionLimitPeriodUnit, PeriodTotals>;
	/** Today belongs to the current period of every unit. */
	todayTotals: ScopeTotals;
};

const NO_TOTALS: ScopeTotals = { instance: NO_USAGE, projects: new Map() };

/**
 * The usage of the current period for each scope that has a limit, held in memory so a
 * read at an execution start does no I/O. The usage tables stay the source of truth.
 *
 * Each process loads its own copy. A timer reloads it every `USAGE_REFRESH_INTERVAL_MS`.
 */
@Service()
export class ExecutionUsageCache {
	private loaded: Loaded | null = null;

	private refreshTimer: NodeJS.Timeout | undefined;

	private failuresInARow = 0;

	constructor(
		private readonly snapshot: ExecutionLimitsSnapshot,
		private readonly repository: ExecutionLimitUsageRepository,
		private readonly eventService: EventService,
		private readonly licenseState: LicenseState,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('policy');
	}

	/** A failed first load does not stop the boot: the timer tries again. */
	async start(): Promise<void> {
		await this.refresh();

		this.refreshTimer ??= setInterval(async () => await this.refresh(), USAGE_REFRESH_INTERVAL_MS);
		this.refreshTimer.unref();
	}

	@OnShutdown()
	stop(): void {
		clearInterval(this.refreshTimer);
		this.refreshTimer = undefined;
	}

	/**
	 * `null` means the usage is not known: nothing is loaded, the scope had no limit at
	 * the load, or its loaded period is over or has another unit than its limit now.
	 */
	read(scope: CachedUsageScope, now: Date): ExecutionUsage | null {
		const { loaded } = this;
		if (!loaded) return null;

		const limit = loaded.limits.limitOf(scope);
		const current = this.snapshot.readLoaded()?.limitOf(scope);
		if (!limit || current?.periodUnit !== limit.periodUnit) return null;
		const periodTotals = loaded.periods.get(limit.periodUnit);
		if (!periodTotals || now >= periodTotals.period.resetsAt) return null;

		const { period, closedDays } = periodTotals;
		const { todayTotals } = loaded;
		if (scope.type === 'instance') {
			return toUsage(scope, period, closedDays.instance, todayTotals.instance);
		}

		const { projectId } = scope;
		return toUsage(
			{ type: 'project', projectId },
			period,
			closedDays.projects.get(projectId) ?? NO_USAGE,
			todayTotals.projects.get(projectId) ?? NO_USAGE,
		);
	}

	/** Never throws. A failed refresh keeps the usage that is loaded. */
	readonly refresh = latestWins(async () => {
		const startedAt = Date.now();
		try {
			const queried = await this.load(new Date(startedAt));
			this.failuresInARow = 0;
			this.eventService.emit('execution-limit-usage-refreshed', {
				durationMs: Date.now() - startedAt,
				queried,
			});
		} catch (error) {
			// A database that stays down must not write a log line at every refresh.
			if (this.failuresInARow++ % FAILURES_BETWEEN_LOGS === 0) {
				this.logger.error('Failed to load execution usage', { error });
			}
			this.eventService.emit('execution-limit-usage-refresh-failed', {});
		}
	});

	/** Returns `false` when the feature is not licensed or no scope has a limit, so nothing was read. */
	private async load(now: Date): Promise<boolean> {
		if (!this.licenseState.isExecutionLimitsLicensed()) {
			this.loaded = null;
			return false;
		}

		const limits = this.snapshot.readLoaded();
		if (!limits || limits.limitedScopes.length === 0) {
			this.loaded = null;
			return false;
		}

		const today = toUtcDay(now);
		const yesterday = addUtcDays(today, -1);
		const previous = this.loaded;
		// The snapshot loads the limits about each minute and makes a new object each time,
		// so the closed days are read again then. That picks up a new limit and late rows.
		const canReuseClosedDays = previous?.limits === limits && previous.today === today;

		const periods = new Map<ExecutionLimitPeriodUnit, PeriodTotals>();
		for (const unit of new Set(limits.limitedScopes.map(({ limit }) => limit.periodUnit))) {
			const period = periodRange(unit, now);
			const closedDays =
				(canReuseClosedDays ? previous.periods.get(unit)?.closedDays : undefined) ??
				(await this.loadTotals(limits, period.firstDay, yesterday, unit));
			periods.set(unit, { period, closedDays });
		}
		const todayTotals = await this.loadTotals(limits, today, today);

		this.loaded = { today, limits, periods, todayTotals };
		return true;
	}

	/**
	 * The totals of the scopes that count over `unit`, or of every limited scope with no unit.
	 * One query after the other, so a refresh holds one pool connection at a time.
	 */
	private async loadTotals(
		limits: LoadedLimits,
		firstDay: string,
		lastDay: string,
		unit?: ExecutionLimitPeriodUnit,
	): Promise<ScopeTotals> {
		// The first day of a period has no closed days.
		if (firstDay > lastDay) return NO_TOTALS;

		const scopes = limits.limitedScopes
			.filter(({ limit }) => unit === undefined || limit.periodUnit === unit)
			.map(({ scope }) => scope.type);
		const teamProjects = scopes.includes('project')
			? await this.repository.sumUsageOfLimitedProjects(firstDay, lastDay, {}, unit)
			: NO_TOTALS.projects;
		const personalProjects = scopes.includes('personalProjects')
			? await this.repository.sumUsageOfPersonalProjects(firstDay, lastDay, {})
			: NO_TOTALS.projects;
		// Avoid extra copies on each 5s refresh. An id in both maps has the same totals.
		let projects: ReadonlyMap<string, UsageTotals>;
		if (teamProjects.size === 0) {
			projects = personalProjects;
		} else if (personalProjects.size === 0) {
			projects = teamProjects;
		} else {
			const merged = new Map(teamProjects);
			for (const [projectId, totals] of personalProjects) merged.set(projectId, totals);
			projects = merged;
		}
		const instance = scopes.includes('instance')
			? await this.repository.sumInstanceUsage(firstDay, lastDay, {})
			: NO_USAGE;

		return { instance, projects };
	}
}
