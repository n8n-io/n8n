import { z } from 'zod';

import { insightsSummaryUnitSchema } from './insights.schema';

export const insightsGranularitySchema = z.enum(['hour', 'day', 'week']);
export type InsightsGranularity = z.infer<typeof insightsGranularitySchema>;

export const insightsSourceMetricSchema = z.object({
	id: z.string(),
	unit: z.enum([...insightsSummaryUnitSchema.options, 'token']),
	/**
	 * Whether a client can add up the values of buckets or rows. A ratio, an average or
	 * a distinct count is not additive: only `totals` has its value for the full range.
	 */
	additive: z.boolean(),
	/** Whether the series has this metric. The totals have all metrics. */
	inSeries: z.boolean(),
});
export type InsightsSourceMetric = z.infer<typeof insightsSourceMetricSchema>;

export const insightsSourceBreakdownSchema = z.object({
	/** What one row stands for, such as `workflow` or `user`. */
	dimension: z.string(),
	/** The metrics that each row has. */
	metrics: z.array(z.string()),
	/** The accepted values of `sortBy`, such as `messages:desc`. */
	sortOptions: z.array(z.string()),
});
export type InsightsSourceBreakdown = z.infer<typeof insightsSourceBreakdownSchema>;

/** What a source can answer. */
export const insightsSourceDescriptorSchema = z.object({
	id: z.string(),
	/** The bucket sizes of the series, the default first. */
	granularities: z.array(insightsGranularitySchema).min(1),
	metrics: z.array(insightsSourceMetricSchema),
	breakdowns: z.array(insightsSourceBreakdownSchema),
	/** The longest date range in days for a source that returns a value for each bucket. If absent, the source has no limit. */
	maxRangeDays: z.number().optional(),
	/** What a user can read without the dashboard license. All other data needs the license. If absent, all data needs the license. */
	withoutDashboardLicense: z
		.object({ totals: z.boolean(), seriesMetrics: z.array(z.string()) })
		.optional(),
});
export type InsightsSourceDescriptor = z.infer<typeof insightsSourceDescriptorSchema>;

/** The two parts of a report. Each one is a query of its own for most sources. */
export const insightsSourceReportPartSchema = z.enum(['totals', 'series']);
export type InsightsSourceReportPart = z.infer<typeof insightsSourceReportPartSchema>;

const metricValuesSchema = z.record(z.string(), z.number());

export const insightsSourceReportSchema = z.object({
	granularity: insightsGranularitySchema,
	/** The time zone of the buckets. */
	timeZone: z.string(),
	/** Empty when the query asks for the series only. */
	totals: z.record(
		z.string(),
		z.object({
			value: z.number(),
			/** The change from the previous period, or `null` when the source has no comparison. */
			deviation: z.number().nullable(),
		}),
	),
	/** Empty when the query asks for the totals only. */
	series: z.array(
		z.object({
			/** The UTC instant at which the bucket starts. A bucket without data can be absent. */
			date: z.string(),
			values: metricValuesSchema,
		}),
	),
});
export type InsightsSourceReport = z.infer<typeof insightsSourceReportSchema>;

/** One page of the rows of a breakdown. */
export const insightsSourceBreakdownPageSchema = z.object({
	count: z.number(),
	data: z.array(
		z.object({
			/** `null` groups the data of deleted or missing resources. */
			id: z.string().nullable(),
			/** What the client needs to show the row, such as a name or whether to link to it. */
			attributes: z.record(z.string(), z.union([z.string(), z.boolean()]).nullable()),
			values: metricValuesSchema,
		}),
	),
});
export type InsightsSourceBreakdownPage = z.infer<typeof insightsSourceBreakdownPageSchema>;
