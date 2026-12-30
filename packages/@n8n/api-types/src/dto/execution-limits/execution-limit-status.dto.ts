import { z } from 'zod';

import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	type ExecutionLimitPeriodUnit,
} from '../../schemas/execution-limit-settings.schema';
import { isoDateTime } from '../../schemas/iso-date-time.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import {
	ProjectExecutionLimitDto,
	toProjectLimitPolicy,
	type ResolvedProjectLimit,
} from './project-execution-limit.dto';

const statusShape = {
	periodUnit: executionLimitPeriodUnitSchema,
	maxExecutions: executionLimitMaxExecutionsSchema.nullable(),
	remaining: z.number().int().min(0).nullable(),
	resetsAt: isoDateTime(),
};
const limitPolicySchema = ProjectExecutionLimitDto.schema.shape.policy.unwrap();
const policyShape = limitPolicySchema.shape;

const statusPolicySchema = limitPolicySchema.extend({
	id: policyShape.id.meta({
		format: 'uuid',
		description: 'The ID of the named policy, or null when the project has limits of its own.',
	}),
	name: policyShape.name.meta({
		description: 'The name of the named policy, or null when the project has limits of its own.',
		example: 'Standard team',
	}),
	remaining: statusShape.remaining.meta({
		description:
			'Executions left in the current period, never below 0. Null when the policy has no maximum.',
		example: 57_500,
	}),
	resetsAt: statusShape.resetsAt.meta({
		description: 'Start of the next period of the policy, at 00:00 UTC.',
		example: '2027-01-01T00:00:00.000Z',
	}),
});

/** The execution limit of the instance and its status in the current period. */
export class InstanceExecutionLimitStatusDto extends Z.class({
	periodUnit: statusShape.periodUnit.meta({
		description: 'The period over which the instance counts its executions.',
		example: 'month',
	}),
	maxExecutions: statusShape.maxExecutions.meta({
		description:
			'Maximum executions of the instance per period, or null when the instance has no limit.',
		example: 100_000,
	}),
	remaining: statusShape.remaining.meta({
		description:
			'Executions left in the current period, never below 0. Null when the instance has no limit.',
		example: 57_500,
	}),
	resetsAt: statusShape.resetsAt.meta({
		description: 'Start of the next period, at 00:00 UTC.',
		example: '2027-01-01T00:00:00.000Z',
	}),
}) {}

/** The execution limit of one team or personal project and its status in the current period. */
export class ProjectExecutionLimitStatusDto extends Z.class({
	projectId: z.string().meta({
		description: 'The ID of the project.',
		example: 'a1B2c3D4e5F6g7H8',
	}),
	policy: statusPolicySchema.nullable().meta({
		description:
			'The limit of the project and its status in the current period. Null when no policy applies.',
	}),
}) {}

/** The execution limit status of one team project that has a policy. Each item of the list. */
export class ProjectExecutionLimitStatusListItemDto extends Z.class({
	...ProjectExecutionLimitStatusDto.schema.shape,
	policy: statusPolicySchema.meta({
		description: 'The limit of the project and its status in the current period.',
	}),
}) {}

export class ProjectExecutionLimitStatusListDto extends Z.class({
	data: z.array(ProjectExecutionLimitStatusListItemDto.schema),
	nextCursor: z.string().nullable(),
}) {}

/** One page of the internal list, selected by `skip` and `take`. `count` is the number of items on all pages. */
export interface ProjectExecutionLimitStatusPage {
	count: number;
	data: ProjectExecutionLimitStatusListItemDto[];
}

export class ListProjectExecutionLimitStatusQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

/** Same structure as `ExecutionUsage` in the execution limits backend module. */
export type ExecutionUsageSource = {
	period: { unit: ExecutionLimitPeriodUnit; firstDay: string; resetsAt: Date };
	executions: number;
};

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

function toPeriodStatus(
	{ period, executions }: ExecutionUsageSource,
	maxExecutions: number | null,
) {
	return {
		remaining: maxExecutions === null ? null : Math.max(0, maxExecutions - executions),
		resetsAt: period.resetsAt.toISOString(),
	};
}

export function toInstanceExecutionLimitStatus(
	usage: ExecutionUsageSource,
	maxExecutions: number | null,
): InstanceExecutionLimitStatusDto {
	return {
		periodUnit: usage.period.unit,
		maxExecutions,
		...toPeriodStatus(usage, maxExecutions),
	};
}

export function toProjectExecutionLimitStatusListItem({
	projectId,
	usage,
	limits,
}: ProjectUsageWithPolicySource): ProjectExecutionLimitStatusListItemDto {
	return {
		projectId,
		policy: { ...toProjectLimitPolicy(limits), ...toPeriodStatus(usage, limits.maxExecutions) },
	};
}

export function toProjectExecutionLimitStatus(
	project: ProjectUsageSource,
): ProjectExecutionLimitStatusDto {
	if (project.usage === null) return { projectId: project.projectId, policy: null };

	return toProjectExecutionLimitStatusListItem(project);
}
