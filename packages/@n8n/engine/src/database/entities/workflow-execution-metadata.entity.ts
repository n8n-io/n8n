import { CreateDateColumn, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

import type { MetadataScope } from '../../execution/execution-metadata-store';

/**
 * One key-value fact about an execution. A key with many values (for example
 * the tags of an execution) has one row for each value.
 */
@Entity('workflow_execution_metadata')
@Index('idx_workflow_execution_metadata_scope_key_value', ['scope', 'key', 'value', 'executionId'])
export class WorkflowExecutionMetadata {
	@PrimaryColumn('uuid', { name: 'execution_id' })
	executionId!: string;

	@PrimaryColumn('varchar', { length: 16 })
	scope!: MetadataScope;

	@PrimaryColumn('varchar', { length: 64 })
	key!: string;

	@PrimaryColumn('varchar', { length: 255 })
	value!: string;

	@CreateDateColumn({ name: 'created_at', type: 'timestamptz', precision: 3 })
	createdAt!: Date;
}
