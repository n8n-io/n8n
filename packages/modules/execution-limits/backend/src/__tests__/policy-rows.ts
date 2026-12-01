import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyAssignment } from '../execution-limit-policy-assignment.entity';
import {
	ExecutionLimitPolicyGroupAssignment,
	type ExecutionLimitPolicyGroup,
} from '../execution-limit-policy-group-assignment.entity';

type PolicyFields = Pick<ExecutionLimitPolicy, 'name' | 'periodUnit' | 'maxExecutions'>;

/** Inserts a policy and returns its id. A `null` name makes the own policy of a project. */
export async function insertPolicy(overrides: Partial<PolicyFields> = {}): Promise<string> {
	const id = randomUUID();
	await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicy)
		.insert({ id, name: `policy-${id}`, periodUnit: 'month', maxExecutions: 100, ...overrides });
	return id;
}

export async function assignPolicyToProject(policyId: string, projectId: string): Promise<void> {
	await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicyAssignment)
		.insert({ policyId, projectId });
}

export async function assignPolicyToGroup(
	policyId: string,
	group: ExecutionLimitPolicyGroup,
): Promise<void> {
	await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicyGroupAssignment)
		.insert({ policyId, group });
}
