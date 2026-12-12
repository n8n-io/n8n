import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

import type { JsonValue } from '../../common';

/** One entry of the step journal. It is deleted with its execution. */
@Entity('workflow_step_journal')
@Index('idx_workflow_step_journal_execution_id_id', ['executionId', 'id'])
export class WorkflowStepJournal {
	@PrimaryColumn('uuid')
	id!: string;

	@Column('uuid', { name: 'execution_id' })
	executionId!: string;

	@Column('uuid', { name: 'step_id' })
	stepId!: string;

	@Column('int')
	attempt!: number;

	@Column('int')
	round!: number;

	/** What the executor wrote. The engine does not read it. */
	@Column('jsonb')
	payload!: JsonValue;

	@CreateDateColumn({ name: 'created_at', type: 'timestamptz', precision: 3 })
	createdAt!: Date;
}
