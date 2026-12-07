import { WithCreatedAt } from '@n8n/db';
import { Entity, PrimaryColumn } from '@n8n/typeorm';

export type ExecutionLimitPolicyScope = 'instance' | 'newProjects' | 'personalProjects';

/** Applies one policy to a scope. The migration declares the foreign key. */
@Entity('execution_limit_policy_scope_assignment')
export class ExecutionLimitPolicyScopeAssignment extends WithCreatedAt {
	@PrimaryColumn('uuid')
	policyId: string;

	@PrimaryColumn({ type: 'varchar', length: 32 })
	scope: ExecutionLimitPolicyScope;
}
