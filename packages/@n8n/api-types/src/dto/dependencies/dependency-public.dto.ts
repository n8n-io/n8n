import '../../openapi-extend';
import { z } from 'zod';

import type { DependencyType } from '../../schemas/dependency.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const dependencyPublicTypes = [
	'agent',
	'credential',
	'dataTable',
	'errorWorkflow',
	'errorWorkflowParent',
	'parentWorkflow',
	'subWorkflow',
] as const;

export type DependencyPublicType = (typeof dependencyPublicTypes)[number];

/** Maps the internal dependency type to the name that external clients see. */
export const DEPENDENCY_PUBLIC_TYPES: Record<DependencyType, DependencyPublicType> = {
	agentUsage: 'agent',
	credentialId: 'credential',
	dataTableId: 'dataTable',
	errorWorkflow: 'errorWorkflow',
	errorWorkflowParent: 'errorWorkflowParent',
	workflowCall: 'subWorkflow',
	workflowParent: 'parentWorkflow',
};

const dependencyPublicSchema = z.object({
	type: z.enum(dependencyPublicTypes).openapi({
		description:
			'The relation to the requested resource. ' +
			'`credential`, `dataTable`, `subWorkflow`, `errorWorkflow`: the requested workflow uses this dependency. ' +
			'`parentWorkflow`: this workflow uses the requested resource. ' +
			'`errorWorkflowParent`: this workflow uses the requested workflow as its error workflow. ' +
			'`agent`: this agent uses the requested resource.',
	}),
	id: z.string().openapi({ example: '2tUt1wbLX592XDdX' }),
	name: z.string().openapi({ example: 'Sync customers' }),
	projectId: z.string().optional().openapi({
		description: 'The project that owns the dependency, when it is known.',
	}),
});

export class ListDependenciesQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

export class DependencyListPublicDto extends Z.class({
	data: z.array(dependencyPublicSchema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable(),
	inaccessibleCount: z.number().int().min(0).openapi({
		description: 'The number of dependencies that you do not have access to. They are not listed.',
	}),
}) {}
