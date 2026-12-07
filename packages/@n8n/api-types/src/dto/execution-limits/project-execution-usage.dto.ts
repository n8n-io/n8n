import '../../openapi-extend';
import { z } from 'zod';

import { Z } from '../../zod-class';
import {
	ExecutionUsageDto,
	toExecutionUsage,
	type ExecutionUsageSource,
} from './execution-usage.dto';

const NO_POLICY = 'Null when the project has no policy.';
const usageShape = ExecutionUsageDto.schema.shape;

/**
 * Read-only execution usage of one team project. Shared by the internal and the public API.
 * A project with no policy has no period to count over, so every field but `projectId` is null.
 */
export class ProjectExecutionUsageDto extends Z.class({
	...usageShape,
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

/** The limit of a project, with the policy that sets it. `null` when the project has no policy. */
export type ProjectLimitsSource = {
	maxExecutions: number | null;
	policy: { id: string; name: string | null };
} | null;

/** Keeps the public fields only. `null` usage means that the project has no policy. */
export function toProjectExecutionUsage(
	projectId: string,
	usage: ExecutionUsageSource | null,
	limits: ProjectLimitsSource,
): ProjectExecutionUsageDto {
	const policy = {
		projectId,
		policyId: limits?.policy.id ?? null,
		policyName: limits?.policy.name ?? null,
	};
	if (!usage) {
		return {
			periodUnit: null,
			periodStart: null,
			resetsAt: null,
			maxExecutions: null,
			workflowExecutions: null,
			remaining: null,
			...policy,
		};
	}

	return { ...toExecutionUsage(usage, limits?.maxExecutions ?? null), ...policy };
}
