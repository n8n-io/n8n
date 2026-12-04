import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

import type { JsonValue } from '../../common';

/**
 * One round of a step that did not end with outputs. It holds only what is new
 * in the round. The outcome of each action is on its spawned step. The row is
 * deleted with its step and with its execution.
 */
@Entity('workflow_step_round')
@Index('idx_workflow_step_round_execution_id', ['executionId'])
export class WorkflowStepRound {
	@PrimaryColumn('uuid', { name: 'step_id' })
	stepId!: string;

	@PrimaryColumn('int')
	round!: number;

	@Column('uuid', { name: 'execution_id' })
	executionId!: string;

	/** The actions that the step declared in this round, in declared order. */
	@Column('jsonb')
	actions!: JsonValue[];

	/**
	 * What the node needs in later rounds. The engine does not read it. The
	 * column is NOT NULL, and TypeORM writes a `null` as SQL `NULL`.
	 */
	@Column('jsonb')
	payload!: Exclude<JsonValue, null>;

	@CreateDateColumn({ name: 'created_at', type: 'timestamptz', precision: 3 })
	createdAt!: Date;
}
