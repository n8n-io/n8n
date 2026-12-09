import { WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

export type AgentGrantResourceType = 'credential' | 'workflow' | 'dataTable';

/** `use` runs the resource. `change` edits it. No agent path asks for `change` yet. */
export type AgentGrantAccess = 'use' | 'change';

/**
 * Lets a published agent use one credential or workflow, for one entry of its
 * config (`usageKey`, for example `tool:Send message`). A published run can use
 * only what these rows allow. Two tools that use the same credential have two
 * rows, so removing one tool keeps the other working.
 *
 * Not a share: n8n's sharing checks ignore the role and would let any workflow
 * in the agent's project use the credential.
 */
@Entity({ name: 'agent_resource_grants' })
@Index(['resourceType', 'resourceId'])
export class AgentResourceGrant extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	agentId: string;

	@PrimaryColumn({ type: 'varchar', length: 16 })
	resourceType: AgentGrantResourceType;

	@PrimaryColumn({ type: 'varchar', length: 36 })
	resourceId: string;

	@PrimaryColumn({ type: 'varchar', length: 255 })
	usageKey: string;

	@Column({ type: 'varchar', length: 16 })
	access: AgentGrantAccess;

	/** The user whose save created the grant. Null for a backfill. */
	@Column({ type: 'varchar', length: 36, nullable: true })
	grantedById: string | null;
}
