import { jsonParse } from 'n8n-workflow';
import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	clearDataTableRowsFieldDocs,
	createDataTableColumnFieldDocs,
	createDataTableFieldDocs,
	createDataTableRowsFieldDocs,
	dataTableColumnFieldDocs,
	dataTableFieldDocs,
	dataTableListFieldDocs,
	dataTableRowFieldDocs,
	dataTableRowListFieldDocs,
	deleteDataTableRowsQueryDocs,
	updateDataTableColumnFieldDocs,
	updateDataTableFieldDocs,
	updateDataTableRowFieldDocs,
	upsertDataTableRowFieldDocs,
} from './data-table-public.openapi';
import { booleanFromString } from '../../schemas/boolean-from-string';
import {
	dataTableFilterRecordSchema,
	dataTableFilterSchema,
	dataTableFilterTypeSchema,
} from '../../schemas/data-table-filter.schema';
import {
	dataTableColumnNameSchema,
	dataTableColumnTypeSchema,
	dataTableRowSchema,
	dataTableNameSchema,
	insertRowReturnType,
} from '../../schemas/data-table.schema';
import { Z, type DtoParseParams } from '../../zod-class';

const dataTableColumnPublicSchema = z.object({
	id: z.string().meta(dataTableColumnFieldDocs.id),
	name: z.string().meta(dataTableColumnFieldDocs.name),
	type: z.string().meta(dataTableColumnFieldDocs.type),
	index: z.number().meta(dataTableColumnFieldDocs.index),
	createdAt: isoDateTime().meta(dataTableColumnFieldDocs.createdAt),
	updatedAt: isoDateTime().meta(dataTableColumnFieldDocs.updatedAt),
});

export const dataTablePublicSchema = z.object({
	id: z.string().meta(dataTableFieldDocs.id),
	name: z.string().meta(dataTableFieldDocs.name),
	columns: z.array(dataTableColumnPublicSchema).meta(dataTableFieldDocs.columns),
	projectId: z.string().meta(dataTableFieldDocs.projectId),
	createdAt: isoDateTime().meta(dataTableFieldDocs.createdAt),
	updatedAt: isoDateTime().meta(dataTableFieldDocs.updatedAt),
	sizeBytes: z.number().meta(dataTableFieldDocs.sizeBytes),
});

export type DataTablePublic = z.infer<typeof dataTablePublicSchema>;

export class DataTablePublicDto extends Z.class(dataTablePublicSchema.shape) {}

export class DataTableListPublicDto extends Z.class({
	data: z.array(dataTablePublicSchema),
	nextCursor: z.string().nullable().meta(dataTableListFieldDocs.nextCursor),
}) {}

const createDataTableColumnPublicSchema = z.object({
	name: dataTableColumnNameSchema.meta(dataTableColumnFieldDocs.name),
	type: dataTableColumnTypeSchema.meta(dataTableColumnFieldDocs.type),
	csvColumnName: z.string().optional().meta(createDataTableColumnFieldDocs.csvColumnName),
});

export class CreateDataTablePublicDto extends Z.class({
	name: dataTableNameSchema.meta(createDataTableFieldDocs.name),
	columns: z.array(createDataTableColumnPublicSchema).meta(createDataTableFieldDocs.columns),
	projectId: z.string().optional().meta(createDataTableFieldDocs.projectId),
	fileId: z.string().optional().meta(createDataTableFieldDocs.fileId),
	hasHeaders: z.boolean().optional().meta(createDataTableFieldDocs.hasHeaders),
}) {}

export class UpdateDataTablePublicDto extends Z.class({
	name: dataTableNameSchema.meta(updateDataTableFieldDocs.name),
}) {}

const dataTableListColumnPublicSchema = dataTableColumnPublicSchema.extend({
	dataTableId: z.string().meta(dataTableColumnFieldDocs.dataTableId),
});

export class DataTableColumnPublicDto extends Z.class(dataTableListColumnPublicSchema.shape) {}

export class DataTableColumnListPublicDto extends Z.array(dataTableListColumnPublicSchema) {}

export class CreateDataTableColumnPublicDto extends Z.class({
	name: dataTableColumnNameSchema.meta(createDataTableColumnFieldDocs.name),
	type: dataTableColumnTypeSchema.meta(createDataTableColumnFieldDocs.type),
	index: z.number().int().min(0).meta(createDataTableColumnFieldDocs.index).optional(),
}) {}

