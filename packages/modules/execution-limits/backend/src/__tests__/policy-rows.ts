import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyAssignment } from '../execution-limit-policy-assignment.entity';

type PolicyFields = Pick<
	ExecutionLimitPolicy,
	'name' | 'projectId' | 'periodUnit' | 'maxExecutions'
>;

/** Inserts a named policy, or the own policy of a project with `projectId`, and returns its id. */
export async function insertPolicy(overrides: Partial<PolicyFields> = {}): Promise<string> {
	const id = randomUUID();
	const name = overrides.projectId ? null : `policy-${id}`;
	await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicy)
		.insert({ id, name, periodUnit: 'month', maxExecutions: 100, ...overrides });
	return id;
}

export async function assignPolicyToProject(policyId: string, projectId: string): Promise<void> {
	await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicyAssignment)
		.insert({ policyId, projectId });
}
