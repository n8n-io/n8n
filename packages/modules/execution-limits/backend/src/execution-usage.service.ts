import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { ExecutionLimitUsageRepository } from './execution-limit-usage.repository';
import { ExecutionUsageCache } from './execution-usage-cache';
import { periodRange } from './execution-usage-period';
import {
	NO_USAGE,
	toUsage,
	type CachedUsageScope,
	type ExecutionUsage,
	type UsageScope,
} from './execution-usage';

/** The one way to read execution usage, so the limit check and the reports show the same count. */
@Service()
export class ExecutionUsageService {
	constructor(
		private readonly cache: ExecutionUsageCache,
		private readonly repository: ExecutionLimitUsageRepository,
	) {}

	/**
	 * The usage of the current limit period. Reads memory only, so it is safe at every
	 * execution start. `null` means that this process does not know the usage: it is not
	 * loaded yet, or the scope has no limit.
	 */
	getCachedUsage(scope: CachedUsageScope): ExecutionUsage | null {
		return this.cache.read(scope, new Date());
	}

	/** The usage of the period that contains `at`. Reads the database, so not for an execution start. */
	async getUsage(query: {
		scope: UsageScope;
		period: ExecutionLimitPeriodUnit;
		at?: Date;
	}): Promise<ExecutionUsage> {
		const { scope } = query;
		const period = periodRange(query.period, query.at ?? new Date());
		const { firstDay, lastDay } = period;

		// Each scope has its own table. A sum of the two would count each run two times.
		if (scope.type === 'instance') {
			return toUsage(scope, period, await this.repository.sumInstanceUsage(firstDay, lastDay, {}));
		}

		const totals = await this.repository.sumUsageOfProjects(
			[scope.projectId],
			firstDay,
			lastDay,
			{},
		);
		return toUsage(scope, period, totals.get(scope.projectId) ?? NO_USAGE);
	}

	/**
	 * The usage of each project over its own period unit, in the order of `projects`. Runs one
	 * query for each period unit. Reads the database, so not for an execution start.
	 */
	async getUsageOfProjects(
		projects: Array<{ projectId: string; period: ExecutionLimitPeriodUnit }>,
		at = new Date(),
	): Promise<ExecutionUsage[]> {
		const usage: ExecutionUsage[] = [];
		for (const unit of new Set(projects.map(({ period }) => period))) {
			const range = periodRange(unit, at);
			const projectsOfUnit = projects.flatMap(({ projectId, period }, index) =>
				period === unit ? [{ projectId, index }] : [],
			);
			const totals = await this.repository.sumUsageOfProjects(
				projectsOfUnit.map(({ projectId }) => projectId),
				range.firstDay,
				range.lastDay,
				{},
			);
			for (const { projectId, index } of projectsOfUnit) {
				const scope: UsageScope = { type: 'project', projectId };
				usage[index] = toUsage(scope, range, totals.get(projectId) ?? NO_USAGE);
			}
		}

		return usage;
	}
}
