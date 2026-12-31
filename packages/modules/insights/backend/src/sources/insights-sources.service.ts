import type {
	InsightsGranularity,
	InsightsSourceBreakdownPage,
	InsightsSourceBreakdownQueryDto,
	InsightsSourceDescriptor,
	InsightsSourceQueryDto,
	InsightsSourceReport,
} from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { InsightsSourceRegistry, type InsightsSource } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';

import { DateTime } from 'luxon';

import { InsightsService } from '../insights.service';

const DEFAULT_RANGE_DAYS = 7;

type DateRange = { startDate: Date; endDate: Date };

/** Applies the rules that all sources share, and then asks the source for its data. */
@Service()
export class InsightsSourcesService {
	constructor(
		private readonly registry: InsightsSourceRegistry,
		private readonly insightsService: InsightsService,
		private readonly licenseState: LicenseState,
	) {}

	list(user: User): InsightsSourceDescriptor[] {
		return this.registry.getReadableBy(user).map((source) => ({
			id: source.id,
			granularities: source.granularities,
			metrics: source.metrics,
			breakdowns: source.breakdowns,
			maxRangeDays: source.maxRangeDays,
			withoutDashboardLicense: source.withoutDashboardLicense,
		}));
	}

	async getReport(
		user: User,
		sourceId: string,
		query: InsightsSourceQueryDto,
	): Promise<InsightsSourceReport> {
		const { projectId, timeZone = 'UTC', part, metrics } = query;
		const source = this.getSource(user, sourceId);
		this.assertKnownMetrics(source, metrics);
		this.assertLicensedReport(source, { part, metrics });
		const range = this.resolveRange(query);
		const granularity = this.selectGranularity(source, range);
		this.assertAllowedRange(source, range, granularity);

		const { totals = {}, series = [] } = await source.getReport({
			user,
			...range,
			projectId,
			timeZone,
			granularity,
			part,
			metrics,
		});
		return {
			granularity,
			timeZone,
			totals: part === 'series' ? {} : pickMetrics(totals, metrics),
			series:
				part === 'totals'
					? []
					: series.map(({ date, values }) => ({ date, values: pickMetrics(values, metrics) })),
		};
	}

	async getBreakdown(
		user: User,
		sourceId: string,
		dimension: string,
		query: InsightsSourceBreakdownQueryDto,
	): Promise<InsightsSourceBreakdownPage> {
		const { projectId, timeZone = 'UTC', skip, take, sortBy } = query;
		const source = this.getSource(user, sourceId);
		const breakdown = source.breakdowns.find((candidate) => candidate.dimension === dimension);
		if (!breakdown) throw new NotFoundError('This Insights source does not have this breakdown');
		if (sortBy !== undefined && !breakdown.sortOptions.includes(sortBy)) {
			throw new BadRequestError(`sortBy must be one of: ${breakdown.sortOptions.join(', ')}`);
		}
		const range = this.resolveRange(query);
		this.assertAllowedRange(source, range, this.selectGranularity(source, range));

		return await source.getBreakdown({
			user,
			...range,
			projectId,
			timeZone,
			dimension,
			skip,
			take,
			sortBy,
		});
	}

	private getSource(user: User, sourceId: string): InsightsSource {
		const source = this.registry.get(sourceId);
		if (!source) throw new NotFoundError('This Insights source does not exist');
		if (!this.registry.canRead(user, source)) {
			throw new ForbiddenError('You do not have access to this Insights source');
		}
		return source;
	}

	private assertKnownMetrics(source: InsightsSource, metrics: string[] = []) {
		const known = source.metrics.map(({ id }) => id);
		if (metrics.some((metric) => !known.includes(metric))) {
			throw new BadRequestError(`metrics must be some of: ${known.join(', ')}`);
		}
	}

	private assertLicensedReport(
		{ withoutDashboardLicense: free }: InsightsSource,
		{ part, metrics }: Pick<InsightsSourceQueryDto, 'part' | 'metrics'>,
	) {
		if (this.licenseState.isInsightsDashboardLicensed()) return;

		const canReadTotals = free?.totals ?? false;
		const canReadSeries = metrics?.every((metric) => free?.seriesMetrics.includes(metric)) ?? false;
		if ((part !== 'series' && !canReadTotals) || (part !== 'totals' && !canReadSeries)) {
			throw new ForbiddenError('Plan lacks license for this feature');
		}
	}

	private resolveRange(query: Partial<DateRange>): DateRange {
		const endDate = query.endDate ?? new Date();
		const startDate =
			query.startDate ??
			DateTime.fromJSDate(endDate).minus({ days: DEFAULT_RANGE_DAYS }).toJSDate();
		return { startDate, endDate };
	}

	/** The bucket size that Insights uses for the range, if the source has it. */
	private selectGranularity(source: InsightsSource, range: DateRange): InsightsGranularity {
		const preferred = this.insightsService.getDateFiltersGranularity(range);
		return source.granularities.includes(preferred) ? preferred : source.granularities[0];
	}

	private assertAllowedRange(
		{ maxRangeDays = Infinity }: InsightsSource,
		range: DateRange,
		granularity: InsightsGranularity,
	) {
		if (range.startDate > range.endDate) {
			throw new BadRequestError('The start date must be before the end date');
		}
		if (
			range.endDate.getTime() - range.startDate.getTime() >
			maxRangeDays * Time.days.toMilliseconds
		) {
			throw new BadRequestError(`The date range must not be longer than ${maxRangeDays} days`);
		}
		try {
			this.insightsService.validateDateFiltersLicense(range, granularity);
		} catch (error) {
			if (error instanceof UserError) throw new ForbiddenError(error.message);
			throw error;
		}
	}
}

function pickMetrics<T>(values: Record<string, T>, metrics?: string[]): Record<string, T> {
	if (!metrics) return values;
	return Object.fromEntries(Object.entries(values).filter(([id]) => metrics.includes(id)));
}
