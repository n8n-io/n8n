import { NODE_ID_MAX_LENGTH } from '@n8n/constants';
import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn, Relation } from '@n8n/typeorm';

import { WithTimestamps } from './abstract-entity';
import type { WorkflowEntity } from './workflow-entity';
import type { WorkflowHistory } from './workflow-history';

export type WorkflowPublicationTriggerStatusType = 'activated' | 'failed';

/**
 * Where a trigger lives once activated: nodes whose type implements a `poll`
 * or `trigger` function are registered `in-memory` on the owning instance,
 * nodes with only a `webhook` function are `persisted` rows in
 * `webhook_entity`. Reconciliation diffs the `in-memory` ones against the
 * registry. `persisted` also covers the no-op pseudo triggers (manual,
 * executeWorkflow, error): the execution engine fires them directly, so
 * neither leader handoff nor reconciliation has registry work to redo.
 * `leased` marks a trigger armed under a lease rather than by the leader, so
 * reconciliation has no registry work for it either.
 */
export type WorkflowPublicationTriggerKind = 'in-memory' | 'persisted' | 'leased';

/**
 * Per-trigger outcome of the most recent version-advancing publication for a
 * workflow. Full-replaced on each completed/partial/failed publication; the
 * row composition is the source of truth for the published/partial/failed
 * headline surfaced to the UI.
 */
@Entity({ name: 'workflow_publication_trigger_status' })
export class WorkflowPublicationTriggerStatus extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	workflowId: string;

	@PrimaryColumn({ type: 'varchar', length: NODE_ID_MAX_LENGTH })
	nodeId: string;

	/** The `workflow_history` version these statuses were recorded for. */
	@Column({ type: 'varchar', length: 36 })
	versionId: string;

	@Column({ type: 'varchar', length: 20 })
	status: WorkflowPublicationTriggerStatusType;

	@Column({ type: 'varchar', length: 20 })
	triggerKind: WorkflowPublicationTriggerKind;

	@Column({ type: 'text', nullable: true })
	errorMessage: string | null;

	@ManyToOne('WorkflowEntity', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'workflowId' })
	workflow: Relation<WorkflowEntity>;

	@ManyToOne('WorkflowHistory', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'versionId', referencedColumnName: 'versionId' })
	publishedVersion: Relation<WorkflowHistory>;
}
