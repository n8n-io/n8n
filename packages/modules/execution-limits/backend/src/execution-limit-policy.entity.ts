import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/**
 * Execution limits that apply to each project of the policy on its own. A policy with no
 * name holds the project-specific limits of the one project it is assigned to, or the
 * instance limit when it is assigned to the `instance` scope.
 */
@Entity('execution_limit_policy')
export class ExecutionLimitPolicy extends WithTimestamps {
	@PrimaryColumn('uuid')
	id: string;

	@Index({ unique: true })
	@Column({ type: 'varchar', length: 128, nullable: true })
	name: string | null;

	@Column({ type: 'varchar', length: 255, nullable: true })
	description: string | null;

	@Column({ type: 'varchar', length: 16 })
	periodUnit: ExecutionLimitPeriodUnit;

	@Column({ type: 'int', nullable: true })
	maxExecutions: number | null;
}
