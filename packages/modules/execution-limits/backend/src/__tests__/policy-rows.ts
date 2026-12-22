import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyAssignment } from '../execution-limit-policy-assignment.entity';
import {
	ExecutionLimitPolicyScopeAssignment,
	type ExecutionLimitPolicyScope,
} from '../execution-limit-policy-scope-assignment.entity';

type PolicyFields = Pick<
	ExecutionLimitPolicy,
	'name' | 'description' | 'periodUnit' | 'maxExecutions'
>;

/** Inserts a policy and returns its id. A `null` name holds project-specific limits. */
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

export async function assignPolicyToScope(
	policyId: string,
	scope: ExecutionLimitPolicyScope,
): Promise<void> {
	await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicyScopeAssignment)
		.insert({ policyId, scope });
}

export async function scopePolicyIds(scope: ExecutionLimitPolicyScope): Promise<string[]> {
	const rows = await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicyScopeAssignment)
		.findBy({ scope });
	return rows.map(({ policyId }) => policyId);
}

/** A personal project has no owner row here: the limits read only its id and type. */
export async function createPersonalProject(): Promise<{ id: string }> {
	const projectRepository = Container.get(ProjectRepository);
	return await projectRepository.save(
		projectRepository.create({ name: `personal-${randomUUID()}`, type: 'personal' }),
	);
}
