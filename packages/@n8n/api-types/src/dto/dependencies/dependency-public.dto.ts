import { z } from 'zod';

import type { DependencyType } from '../../schemas/dependency.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

export const dependencyPublicTypes = [
	'agent',
	'credential',
	'dataTable',
	'errorWorkflow',
	'errorWorkflowParent',
	'mcpServer',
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
	mcpServerUsage: 'mcpServer',
	workflowCall: 'subWorkflow',
	workflowParent: 'parentWorkflow',
};

const dependencyPublicSchema = z.object({
	type: z.enum(dependencyPublicTypes).meta({
		description:
			'The relation to the requested resource. ' +
			'`credential`, `dataTable`, `subWorkflow`, `errorWorkflow`: the requested workflow uses this dependency. ' +
			'`parentWorkflow`: this workflow uses the requested resource. ' +
			'`errorWorkflowParent`: this workflow uses the requested workflow as its error workflow. ' +
			'`agent`: this agent uses the requested resource. ' +
			'`mcpServer`: this custom MCP server uses the requested resource as a tool.',
	}),
	id: z.string().meta({ example: '2tUt1wbLX592XDdX' }),
	name: z.string().meta({ example: 'Sync customers' }),
	projectId: z.string().optional().meta({
		description: 'The project that owns the dependency, when it is known.',
	}),
});

export class ListDependenciesQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

export class DependencyListPublicDto extends Z.class({
	data: z.array(dependencyPublicSchema),
	nextCursor: z.string().nullable(),
	inaccessibleCount: z.number().int().min(0).meta({
		description: 'The number of dependencies that you do not have access to. They are not listed.',
	}),
}) {}
