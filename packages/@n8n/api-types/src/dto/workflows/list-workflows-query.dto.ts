import '../../openapi-extend';

import { z } from 'zod';

import {
	includeParentFolderOpenApi,
	isArchivedFilterOpenApi,
	ownerUserIdFilterOpenApi,
	workflowListSortByOpenApi,
	workflowListSortOrderOpenApi,
} from './workflow-public.openapi';
import { booleanFromString } from '../../schemas/boolean-from-string';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

export const WORKFLOW_LIST_SORT_FIELDS = [
	'id',
	'name',
	'createdAt',
	'updatedAt',
	'active',
	'isArchived',
	'triggerCount',
	'activeVersionId',
	'versionId',
	'versionCounter',
	'description',
	'sourceWorkflowId',
] as const;

export const WORKFLOW_LIST_SORT_ORDERS = ['asc', 'desc'] as const;

export type WorkflowListSortField = (typeof WORKFLOW_LIST_SORT_FIELDS)[number];

export type WorkflowListSortOrder = (typeof WORKFLOW_LIST_SORT_ORDERS)[number];

export const DEFAULT_WORKFLOW_LIST_SORT_FIELD = 'id' satisfies WorkflowListSortField;

export const DEFAULT_WORKFLOW_LIST_SORT_ORDER = 'asc' satisfies WorkflowListSortOrder;

const workflowListSortFieldSet: ReadonlySet<string> = new Set(WORKFLOW_LIST_SORT_FIELDS);

const workflowListSortOrderSet: ReadonlySet<string> = new Set(WORKFLOW_LIST_SORT_ORDERS);

export function isWorkflowListSortField(value: string): value is WorkflowListSortField {
	return workflowListSortFieldSet.has(value);
}

export function isWorkflowListSortOrder(value: string): value is WorkflowListSortOrder {
	return workflowListSortOrderSet.has(value);
}

const sortByValidator = z
	.enum(WORKFLOW_LIST_SORT_FIELDS, {
		message: `sortBy must be one of: ${WORKFLOW_LIST_SORT_FIELDS.join(', ')}`,
	})
	.optional()
	.openapi(workflowListSortByOpenApi);

const sortOrderValidator = z
	.enum(WORKFLOW_LIST_SORT_ORDERS, {
		message: `sortOrder must be one of: ${WORKFLOW_LIST_SORT_ORDERS.join(', ')}`,
	})
	.optional()
	.openapi(workflowListSortOrderOpenApi);

export class ListWorkflowsQueryDto extends Z.class({
	...publicApiPaginationSchema,
	cursor: z.string().optional(),
	active: booleanFromString.optional(),
	isArchived: booleanFromString.optional().openapi(isArchivedFilterOpenApi),
	tags: z.string().optional(),
	name: z.string().optional(),
	projectId: z.string().optional(),
	ownerUserId: z
		.union([z.literal('none'), z.string().uuid()])
		.optional()
		.openapi(ownerUserIdFilterOpenApi),
	excludePinnedData: booleanFromString.optional().default('false'),
	includeParentFolder: booleanFromString
		.optional()
		.default('false')
		.openapi(includeParentFolderOpenApi),
	sortBy: sortByValidator,
	sortOrder: sortOrderValidator,
}) {}
