import { WithTimestampsAndStringId } from '@n8n/db';
import { Column, Entity, Index } from '@n8n/typeorm';

/**
 * A knowledge collection: files and vector stores that agents search. A shared
 * collection (`kind = 'shared'`) belongs to a project. A private collection
 * (`kind = 'agent'`) belongs to one agent, and its home project is the personal
 * project of the service account of that agent.
 *
 * The check `CHK_knowledge_collection_owner` gives the kind 'agent' only to a
 * collection that an agent owns, and keeps a private collection local. The
 * database does not check the other values of `kind`.
 */
@Entity({ name: 'knowledge_collection' })
@Index(['slug'], { unique: true })
@Index(['projectId', 'name'], { unique: true })
@Index(['agentId'], { unique: true })
export class KnowledgeCollection extends WithTimestampsAndStringId {
	/**
	 * Unique in the home project, for both kinds. The personal project of a
	 * service account holds only the private collection of its one agent, so the
	 * index restricts nothing there, and the name checks mirror it.
	 */
	@Column({ type: 'varchar', length: 128 })
	name: string;

	/** Tells the agent when to use the collection. */
	@Column({ type: 'varchar', length: 512, nullable: true })
	description: string | null;

	/** Tool-safe identifier, unique on the instance. Set at creation and never changed. */
	@Column({ type: 'varchar', length: 24 })
	slug: string;

	@Column({ type: 'varchar', length: 16 })
	kind: 'shared' | 'agent';

	/**
	 * Home project. For a shared collection, the project that owns it. For a
	 * private collection, the personal project of the service account of its
	 * agent.
	 *
	 * This column is the source of truth for the owner project, and the project
	 * delete cascade follows it. The owner row of `SharedKnowledgeCollection`
	 * repeats it: code that writes one writes both in one transaction.
	 */
	@Column({ type: 'varchar', length: 36 })
	projectId: string;

	/**
	 * Agent of a private collection. The database keeps the foreign key to
	 * `agents` with its cascade; the entity declares no relation, so the
	 * knowledge module does not depend on the agents module.
	 */
	@Column({ type: 'varchar', length: 36, nullable: true })
	agentId: string | null;

	@Column({ type: 'boolean', default: false })
	isGlobal: boolean;

	@Column({ type: 'uuid', nullable: true })
	createdById: string | null;
}
