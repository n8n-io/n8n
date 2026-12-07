import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	type ExecutionLimitSettings,
} from '@n8n/api-types';
import { BadRequestError } from '@n8n/errors';

import { instanceLimitsFrom, isAboveInstanceLimit } from './execution-limit-rules';
import type { ExecutionLimits, SharedPolicyInput } from './execution-limits.types';

const POLICY_NAME_MAX_LENGTH = 128;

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

/** Checks changed limits only, so stored limits stay valid after the instance limit is lowered. */
export function rejectAboveInstanceLimit(
	next: ExecutionLimits,
	settings: ExecutionLimitSettings,
	current?: ExecutionLimits | null,
): void {
	if (current?.periodUnit === next.periodUnit && current.maxExecutions === next.maxExecutions) {
		return;
	}
	const instance = instanceLimitsFrom(settings);
	if (isAboveInstanceLimit(next, instance)) {
		throw new BadRequestError(
			`The policy allows ${next.maxExecutions} executions each ${next.periodUnit}. This is above the instance limit of ${instance.maxExecutions} each ${instance.periodUnit}`,
		);
	}
}
