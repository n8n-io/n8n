import { JsonColumn, WithCreatedAt } from '@n8n/db';
import { Column, Entity, Index, PrimaryGeneratedColumn } from '@n8n/typeorm';

import type { ExecutionLimitChange, LegacyExecutionLimitChange } from './execution-limits.types';

@Entity('execution_limit_audit')
@Index(['policyId', 'createdAt'])
@Index(['projectId', 'createdAt'])
export class ExecutionLimitAudit extends WithCreatedAt {
	@PrimaryGeneratedColumn()
	id: number;

	/** The table that the row is about. It defaults to `settings` until the instance limit is a policy. */
	@Column({ type: 'varchar', length: 64, default: 'settings' })
	entity: ExecutionLimitChange['entity'] | LegacyExecutionLimitChange['entity'];

	@Column({ type: 'varchar', length: 36, nullable: true })
	projectId: string | null;

	@Column({ type: 'uuid', nullable: true })
	policyId: string | null;

	@Column({ type: 'varchar', length: 32 })
	field: ExecutionLimitChange['field'] | LegacyExecutionLimitChange['field'];

	@JsonColumn({ nullable: true })
	oldValue: ExecutionLimitChange['oldValue'];

	@JsonColumn({ nullable: true })
	newValue: ExecutionLimitChange['newValue'];

	@Column({ type: 'uuid', nullable: true })
	updatedBy: string | null;

	@Column({ type: 'varchar', length: 255, nullable: true })
	loginId: string | null;
}
