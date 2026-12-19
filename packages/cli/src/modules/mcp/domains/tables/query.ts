import {
	dataTableColumnNameSchema as column,
	dataTableFilterTypeSchema,
	dataTableIdParamSchema,
	dateTimeSchema,
	FilterConditionSchema,
} from '@n8n/api-types';
import { DateTime } from 'luxon';
import {
	DATA_TABLE_SYSTEM_COLUMN_TYPE_MAP,
	type DataTableColumnJsType,
	type DataTableColumnType,
	type DataTableRow,
} from 'n8n-workflow';
import { z } from 'zod';

import { enabled, openTable } from './access';
import { operation, OperationError } from '../../operation';

const maxRows = 5000;
const condition = z.strictObject({
	columnName: column,
	condition: FilterConditionSchema.default('eq'),
	value: z
		.union([z.string().max(1024), z.number(), z.boolean(), z.null()])
		.describe('Use the column type, ISO date-time with zone for dates, or null for empty checks.'),
});
const filter = z.strictObject({
	type: dataTableFilterTypeSchema.default('and'),
	filters: z.array(condition).min(1).max(20),
});
const metric = z.union([
	z.strictObject({ op: z.literal('count') }),
	z.strictObject({ op: z.enum(['sum', 'mean', 'min', 'max']), column }),
]);
const input = z.strictObject({
	dataTableId: dataTableIdParamSchema,
	filter: filter.optional(),
	groupBy: z.array(column).max(3).default([]),
	timeBucket: z
		.strictObject({ column, interval: z.enum(['hour', 'day', 'week', 'month']) })
		.optional()
		.describe(
			'Group dates by UTC start time. Weeks start on Monday. Null dates form a separate group.',
		),
	metrics: z
		.array(metric)
		.min(1)
		.max(10)
		.default([{ op: 'count' }])
		.describe(
			'Count rows. Other operations require a number column, ignore nulls and return null without values.',
		),
	limit: z
		.int()
		.min(1)
		.max(100)
		.default(25)
		.describe('Maximum groups, by bucket then first metric descending.'),
});
type Query = z.output<typeof input>;
type Metric = z.output<typeof metric>;

function prepareFilter(filter: Query['filter'], types: Map<string, DataTableColumnType>) {
	if (!filter) return undefined;
	const filters = filter.filters.map(({ columnName, condition, value }) => {
		const type = types.get(columnName);
		if (!type) throw new OperationError('Unknown filter column.');
		if (condition === 'isEmpty' || condition === 'isNotEmpty') {
			if (value !== null) throw new OperationError('Use null for empty filters.');
		} else if (condition === 'like' || condition === 'ilike') {
			if (type !== 'string' || typeof value !== 'string') {
				throw new OperationError('Text filters require strings.');
			}
		} else if (
			condition !== 'eq' &&
			condition !== 'neq' &&
			(value === null || type === 'boolean')
		) {
			throw new OperationError('Cannot order null or boolean filter values.');
		}
		if (type === 'date' && value !== null) {
			const date = dateTimeSchema.safeParse(value);
			if (!date.success) throw new OperationError('Use an ISO date-time with a time zone.');
			return { columnName, condition, value: date.data };
		}
		if (value !== null && typeof value !== type) {
			throw new OperationError('Incorrect filter value type.');
		}
		return { columnName, condition, value };
	});
	return { type: filter.type, filters };
}

function metricName(m: Metric) {
	return m.op === 'count' ? m.op : `${m.op}_${m.column}`;
}

function measure(m: Metric, rows: DataTableRow[]) {
	if (m.op === 'count') return rows.length;
	const values = rows.map((row) => row[m.column]).filter((value) => value !== null);
	if (values.length === 0) return null;
	if (!values.every((value) => typeof value === 'number')) {
		throw new OperationError('Expected numeric values.');
	}
	if (m.op === 'min') return Math.min(...values);
	if (m.op === 'max') return Math.max(...values);
	const sum = values.reduce((total, value) => total + value, 0);
	if (!Number.isFinite(sum)) throw new OperationError('Total exceeds the numeric range.');
	return m.op === 'mean' ? sum / values.length : sum;
}

