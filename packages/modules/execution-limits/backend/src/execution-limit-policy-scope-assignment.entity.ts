import { WithCreatedAt } from '@n8n/db';
import { Entity, Index, PrimaryColumn } from '@n8n/typeorm';

export type ExecutionLimitPolicyScope = 'instance' | 'newProjects' | 'personalProjects';

/** Applies one policy to a scope. A scope has one policy. The migration declares the foreign key. */
@Entity('execution_limit_policy_scope_assignment')
export class ExecutionLimitPolicyScopeAssignment extends WithCreatedAt {
	@PrimaryColumn('uuid')
	policyId: string;

	@Index('IDX_execution_limit_scope', { unique: true })
	@PrimaryColumn({ type: 'varchar', length: 32 })
	scope: ExecutionLimitPolicyScope;
}
