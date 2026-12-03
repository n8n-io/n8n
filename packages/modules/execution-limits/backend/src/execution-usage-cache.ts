import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { latestWins } from '@n8n/utils/promise/latest-wins';

import { ExecutionLimitUsageRepository } from './execution-limit-usage.repository';
import { ExecutionLimitsSnapshot, type LimitedScopes } from './execution-limits-snapshot';
import { addUtcDays, periodRange, toUtcDay, type UsagePeriod } from './execution-usage-period';
import {
	NO_USAGE,
	toUsage,
	type ExecutionUsage,
	type UsageScope,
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
	/** The limits that this load read usage for. */
	limits: LimitedScopes;
	/** One entry for each period unit that a limit uses. */
	periods: ReadonlyMap<ExecutionLimitPeriodUnit, PeriodTotals>;
	/** Today belongs to the current period of every unit. */
	todayTotals: ScopeTotals;
};

const NO_TOTALS: ScopeTotals = { instance: NO_USAGE, projects: new Map() };

function periodUnitOf(limits: LimitedScopes | null, scope: UsageScope) {
	if (!limits) return null;
	return scope.type === 'instance'
		? limits.instancePeriodUnit
		: (limits.projectPeriodUnits.get(scope.projectId) ?? null);
}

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
	read(scope: UsageScope, now: Date): ExecutionUsage | null {
		const { loaded } = this;
		if (!loaded) return null;

		const unit = periodUnitOf(loaded.limits, scope);
		if (unit === null || periodUnitOf(this.snapshot.readLimitedScopes(), scope) !== unit) {
			return null;
		}
		const periodTotals = loaded.periods.get(unit);
		if (!periodTotals || now >= periodTotals.period.resetsAt) return null;

		const { period, closedDays } = periodTotals;
		const { todayTotals } = loaded;
		if (scope.type === 'instance') {
			return toUsage(scope, period, closedDays.instance, todayTotals.instance);
		}

		const { projectId } = scope;
		return toUsage(
			scope,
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

		const limits = this.snapshot.readLimitedScopes();
		if (!limits || (limits.instancePeriodUnit === null && limits.projectPeriodUnits.size === 0)) {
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
		for (const unit of this.activePeriodUnits(limits)) {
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

	private activePeriodUnits(limits: LimitedScopes): Set<ExecutionLimitPeriodUnit> {
		const units = new Set(limits.projectPeriodUnits.values());
		if (limits.instancePeriodUnit !== null) units.add(limits.instancePeriodUnit);
		return units;
	}

	/**
	 * The totals of the scopes that count over `unit`, or of every limited scope with no unit.
	 * One query after the other, so a refresh holds one pool connection at a time.
	 */
	private async loadTotals(
		limits: LimitedScopes,
		firstDay: string,
		lastDay: string,
		unit?: ExecutionLimitPeriodUnit,
	): Promise<ScopeTotals> {
		// The first day of a period has no closed days.
		if (firstDay > lastDay) return NO_TOTALS;

		const projects = await this.loadProjectTotals(limits, firstDay, lastDay, unit);
		const includeInstance =
			limits.instancePeriodUnit !== null &&
			(unit === undefined || limits.instancePeriodUnit === unit);
		const instance = includeInstance
			? await this.repository.sumInstanceUsage(firstDay, lastDay, {})
			: NO_USAGE;

		return { instance, projects };
	}

	private async loadProjectTotals(
		limits: LimitedScopes,
		firstDay: string,
		lastDay: string,
		unit?: ExecutionLimitPeriodUnit,
	): Promise<ReadonlyMap<string, UsageTotals>> {
		if (limits.projectPeriodUnits.size === 0) return NO_TOTALS.projects;

		if (unit === undefined) {
			return await this.repository.sumUsageOfLimitedProjects(firstDay, lastDay, {});
		}

		const projectIds: string[] = [];
		for (const [projectId, projectUnit] of limits.projectPeriodUnits) {
			if (projectUnit === unit) projectIds.push(projectId);
		}
		if (projectIds.length === 0) return NO_TOTALS.projects;

		const queried = await this.repository.sumUsageOfLimitedProjects(firstDay, lastDay, {}, unit);
		const projects = new Map<string, UsageTotals>();
		for (const projectId of projectIds) {
			const totals = queried.get(projectId);
			if (totals) projects.set(projectId, totals);
		}
		return projects;
	}
}
