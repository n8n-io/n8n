import '../../openapi-extend';
import { z } from 'zod';

import {
	executionLimitPeriodUnitSchema,
	type ExecutionLimitPeriodUnit,
} from '../../schemas/execution-limit-settings.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import {
	ExecutionUsageDto,
	toExecutionUsage,
	type ExecutionUsageSource,
} from './execution-usage.dto';

/** Read-only execution usage of one team project. Shared by the internal and the public API. */
export class ProjectExecutionUsageDto extends ExecutionUsageDto.extend({
	periodUnit: executionLimitPeriodUnitSchema.openapi({
		description:
			'The period of the policy of the project, or the given `period` when the project has no policy. `periodStart`, `resetsAt`, and `workflowExecutions` use the given `period` when there is one.',
		example: 'month',
	}),
	projectId: z.string().openapi({
		description: 'The ID of the team project.',
		example: 'a1B2c3D4e5F6g7H8',
	}),
	policyId: z.string().nullable().openapi({
		format: 'uuid',
		description:
			'The ID of the policy that sets the limit of the project: a named policy, or the own limits of the project. Null when the project has no policy.',
		example: '0195f3a2-8c41-7d2e-9b6a-3f1e2d4c5b6a',
	}),
	policyName: z.string().nullable().openapi({
		description:
			'The name of the policy. Null when the project has its own limits, or has no policy.',
		example: 'Standard team',
	}),
}) {}

export class ProjectExecutionUsageQueryDto extends Z.class({
	period: executionLimitPeriodUnitSchema.optional().openapi({
		description:
			'The period to count the executions over. The limit and the policy stay the same. Required when the project has no policy.',
		example: 'week',
	}),
}) {}

export class ProjectExecutionUsageListDto extends Z.class({
	data: z.array(ProjectExecutionUsageDto.schema),
	nextCursor: z.string().nullable(),
}) {}

/** One page of the internal list, selected by `skip` and `take`. `count` is the number of items on all pages. */
export interface ProjectExecutionUsagePage {
	count: number;
	data: ProjectExecutionUsageDto[];
}

export class ListProjectExecutionUsageQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

/** The limit of a project, with the policy that sets it. `null` when the project has no policy. */
export type ProjectLimitsSource = {
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
	policy: { id: string; name: string | null };
} | null;

/** Keeps the public fields only. */
export function toProjectExecutionUsage(
	projectId: string,
	usage: ExecutionUsageSource,
	limits: ProjectLimitsSource,
): ProjectExecutionUsageDto {
	return {
		...toExecutionUsage(usage, limits?.maxExecutions ?? null),
		periodUnit: limits?.periodUnit ?? usage.period.unit,
		projectId,
		policyId: limits?.policy.id ?? null,
		policyName: limits?.policy.name ?? null,
	};
}
