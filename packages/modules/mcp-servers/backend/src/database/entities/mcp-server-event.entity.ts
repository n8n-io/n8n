import { bigintStringToNumber, dbType, JsonColumn, WithCreatedAt } from '@n8n/db';
import { Column, Entity, Generated, Index, PrimaryColumn } from '@n8n/typeorm';

@Entity({ name: 'mcp_server_event' })
@Index(['serverId', 'eventTypeId', 'id'])
@Index(['serverId', 'id'])
@Index(['createdAt', 'id'])
export class McpServerEvent extends WithCreatedAt {
	@Generated()
	@PrimaryColumn({
		type: dbType === 'sqlite' ? 'integer' : 'bigint',
		transformer: bigintStringToNumber,
	})
	id: number;

	@Column({ type: 'uuid' })
	serverId: string;

	/** The ID of the event definition stays the same across server versions. */
	@Column({ type: 'uuid' })
	eventTypeId: string;

	@Column({ type: 'varchar', length: 64 })
	name: string;

	@JsonColumn()
	data: Record<string, unknown>;

	@Column({ type: 'varchar', length: 36, nullable: true })
	workflowId: string | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	executionId: string | null;
}
