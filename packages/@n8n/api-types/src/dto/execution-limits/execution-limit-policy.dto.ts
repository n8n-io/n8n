import '../../openapi-extend';
import { z } from 'zod';

import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
} from '../../schemas/execution-limit-settings.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

const policyFieldsShape = {
	name: z.string().trim().min(1).max(128).openapi({
		description: 'The name of the policy. Each policy has a different name.',
		example: 'Standard team',
	}),
	periodUnit: executionLimitPeriodUnitSchema.openapi({
		description: 'The period over which each project counts its executions.',
		example: 'month',
	}),
	maxExecutions: executionLimitMaxExecutionsSchema.nullable().openapi({
		description:
			'Maximum executions for each project of the policy per period, or null for no limit. The projects do not share this number.',
		example: 10_000,
	}),
};

const executionLimitPolicySchema = z.object({
	id: z.string().openapi({ format: 'uuid', description: 'The ID of the policy.' }),
	...policyFieldsShape,
	projectCount: z.number().int().min(0).openapi({
		description: 'The number of projects that have this policy.',
		example: 3,
	}),
});

/** A named execution limit policy and the number of projects that have it. */
export class ExecutionLimitPolicyDto extends Z.class(executionLimitPolicySchema.shape) {}

export class ExecutionLimitPolicyListDto extends Z.class({
	data: z.array(executionLimitPolicySchema),
	nextCursor: z.string().nullable(),
}) {}

export class CreateExecutionLimitPolicyDto extends Z.class(policyFieldsShape, { strict: true }) {}

export class UpdateExecutionLimitPolicyDto extends Z.class(
	z.object(policyFieldsShape).partial().shape,
	{ strict: true },
) {}

export class DuplicateExecutionLimitPolicyDto extends Z.class(
	{ name: policyFieldsShape.name },
	{ strict: true },
) {}

export class ExecutionLimitPolicyPageQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}

/** Keeps the public fields only. */
export function toExecutionLimitPolicy(policy: ExecutionLimitPolicyDto): ExecutionLimitPolicyDto {
	return {
		id: policy.id,
		name: policy.name,
		periodUnit: policy.periodUnit,
		maxExecutions: policy.maxExecutions,
		projectCount: policy.projectCount,
	};
}