// Legacy `updateColumnRequest.yml` requires at least one of `name`/`index`.
const updateDataTableColumnPublicSchema = z
	.object({
		name: dataTableColumnNameSchema.meta(updateDataTableColumnFieldDocs.name).optional(),
		index: z.number().int().min(0).meta(updateDataTableColumnFieldDocs.index).optional(),
	})
	.strict()
	.refine(({ name, index }) => name !== undefined || index !== undefined, {
		message: 'At least one field is required',
	})
	.meta({ minProperties: 1 });

type UpdateDataTableColumnPublic = z.infer<typeof updateDataTableColumnPublicSchema>;

export class UpdateDataTableColumnPublicDto implements UpdateDataTableColumnPublic {
	name?: string;

	index?: number;

	static schema = updateDataTableColumnPublicSchema;

	constructor(data: UpdateDataTableColumnPublic) {
		Object.assign(this, updateDataTableColumnPublicSchema.parse(data));
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return updateDataTableColumnPublicSchema.safeParse(data, params);
	}

	static parse(data: unknown) {
		return updateDataTableColumnPublicSchema.parse(data);
	}
}

export const dataTableRowPublicSchema = z
	.object({
		id: z.number().int().meta(dataTableRowFieldDocs.id),
		createdAt: isoDateTime().meta(dataTableRowFieldDocs.createdAt),
		updatedAt: isoDateTime().meta(dataTableRowFieldDocs.updatedAt),
	})
	.loose()
	.meta({
		description:
			'A data table row with system columns (id, createdAt, updatedAt) and user-defined columns',
	});

export class DataTableRowListPublicDto extends Z.class({
	data: z.array(dataTableRowPublicSchema),
	nextCursor: z.string().nullable().meta(dataTableRowListFieldDocs.nextCursor),
}) {}

export class CreateDataTableRowsPublicDto extends Z.class({
	data: z.array(dataTableRowSchema).min(1).meta(createDataTableRowsFieldDocs.data),
	returnType: insertRowReturnType.prefault('count').meta(createDataTableRowsFieldDocs.returnType),
}) {}

const insertDataTableRowsResponseSchema = z.union([
	z
		.object({ success: z.literal(true), insertedRows: z.number().int() })
		.meta({ description: "Returned when returnType is 'count'" }),
	z
		.array(z.object({ id: z.number().int() }).strict())
		.meta({ description: "Returned when returnType is 'id'" }),
	z.array(dataTableRowPublicSchema).meta({ description: "Returned when returnType is 'all'" }),
]);

export class InsertDataTableRowsResponsePublicDto {
	static schema = insertDataTableRowsResponseSchema;

	static parse(data: unknown) {
		return insertDataTableRowsResponseSchema.parse(data);
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return insertDataTableRowsResponseSchema.safeParse(data, params);
	}
}

const legacyFilterConditionSchema = z.union([
	z.literal('eq'),
	z.literal('neq'),
	z.literal('like'),
	z.literal('ilike'),
	z.literal('gt'),
	z.literal('gte'),
	z.literal('lt'),
	z.literal('lte'),
]);

const publicUpsertUpdateFilterSchema = z.object({
	type: dataTableFilterTypeSchema.prefault('and'),
	filters: z
		.array(dataTableFilterRecordSchema.extend({ condition: legacyFilterConditionSchema }))
		.min(1, 'filter must not be empty'),
});

export class UpsertDataTableRowPublicDto extends Z.class({
	filter: publicUpsertUpdateFilterSchema.meta(upsertDataTableRowFieldDocs.filter),
	data: dataTableRowSchema
		.refine((obj) => Object.keys(obj).length > 0, { message: 'data must not be empty' })
		.meta(upsertDataTableRowFieldDocs.data),
	returnData: z
		.boolean()

		.prefault(false)
		.meta(upsertDataTableRowFieldDocs.returnData),
	dryRun: z.boolean().prefault(false).meta(upsertDataTableRowFieldDocs.dryRun),
}) {}

const dataTableRowWithStatePublicSchema = z
	.object({
		id: z.number().int().nullable().meta(dataTableRowFieldDocs.id),
		createdAt: isoDateTime().nullable().meta(dataTableRowFieldDocs.createdAt),
		updatedAt: isoDateTime().nullable().meta(dataTableRowFieldDocs.updatedAt),
		dryRunState: z.enum(['before', 'after']).meta({
			description: 'Whether this entry shows the row state before or after the change',
		}),
	})
	.loose();

