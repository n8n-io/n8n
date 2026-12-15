import '../../openapi-extend';

import { jsonParse } from 'n8n-workflow';
import { z } from 'zod';

import { listDataTablesQueryDocs } from './data-table-public.openapi';
import { Z } from '../../zod-class';
import { paginationSchema, publicApiPaginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const VALID_SORT_OPTIONS = [
	'name:asc',
	'name:desc',
	'createdAt:asc',
	'createdAt:desc',
	'updatedAt:asc',
	'updatedAt:desc',
	'size:asc',
	'size:desc',
] as const;

export type ListDataTableQuerySortOptions = (typeof VALID_SORT_OPTIONS)[number];

const filterSchema = z
	.object({
		id: z.union([z.string(), z.array(z.string()).max(ARRAY_MAX_LENGTH)]).optional(),
		name: z.union([z.string(), z.array(z.string()).max(ARRAY_MAX_LENGTH)]).optional(),
		projectId: z.union([z.string(), z.array(z.string()).max(ARRAY_MAX_LENGTH)]).optional(),
		// todo: can probably include others here as well?
	})
	.strict();

// Public API restricts projectId to a single string
const publicApiFilterSchema = filterSchema.extend({ projectId: z.string().optional() }).strict();

const makeFilterValidator = <T extends z.ZodObject<z.ZodRawShape>>(schema: T) =>
	z
		.string()
		.optional()
		.transform((val, ctx): z.infer<T> | undefined => {
			if (!val) return undefined;
			try {
				const result = schema.safeParse(jsonParse(val));
				if (!result.success) {
					ctx.addIssue({
						code: 'custom',
						message: 'Invalid filter fields',
						path: ['filter'],
					});
					return z.NEVER;
				}
				return result.data;
			} catch {
				ctx.addIssue({
					code: 'custom',
					message: 'Invalid filter format',
					path: ['filter'],
				});
				return z.NEVER;
			}
		})
		.optional();

const filterValidator = makeFilterValidator(filterSchema);
const publicApiFilterValidator = makeFilterValidator(publicApiFilterSchema);

const sortByValidator = z
	.enum(VALID_SORT_OPTIONS, { message: `sortBy must be one of: ${VALID_SORT_OPTIONS.join(', ')}` })
	.optional();

export class ListDataTableQueryDto extends Z.class({
	...paginationSchema,
	filter: filterValidator,
	sortBy: sortByValidator,
}) {}

export class PublicApiListDataTableQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
	filter: publicApiFilterValidator.openapi(listDataTablesQueryDocs.filter),
	sortBy: sortByValidator.openapi(listDataTablesQueryDocs.sortBy),
}) {}
