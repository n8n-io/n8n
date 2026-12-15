import '../../openapi-extend';
import { z } from 'zod';

import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	executionLimitPolicyIdSchema,
} from '../../schemas/execution-limit-settings.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const MAX_PROJECTS_PER_REQUEST = 100;
const MAX_PROJECT_ID_LENGTH = 36;

const TOO_MANY_PROJECTS = `A request can change at most ${MAX_PROJECTS_PER_REQUEST} projects`;

const projectIdsSchema = z
	.array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH))
	.min(1)
	.max(MAX_PROJECTS_PER_REQUEST, TOO_MANY_PROJECTS);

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
	data: z.array(executionLimitPolicySchema).max(ARRAY_MAX_LENGTH),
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

const projectOfPolicySchema = z.object({
	id: z.string().openapi({ description: 'The ID of the project.' }),
	name: z.string().openapi({ description: 'The name of the project.' }),
});

export class ExecutionLimitPolicyProjectListDto extends Z.class({
	data: z.array(projectOfPolicySchema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable(),
}) {}

export class AssignExecutionLimitPolicyProjectsDto extends Z.class(
	{
		projectIds: projectIdsSchema.openapi({
			description: `The IDs of the team projects. A request accepts at most ${MAX_PROJECTS_PER_REQUEST} projects.`,
		}),
	},
	{ strict: true },
) {}

/** The named policy of a scope. Both values are `null` when the scope has no policy. */
export class ExecutionLimitScopePolicyDto extends Z.class({
	policyId: z
		.string()
		.nullable()
		.openapi({ format: 'uuid', description: 'The ID of the policy, or null for no policy.' }),
	policyName: z.string().nullable().openapi({
		description: 'The name of the policy, or null for no policy.',
		example: 'Standard team',
	}),
}) {}

export function toExecutionLimitScopePolicy(
	policy: { id: string; name: string } | null,
): ExecutionLimitScopePolicyDto {
	return { policyId: policy?.id ?? null, policyName: policy?.name ?? null };
}

export class PutExecutionLimitScopePolicyDto extends Z.class(
	{
		policyId: executionLimitPolicyIdSchema.nullable().openapi({
			format: 'uuid',
			description: 'The ID of a named policy, or null to remove the policy of the scope.',
		}),
	},
	{ strict: true },
) {}

// Caps the raw string before the split: each id plus its comma.
const MAX_PROJECT_IDS_QUERY_LENGTH = MAX_PROJECTS_PER_REQUEST * (MAX_PROJECT_ID_LENGTH + 1);

export class UnassignExecutionLimitPolicyProjectsQueryDto extends Z.class({
	projectIds: z
		.string()
		.max(MAX_PROJECT_IDS_QUERY_LENGTH, TOO_MANY_PROJECTS)
		.transform((value) =>
			value
				.split(',')
				.map((id) => id.trim())
				.filter(Boolean),
		)
		.pipe(projectIdsSchema)
		.openapi({
			description: `Comma-separated IDs of the team projects. A request accepts at most ${MAX_PROJECTS_PER_REQUEST} projects.`,
			example: 'a1B2c3D4e5F6g7H8,i9J0k1L2m3N4o5P6',
		}),
}) {}
