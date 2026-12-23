import { z } from 'zod';

import {
	includeParentFolderOpenApi,
	isArchivedFilterOpenApi,
	updatedAfterFilterOpenApi,
	workflowListSortByOpenApi,
	workflowListSortOrderOpenApi,
} from './workflow-public.openapi';
import { booleanFromString } from '../../schemas/boolean-from-string';
import { isoDateTime } from '../../schemas/iso-date-time.schema';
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
	.meta(workflowListSortByOpenApi);

const sortOrderValidator = z
	.enum(WORKFLOW_LIST_SORT_ORDERS, {
		message: `sortOrder must be one of: ${WORKFLOW_LIST_SORT_ORDERS.join(', ')}`,
	})
	.optional()
	.meta(workflowListSortOrderOpenApi);

export class ListWorkflowsQueryDto extends Z.class({
	...publicApiPaginationSchema,
	cursor: z.string().optional(),
	active: booleanFromString.optional(),
	isArchived: booleanFromString.optional().meta(isArchivedFilterOpenApi),
	tags: z.string().optional(),
	name: z.string().optional(),
	projectId: z.string().optional(),
	updatedAfter: isoDateTime({ offset: true }).optional().meta(updatedAfterFilterOpenApi),
	excludePinnedData: booleanFromString.prefault('false'),
	includeParentFolder: booleanFromString.prefault('false').meta(includeParentFolderOpenApi),
	sortBy: sortByValidator,
	sortOrder: sortOrderValidator,
}) {}