const upsertDataTableRowResponseSchema = z.union([
	z.boolean().meta({ description: 'Returned when returnData is false and dryRun is false' }),
	z.array(dataTableRowWithStatePublicSchema).meta({
		description: 'Returned when dryRun is true: one entry per row per before/after state',
	}),
	z
		.array(dataTableRowPublicSchema)
		.meta({ description: 'Returned when returnData is true and dryRun is false' }),
]);

export class UpsertDataTableRowResponsePublicDto {
	static schema = upsertDataTableRowResponseSchema;

	static parse(data: unknown) {
		return upsertDataTableRowResponseSchema.parse(data);
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return upsertDataTableRowResponseSchema.safeParse(data, params);
	}
}

export class UpdateDataTableRowPublicDto extends Z.class({
	filter: publicUpsertUpdateFilterSchema.meta(updateDataTableRowFieldDocs.filter),
	data: dataTableRowSchema
		.refine((obj) => Object.keys(obj).length > 0, { message: 'data must not be empty' })
		.meta(updateDataTableRowFieldDocs.data),
	returnData: z
		.boolean()

		.prefault(false)
		.meta(updateDataTableRowFieldDocs.returnData),
	dryRun: z.boolean().prefault(false).meta(updateDataTableRowFieldDocs.dryRun),
}) {}

const updateDataTableRowResponseSchema = z.union([
	z.boolean().meta({ description: 'Returned when returnData is false and dryRun is false' }),
	z.array(dataTableRowWithStatePublicSchema).meta({
		description: 'Returned when dryRun is true: one entry per row per before/after state',
	}),
	z
		.array(dataTableRowPublicSchema)
		.meta({ description: 'Returned when returnData is true and dryRun is false' }),
]);

export class UpdateDataTableRowResponsePublicDto {
	static schema = updateDataTableRowResponseSchema;

	static parse(data: unknown) {
		return updateDataTableRowResponseSchema.parse(data);
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return updateDataTableRowResponseSchema.safeParse(data, params);
	}
}

const publicRowFilterQueryValidator = z.string().transform((val, ctx) => {
	let parsed: unknown;
	try {
		parsed = jsonParse(val);
	} catch {
		ctx.addIssue({
			code: 'custom',
			message: 'Invalid filter format',
			path: ['filter'],
		});
		return z.NEVER;
	}

	const result = dataTableFilterSchema.safeParse(parsed);
	if (!result.success) {
		ctx.addIssue({
			code: 'custom',
			message: 'Invalid filter fields',
			path: ['filter'],
		});
		return z.NEVER;
	}

	if (result.data.filters.length === 0) {
		ctx.addIssue({
			code: 'custom',
			message: 'At least one filter condition is required for delete operations',
			path: ['filter'],
		});
		return z.NEVER;
	}

	return result.data;
});

export class DeleteDataTableRowsPublicQueryDto extends Z.class({
	filter: publicRowFilterQueryValidator.meta(deleteDataTableRowsQueryDocs.filter),
	returnData: booleanFromString.prefault('false').meta(deleteDataTableRowsQueryDocs.returnData),
	dryRun: booleanFromString.prefault('false').meta(deleteDataTableRowsQueryDocs.dryRun),
}) {}

const deleteDataTableRowsResponseSchema = z.union([
	z.boolean().meta({ description: 'Returned when returnData is false and dryRun is false' }),
	z.array(dataTableRowWithStatePublicSchema).meta({
		description: 'Returned when dryRun is true: one entry per row per before/after state',
	}),
	z
		.array(dataTableRowPublicSchema)
		.meta({ description: 'Returned when returnData is true and dryRun is false' }),
]);

export class DeleteDataTableRowsResponsePublicDto {
	static schema = deleteDataTableRowsResponseSchema;

	static parse(data: unknown) {
		return deleteDataTableRowsResponseSchema.parse(data);
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return deleteDataTableRowsResponseSchema.safeParse(data, params);
	}
}

export class ClearDataTableRowsResponsePublicDto extends Z.class({
	deletedCount: z.number().int().meta(clearDataTableRowsFieldDocs.deletedCount),
}) {}
