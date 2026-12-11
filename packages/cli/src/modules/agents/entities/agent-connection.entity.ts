import { WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

export type AgentConnectionResourceType =
	| 'credential'
	| 'workflow'
	| 'dataTable'
	| 'agent'
	| 'integration';

/** `use` runs the resource. `change` edits it. No agent path asks for `change` yet. */
export type AgentConnectionAccess = 'use' | 'change';

/**
 * A resource that the agent's account can use for one entry of the agent
 * config (`usageKey`, for example `tool:Send message`). The personal project
 * of the account owns the connection, like it owns a credential. A published
 * run acts as the account, so it can use only what its connections name. Two
 * tools that use the same credential have two rows, so removing one tool
 * keeps the other working.
 *
 * Not a share: a share has no usage key, and a share to the account's project
 * would need the sharing licence. The resource stays in its own project.
 */
@Entity({ name: 'agent_connections' })
@Index(['resourceType', 'resourceId'])
export class AgentConnection extends WithTimestamps {
	/** The personal project of the agent's account. */
	@PrimaryColumn({ type: 'varchar', length: 36 })
	projectId: string;

	@PrimaryColumn({ type: 'varchar', length: 16 })
	resourceType: AgentConnectionResourceType;

	@PrimaryColumn({ type: 'varchar', length: 36 })
	resourceId: string;

	@PrimaryColumn({ type: 'varchar', length: 255 })
	usageKey: string;

	@Column({ type: 'varchar', length: 16 })
	access: AgentConnectionAccess;

	/** The user whose save created the connection. Null for a backfill. */
	@Column({ type: 'varchar', length: 36, nullable: true })
	createdById: string | null;
}
