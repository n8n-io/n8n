import { z } from 'zod';

import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	executionLimitPolicyIdSchema,
	type ExecutionLimitPeriodUnit,
} from '../../schemas/execution-limit-settings.schema';
import { Z, type DtoParseParams } from '../../zod-class';

const projectExecutionLimitShape = {
	source: z.enum(['none', 'project', 'policy']).meta({
		description:
			'Where the limit of the project comes from: `none` (no limit), `project` (the limits of this project only) or `policy` (a named policy).',
		example: 'policy',
	}),
	policy: z
		.object({
			id: z.string().nullable().meta({
				format: 'uuid',
				description: 'The ID of the named policy, or null when `source` is `project`.',
			}),
			name: z.string().nullable().meta({
				description: 'The name of the named policy, or null when `source` is `project`.',
				example: 'Standard team',
			}),
			periodUnit: executionLimitPeriodUnitSchema.meta({
				description: 'The period over which the project counts its executions.',
				example: 'month',
			}),
			maxExecutions: executionLimitMaxExecutionsSchema.nullable().meta({
				description: 'Maximum executions of the project per period, or null for no limit.',
				example: 10_000,
			}),
		})
		.nullable()
		.meta({ description: 'The limit of the project. Null when `source` is `none`.' }),
};

/** The limit that applies to one project, and where it comes from. */
export class ProjectExecutionLimitDto extends Z.class(projectExecutionLimitShape) {}

const putProjectExecutionLimitSchema = z.discriminatedUnion('source', [
	z
		.object({
			source: z.literal('project'),
			periodUnit: executionLimitPeriodUnitSchema.meta({
				description: 'The period over which the project counts its executions.',
				example: 'month',
			}),
			maxExecutions: executionLimitMaxExecutionsSchema.nullable().meta({
				description: 'Maximum executions of the project per period, or null for no limit.',
				example: 10_000,
			}),
		})
		.strict()
		.meta({
			id: 'PutProjectExecutionLimitFromProject',
			description: 'Limits for this project only.',
		}),
	z
		.object({
			source: z.literal('policy'),
			policyId: executionLimitPolicyIdSchema.meta({
				format: 'uuid',
				description: 'The ID of the named policy to give to the project.',
			}),
		})
		.strict()
		.meta({ id: 'PutProjectExecutionLimitFromPolicy', description: 'A named policy.' }),
]);

/** `source: project` sets limits for this project only, `source: policy` gives it a named policy. */
export type PutProjectExecutionLimitDto = z.infer<typeof putProjectExecutionLimitSchema>;
export const PutProjectExecutionLimitDto = class {
	static schema = putProjectExecutionLimitSchema;

	static safeParse(data: unknown, params?: DtoParseParams) {
		return putProjectExecutionLimitSchema.safeParse(data, params);
	}

	static parse(data: unknown): PutProjectExecutionLimitDto {
		return putProjectExecutionLimitSchema.parse(data);
	}
};

/** The limit of one project as the module resolves it. A `null` policy name means own limits. */
export type ResolvedProjectLimit = {
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
	policy: { id: string; name: string | null };
};

/** Where a project limit comes from. Only a named policy has an ID and a name. */
export type ProjectLimitSource =
	| { source: 'policy'; policyId: string; policyName: string }
	| { source: 'project'; policyId: null; policyName: null };

/** A policy with no name holds the own limits of the project. */
export function toProjectLimitSource({
	id,
	name,
}: ResolvedProjectLimit['policy']): ProjectLimitSource {
	return name === null
		? { source: 'project', policyId: null, policyName: null }
		: { source: 'policy', policyId: id, policyName: name };
}

export type ProjectExecutionLimitPolicy = NonNullable<ProjectExecutionLimitDto['policy']>;

export function toProjectLimitPolicy({
	periodUnit,
	maxExecutions,
	policy,
}: ResolvedProjectLimit): ProjectExecutionLimitPolicy {
	const { policyId, policyName } = toProjectLimitSource(policy);

	return { id: policyId, name: policyName, periodUnit, maxExecutions };
}

/** `null` means the project has no limit. */
export function toProjectExecutionLimit(
	limit: ResolvedProjectLimit | null,
): ProjectExecutionLimitDto {
	if (!limit) return { source: 'none', policy: null };

	return { source: toProjectLimitSource(limit.policy).source, policy: toProjectLimitPolicy(limit) };
}
