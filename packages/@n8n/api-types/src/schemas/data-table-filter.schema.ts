import { z } from 'zod';

import { dataTableColumnNameSchema } from './data-table.schema';
import { ARRAY_MAX_LENGTH } from './array-limits';

export const FilterConditionSchema = z.union([
	z.literal('eq'),
	z.literal('neq'),
	z.literal('like'),
	z.literal('ilike'),
	z.literal('gt'),
	z.literal('gte'),
	z.literal('lt'),
	z.literal('lte'),
	z.literal('isEmpty'),
	z.literal('isNotEmpty'),
]);

export type DataTableFilterConditionType = z.infer<typeof FilterConditionSchema>;

export const dataTableFilterRecordSchema = z.object({
	columnName: dataTableColumnNameSchema,
	condition: FilterConditionSchema.prefault('eq'),
	value: z.union([z.string(), z.number(), z.boolean(), z.date(), z.null()]),
});

export const dataTableFilterTypeSchema = z.union([z.literal('and'), z.literal('or')]);

export const dataTableFilterSchema = z.object({
	type: dataTableFilterTypeSchema.prefault('and'),
	filters: z.array(dataTableFilterRecordSchema).max(ARRAY_MAX_LENGTH).prefault([]),
});

export type DataTableFilter = z.infer<typeof dataTableFilterSchema>;
