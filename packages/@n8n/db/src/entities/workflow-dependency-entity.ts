import {
	Column,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	PrimaryGeneratedColumn,
	Relation,
} from '@n8n/typeorm';

import { WithCreatedAt } from './abstract-entity';
import type { WorkflowEntity } from './workflow-entity';

// Version of the index structure. When a change to the indexer alters what it
// extracts, bump this version. The staleness scan behind the rebuild on server
// start then reindexes every workflow whose rows carry an older version.
// Version 2: the indexer records `workflowCall` rows for sub-workflow tool and
// retriever nodes, not only for the Execute Sub-workflow node.
// Version 3: `nodeType` rows for Message an Agent nodes carry the called
// `agentId` in `dependencyInfo`.
// Version 4: the `credentialId` rows of a disabled node carry `disabled: true`
// in `dependencyInfo`.
// Version 5: the indexer records `dataTableName` rows for data tables that a
// node selects by name, instead of `dataTableId` rows that hold the name.
export const WORKFLOW_DEPENDENCY_INDEX_VERSION = 5;

/** The `dependencyInfo` of a `credentialId` row. */
export type CredentialDependencyInfo = {
	nodeId: string;
	nodeVersion: number;
	/** Only on the rows of a disabled node. A run skips a disabled node. */
	disabled?: true;
};

export type DependencyType =
	| 'credentialId'
	| 'dataTableId'
	| 'dataTableName'
	| 'errorWorkflow'
	| 'nodeType'
	| 'webhookPath'
	| 'workflowCall'
	| 'workflowIndexed';

@Entity({ name: 'workflow_dependency' })
export class WorkflowDependency extends WithCreatedAt {
	@PrimaryGeneratedColumn()
	id: number;

	/**
	 * The ID of the workflow the dependency belongs to.
	 */
	@Column({ length: 36 })
	@Index()
	workflowId: string;

	/**
	 * The version ID of the workflow the dependency belongs to.
	 * Used to ensure consistency between the workflow and dependency tables.
	 */
	@Column({ type: 'int' })
	workflowVersionId: number;

	/**
	 * The published version ID, if this dependency belongs to a published workflow version.
	 * - NULL = draft dependency (current behavior)
	 * - UUID value = published version dependency (the activeVersionId)
	 */
	@Column({ type: 'varchar', length: 36, nullable: true })
	@Index()
	publishedVersionId: string | null;

	/**
	 * The type of the dependency.
	 * credentialId | dataTableId | dataTableName | errorWorkflow | nodeType | webhookPath | workflowCall | workflowIndexed
	 */
	@Column({ length: 32 })
	@Index()
	dependencyType: DependencyType;

	/**
	 * The ID of the dependency, interpreted based on the dependency type.
	 * E.g., for 'credentialId' it would be the credential ID, for 'nodeType' the node type name, etc.
	 */
	@Column({ length: 255 })
	@Index()
	dependencyKey: string;

	/**
	 * Additional information about the dependency, interpreted based on the type.
	 * E.g., for 'nodeType' it could be the node ID, for 'webhookPath' the webhook ID.
	 */
	@Column({ type: 'json', nullable: true })
	dependencyInfo: Record<string, unknown> | null;

	/**
	 * The version of the index structure. Used for migrations and updates.
	 */
	@Column({ type: 'smallint', default: 1 })
	indexVersionId: number;

	@ManyToOne('WorkflowEntity', {
		onDelete: 'CASCADE',
	})
	@JoinColumn({ name: 'workflowId' })
	workflow: Relation<WorkflowEntity>;
}
