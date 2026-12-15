import '../../openapi-extend';
import { z } from 'zod';

import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import {
	ExecutionUsageDto,
	toExecutionUsage,
	type ExecutionUsageSource,
} from './execution-usage.dto';
import {
	toProjectLimitSource,
	type ProjectLimitSource,
	type ResolvedProjectLimit,
} from './project-execution-limit.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const NO_POLICY = 'Null when the project has no policy.';
const usageShape = ExecutionUsageDto.schema.shape;

const projectUsageListItemShape = {
	...usageShape,
	periodUnit: usageShape.periodUnit.openapi({
		description: 'The period of the policy of the project.',
		example: 'month',
	}),
	maxExecutions: usageShape.maxExecutions.openapi({
		description:
			'Maximum executions allowed for the project per period. Null when the policy has no maximum.',
		example: 100_000,
	}),
	remaining: usageShape.remaining.openapi({
		description:
			'Executions left before the limit is reached, never below 0. Null when the policy has no maximum.',
		example: 57_500,
	}),
	projectId: z.string().openapi({
		description: 'The ID of the team project.',
		example: 'a1B2c3D4e5F6g7H8',
	}),
	source: z.enum(['project', 'policy']).openapi({
		description:
			'Where the limit of the project comes from: `project` (the limits of this project only) or `policy` (a named policy).',
		example: 'policy',
	}),
	policyId: z.string().nullable().openapi({
		format: 'uuid',
		description: 'The ID of the named policy when `source` is `policy`, else null.',
		example: '0195f3a2-8c41-7d2e-9b6a-3f1e2d4c5b6a',
	}),
	policyName: z.string().nullable().openapi({
		description: 'The name of the named policy when `source` is `policy`, else null.',
		example: 'Standard team',
	}),
};

/** Read-only execution usage of one team project that has a policy. Each item of the list. */
export class ProjectExecutionUsageListItemDto extends Z.class(projectUsageListItemShape) {}

/**
 * Read-only execution usage of one team or personal project. Shared by the internal and public
 * API. With no policy, every field except `source` and `projectId` is null.
 */
export class ProjectExecutionUsageDto extends Z.class({
	...projectUsageListItemShape,
	projectId: z.string().openapi({
		description: 'The ID of the project.',
		example: 'a1B2c3D4e5F6g7H8',
	}),
	periodUnit: usageShape.periodUnit.nullable().openapi({
		description: `The period of the policy of the project. ${NO_POLICY}`,
		example: 'month',
	}),
	periodStart: usageShape.periodStart.nullable().openapi({
		format: 'date',
		description: `The first UTC day of the current period. ${NO_POLICY}`,
		example: '2026-11-01',
	}),
	resetsAt: usageShape.resetsAt.nullable().openapi({
		description: `Start of the next period, at 00:00 UTC. ${NO_POLICY}`,
		example: '2026-12-01T00:00:00.000Z',
	}),
	maxExecutions: usageShape.maxExecutions.openapi({
		description:
			'Maximum executions allowed for the project per period. Null when the policy has no maximum, or the project has no policy.',
		example: 100_000,
	}),
	workflowExecutions: usageShape.workflowExecutions.nullable().openapi({
		description: `Workflow executions counted in the current period. ${NO_POLICY}`,
		example: 42_500,
	}),
	remaining: usageShape.remaining.openapi({
		description:
			'Executions left before the limit is reached, never below 0. Null when the policy has no maximum, or the project has no policy.',
		example: 57_500,
	}),
	source: z.enum(['none', 'project', 'policy']).openapi({
		description:
			'Where the limit of the project comes from: `none` (no policy), `project` (the limits of this project only) or `policy` (a named policy).',
		example: 'policy',
	}),
}) {}

export class ProjectExecutionUsageListDto extends Z.class({
	data: z.array(ProjectExecutionUsageListItemDto.schema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable(),
}) {}

/** One page of the internal list, selected by `skip` and `take`. `count` is the number of items on all pages. */
export interface ProjectExecutionUsagePage {
	count: number;
	data: ProjectExecutionUsageListItemDto[];
}

export class ListProjectExecutionUsageQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

/** The usage of one project that has a policy, with the limit of that policy. */
export type ProjectUsageWithPolicySource = {
	projectId: string;
	usage: ExecutionUsageSource;
	limits: ResolvedProjectLimit;
};

/** The usage and the limits of one project. Both are `null` when the project has no policy. */
export type ProjectUsageSource =
	| ProjectUsageWithPolicySource
	| { projectId: string; usage: null; limits: null };

type NullFields<T> = { [Key in keyof T]: null };

/**
 * One item of the list, typed for each `source`: only `policy` has a policy ID and name.
 * Each case is a valid `ProjectExecutionUsageListItemDto`.
 */
export type ProjectExecutionUsageListItem = ExecutionUsageDto & {
	projectId: string;
} & ProjectLimitSource;

/**
 * The response of one project, typed for each `source`: only `none` has no usage. Each case
 * is a valid `ProjectExecutionUsageDto`.
 */
export type ProjectExecutionUsage =
	| ProjectExecutionUsageListItem
	| (NullFields<ExecutionUsageDto> & {
			projectId: string;
			source: 'none';
			policyId: null;
			policyName: null;
	  });

/** Keeps the public fields only. */
export function toProjectExecutionUsageListItem({
	projectId,
	usage,
	limits,
}: ProjectUsageWithPolicySource): ProjectExecutionUsageListItem {
	return {
		...toExecutionUsage(usage, limits.maxExecutions),
		projectId,
		...toProjectLimitSource(limits.policy),
	};
}

/** Keeps the public fields only. */
export function toProjectExecutionUsage(project: ProjectUsageSource): ProjectExecutionUsage {
	if (project.usage !== null) return toProjectExecutionUsageListItem(project);

	return {
		periodUnit: null,
		periodStart: null,
		resetsAt: null,
		maxExecutions: null,
		workflowExecutions: null,
		remaining: null,
		projectId: project.projectId,
		source: 'none',
		policyId: null,
		policyName: null,
	};
}
