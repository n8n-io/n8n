import { JsonColumn, WithCreatedAt } from '@n8n/db';
import { Column, Entity, Index, PrimaryGeneratedColumn } from '@n8n/typeorm';

import type { ExecutionLimitPolicyScope } from './execution-limit-policy-scope-assignment.entity';
import type {
	ExecutionLimitAuditAction,
	ExecutionLimitPolicyValues,
} from './execution-limits.types';

@Entity('execution_limit_audit')
@Index(['policyId', 'createdAt'])
@Index(['projectId', 'createdAt'])
export class ExecutionLimitAudit extends WithCreatedAt {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'varchar', length: 16 })
	action: ExecutionLimitAuditAction;

	@Column({ type: 'uuid' })
	policyId: string;

	@Column({ type: 'varchar', length: 36, nullable: true })
	projectId: string | null;

	@Column({ type: 'varchar', length: 32, nullable: true })
	scope: ExecutionLimitPolicyScope | null;

	@JsonColumn({ nullable: true })
	before: ExecutionLimitPolicyValues | null;

	@JsonColumn({ nullable: true })
	after: ExecutionLimitPolicyValues | null;

	@Column({ type: 'uuid', nullable: true })
	updatedBy: string | null;

	@Column({ type: 'varchar', length: 255, nullable: true })
	loginId: string | null;
}
