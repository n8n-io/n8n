import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	executionLimitPolicyScopeParamSchema,
} from '@n8n/api-types';
import { BadRequestError } from '@n8n/errors';

import { isAboveInstanceLimit } from './execution-limit-rules';
import type {
	AssignablePolicyScope,
	ExecutionLimits,
	SharedPolicyInput,
} from './execution-limits.types';

const POLICY_NAME_MAX_LENGTH = 128;

// Internal routes do not apply the schema of a path parameter.
export function toValidPolicyScope(scope: string): AssignablePolicyScope {
	const result = executionLimitPolicyScopeParamSchema.safeParse(scope);
	if (!result.success) {
		throw new BadRequestError(`request/params/scope ${result.error.issues[0].message}`);
	}
	return result.data;
}

export function toValidLimits({ periodUnit, maxExecutions }: ExecutionLimits): ExecutionLimits {
	if (!executionLimitPeriodUnitSchema.safeParse(periodUnit).success) {
		throw new BadRequestError('The period of the policy is not valid');
	}
	if (!executionLimitMaxExecutionsSchema.nullable().safeParse(maxExecutions).success) {
		throw new BadRequestError('The maximum of the policy is out of range');
	}

	return { periodUnit, maxExecutions };
}

export function toValidPolicyInput(values: SharedPolicyInput): SharedPolicyInput {
	const name = values.name.trim();
	if (name.length === 0 || name.length > POLICY_NAME_MAX_LENGTH) {
		throw new BadRequestError(
			`The policy name must have from 1 to ${POLICY_NAME_MAX_LENGTH} characters`,
		);
	}

	return { name, ...toValidLimits(values) };
}

/**
 * Checks changed limits only, so stored limits stay valid after the instance limit is lowered.
 * A `null` instance is no instance policy, so it has no maximum to compare with.
 */
export function rejectAboveInstanceLimit(
	next: ExecutionLimits,
	instance: ExecutionLimits | null,
	current?: ExecutionLimits | null,
): void {
	if (current?.periodUnit === next.periodUnit && current.maxExecutions === next.maxExecutions) {
		return;
	}
	if (instance && isAboveInstanceLimit(next, instance)) {
		throw new BadRequestError(
			`The policy allows ${next.maxExecutions} executions each ${next.periodUnit}. This is above the instance limit of ${instance.maxExecutions} each ${instance.periodUnit}`,
		);
	}
}
