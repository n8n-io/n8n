import type {
	InsightsGranularity,
	InsightsSourceBreakdownPage,
	InsightsSourceDescriptor,
	InsightsSourceReport,
	InsightsSourceReportPart,
} from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { hasGlobalScope, type Scope } from '@n8n/permissions';

export type InsightsSourceQuery = {
	user: User;
	startDate: Date;
	endDate: Date;
	projectId?: string;
	timeZone: string;
};

export type InsightsSourceReportQuery = InsightsSourceQuery & {
	/** One of the `granularities` of the source. */
	granularity: InsightsGranularity;
	/** The part that the caller needs, or both parts when absent. */
	part?: InsightsSourceReportPart;
	/** The metrics that the caller needs, or all metrics when absent. */
	metrics?: string[];
};

export type InsightsSourceBreakdownQuery = InsightsSourceQuery & {
	/** The dimension of one of the `breakdowns` of the source. */
	dimension: string;
	skip: number;
	take: number;
	/** One of the `sortOptions` of the breakdown. Without it, the source selects the order. */
	sortBy?: string;
};

/**
 * Data that a module shows in Insights. The module keeps its own storage and queries.
 *
 * Insights checks the license, the date range, `readScope`, the dimension and the sort before
 * it calls a source. A source does the checks that need its data: for example, it returns
 * only the rows that `user` can read.
 */
export interface InsightsSource extends InsightsSourceDescriptor {
	/** The global scope that a user needs, together with `insights:list`. */
	readonly readScope: Scope;
	/** The longest date range in days, for a source that returns a value for each bucket. */
	readonly maxRangeDays?: number;
	/** What a user can read without the dashboard license. All other data needs the license. */
	readonly withoutDashboardLicense?: { totals: boolean; seriesMetrics: string[] };
	/**
	 * A source can use `part` and `metrics` to do less work. It can also ignore them: Insights
	 * removes the data that the caller did not ask for.
	 */
	getReport(
		query: InsightsSourceReportQuery,
	): Promise<Partial<Pick<InsightsSourceReport, 'totals' | 'series'>>>;
	getBreakdown(query: InsightsSourceBreakdownQuery): Promise<InsightsSourceBreakdownPage>;
}

/** Modules register their sources here when they start, so Insights does not import them. */
@Service()
export class InsightsSourceRegistry {
	private readonly sources = new Map<string, InsightsSource>();

	register(source: InsightsSource) {
		const existing = this.sources.get(source.id);
		if (existing && existing !== source) {
			throw new UnexpectedError('An Insights source with this ID is already registered', {
				extra: { sourceId: source.id },
			});
		}
		this.sources.set(source.id, source);
	}

	get(id: string): InsightsSource | undefined {
		return this.sources.get(id);
	}

	getReadableBy(user: User): InsightsSource[] {
		return [...this.sources.values()].filter((source) => this.canRead(user, source));
	}

	canRead(user: User, source: InsightsSource): boolean {
		return hasGlobalScope(user, source.readScope);
	}
}
