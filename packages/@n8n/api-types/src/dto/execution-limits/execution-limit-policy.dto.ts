import { z } from 'zod';

import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	executionLimitPolicyIdSchema,
	type ExecutionLimitPeriodUnit,
} from '../../schemas/execution-limit-settings.schema';
import { executionLimitPolicyScopeParamSchema } from '../../schemas/public-api-path-params.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

const MAX_PROJECTS_PER_REQUEST = 100;
const MAX_PROJECT_ID_LENGTH = 36;

export const EXECUTION_LIMIT_POLICY_NAME_MAX_LENGTH = 128;
export const EXECUTION_LIMIT_POLICY_DESCRIPTION_MAX_LENGTH = 255;

const TOO_MANY_PROJECTS = `A request can change at most ${MAX_PROJECTS_PER_REQUEST} projects`;

const projectIdsSchema = z
	.array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH))
	.min(1)
	.max(MAX_PROJECTS_PER_REQUEST, TOO_MANY_PROJECTS);

const policyDescriptionSchema = z
	.string()
	.trim()
	.max(EXECUTION_LIMIT_POLICY_DESCRIPTION_MAX_LENGTH)
	.nullable()
	.meta({
		description:
			'An optional description of the policy, or null when the policy has none. Spaces at the start and the end are removed. A description with no other characters is stored as null.',
		example: 'Limits for the teams on the standard plan.',
	});

const policyFieldsShape = {
	name: z.string().trim().min(1).max(EXECUTION_LIMIT_POLICY_NAME_MAX_LENGTH).meta({
		description: 'The name of the policy. Each policy has a different name.',
		example: 'Standard team',
	}),
	description: policyDescriptionSchema.optional(),
	periodUnit: executionLimitPeriodUnitSchema.meta({
		description: 'The period over which each project counts its executions.',
		example: 'month',
	}),
	maxExecutions: executionLimitMaxExecutionsSchema.nullable().meta({
		description:
			'Maximum executions for each project of the policy per period, or null for no limit. The projects do not share this number.',
		example: 10_000,
	}),
};

const executionLimitPolicySchema = z.object({
	id: z.string().meta({ format: 'uuid', description: 'The ID of the policy.' }),
	...policyFieldsShape,
	description: policyDescriptionSchema,
	projectCount: z.number().int().min(0).meta({
		description:
			'The number of team projects that have this policy. Personal projects are not counted. See `scopes`.',
		example: 3,
	}),
	scopes: z.array(z.enum(executionLimitPolicyScopeParamSchema.options)).meta({
		description:
			'The scopes that use this policy, sorted by name. With `newProjects`, each new team project gets this policy. With `personalProjects`, all personal projects use this policy. The list is empty when no scope uses the policy.',
		example: ['personalProjects'],
	}),
});

/** A named execution limit policy, the number of team projects that have it and its scopes. */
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

const projectOfPolicySchema = z.object({
	id: z.string().meta({ description: 'The ID of the project.' }),
	name: z.string().meta({ description: 'The name of the project.' }),
});

export class ExecutionLimitPolicyProjectListDto extends Z.class({
	data: z.array(projectOfPolicySchema),
	nextCursor: z.string().nullable(),
}) {}

export class AssignExecutionLimitPolicyProjectsDto extends Z.class(
	{
		projectIds: projectIdsSchema.meta({
			description: `The IDs of the team projects. A request accepts at most ${MAX_PROJECTS_PER_REQUEST} projects.`,
		}),
	},
	{ strict: true },
) {}

/** The named policy of a scope. `policy` is `null` when the scope has no policy. */
export class ExecutionLimitScopePolicyDto extends Z.class({
	policy: executionLimitPolicySchema.omit({ projectCount: true, scopes: true }).nullable().meta({
		description: 'The named policy of the scope, or null when the scope has no policy.',
	}),
}) {}

export function toExecutionLimitScopePolicy(
	policy: {
		id: string;
		name: string;
		description: string | null;
		periodUnit: ExecutionLimitPeriodUnit;
		maxExecutions: number | null;
	} | null,
): ExecutionLimitScopePolicyDto {
	if (!policy) return { policy: null };

	const { id, name, description, periodUnit, maxExecutions } = policy;

	return { policy: { id, name, description, periodUnit, maxExecutions } };
}

export class PutExecutionLimitScopePolicyDto extends Z.class(
	{
		policyId: executionLimitPolicyIdSchema.meta({
			format: 'uuid',
			description: 'The ID of a named policy.',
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
		.meta({
			description: `Comma-separated IDs of the team projects. A request accepts at most ${MAX_PROJECTS_PER_REQUEST} projects.`,
			example: 'a1B2c3D4e5F6g7H8,i9J0k1L2m3N4o5P6',
		}),
}) {}