function bucketStart(
	value: DataTableColumnJsType,
	interval: NonNullable<Query['timeBucket']>['interval'],
) {
	if (value === null) return null;
	if (!(value instanceof Date)) throw new OperationError('Expected date values.');
	return DateTime.fromJSDate(value, { zone: 'utc' }).startOf(interval).toISO();
}

function summarize(rows: DataTableRow[], { groupBy, timeBucket, metrics, limit }: Query) {
	const groups = new Map<
		string,
		{ dimensions: DataTableRow; bucket?: string | null; rows: DataTableRow[] }
	>();
	if (!groupBy.length && !timeBucket) {
		groups.set('all', { dimensions: {}, rows });
	} else {
		for (const row of rows) {
			const dimensions = Object.fromEntries(groupBy.map((key) => [key, row[key]]));
			const bucket = timeBucket
				? bucketStart(row[timeBucket.column], timeBucket.interval)
				: undefined;
			const key = JSON.stringify([bucket, dimensions]);
			const group = groups.get(key);
			if (group) group.rows.push(row);
			else groups.set(key, { dimensions, bucket, rows: [row] });
		}
	}
	const results = Array.from(groups.values(), ({ rows: members, ...group }) => ({
		...group,
		metrics: Object.fromEntries(metrics.map((m) => [metricName(m), measure(m, members)])),
	}));
	const first = metricName(metrics[0]);
	results.sort((a, b) => {
		if (a.bucket !== b.bucket) return (a.bucket ?? '~') < (b.bucket ?? '~') ? -1 : 1;
		return (b.metrics[first] ?? -Infinity) - (a.metrics[first] ?? -Infinity);
	});
	const page = results.slice(0, limit);
	if (Buffer.byteLength(JSON.stringify(page)) > 128 * 1024) {
		throw new OperationError('Result too large. Reduce limit or group by smaller columns.');
	}
	return {
		matchedRows: rows.length,
		totalGroups: results.length,
		truncated: results.length > limit,
		groups: page,
	};
}

export const query = operation({
	name: 'query_data_table',
	description:
		'Analyze one data table. Filter before you group, count, sum, or calculate mean, min or max. Ungrouped count has no row limit. Other queries support up to 5,000 matching rows, never a sample.',
	direct: true,
	risk: 'read',
	scope: 'dataTableRow:read',
	enabled,
	input,
	run: async (call, args) => {
		const { dataTableId, groupBy, timeBucket, metrics, filter } = args;
		const { service, projectId } = await openTable(call, dataTableId, 'read');
		const types = new Map(Object.entries(DATA_TABLE_SYSTEM_COLUMN_TYPE_MAP));
		for (const { name, type } of await service.getColumns(dataTableId, projectId)) {
			types.set(name, type);
		}
		if (groupBy.some((key) => !types.has(key)) || new Set(groupBy).size !== groupBy.length) {
			throw new OperationError('Choose distinct group columns from the table.');
		}
		if (timeBucket && types.get(timeBucket.column) !== 'date') {
			throw new OperationError('Time buckets require a date column.');
		}
		if (
			metrics.some((m) => m.op !== 'count' && types.get(m.column) !== 'number') ||
			new Set(metrics.map(metricName)).size !== metrics.length
		) {
			throw new OperationError(
				'Choose distinct metrics and use number columns for numeric operations.',
			);
		}
		const countOnly =
			!groupBy.length && !timeBucket && metrics.length === 1 && metrics[0].op === 'count';
		call.signal.throwIfAborted();
		const { data, count } = await service.getManyRowsAndCount(dataTableId, projectId, {
			filter: prepareFilter(filter, types),
			take: countOnly ? 1 : maxRows,
			sortBy: ['id', 'ASC'],
		});
		if (countOnly) {
			return {
				matchedRows: count,
				totalGroups: 1,
				truncated: false,
				groups: [{ dimensions: {}, metrics: { count } }],
			};
		}
		if (count !== data.length) {
			throw new OperationError(
				'Cannot analyze all matches. Narrow the filter to at most 5,000 rows and retry.',
			);
		}
		return summarize(data, args);
	},
});
