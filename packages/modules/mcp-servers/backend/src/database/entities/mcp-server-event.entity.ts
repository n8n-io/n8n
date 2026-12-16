import type { McpServerEventOccurrenceSource, McpServerEventPayload } from '@n8n/api-types';
import { DateTimeColumn, dbTxNowLiteral, dbType, JsonColumn } from '@n8n/db';
import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from '@n8n/typeorm';

// The migration has the same default. Without it on the entity, TypeORM inserts NULL on SQLite.
const DB_NOW = dbTxNowLiteral(dbType === 'postgresdb');

/**
 * One occurrence of an event type: the event log of a server. The `id` grows with each insert,
 * so it is the cursor that a client resumes from.
 */
@Entity({ name: 'mcp_server_event' })
@Index(['serverId', 'name', 'id'])
@Index(['serverId', 'id'])
@Index(['createdAt'])
export class McpServerEvent extends BaseEntity {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'uuid' })
	serverId: string;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	eventTypeId: string | null;

	/** Snapshot of the event name at the time of the occurrence. */
	@Column({ type: 'varchar', length: 64 })
	name: string;

	/** The ID of the event in the system that it came from. Clients drop duplicates by it. */
	@Column({ type: 'varchar', length: 255 })
	eventId: string;

	@JsonColumn()
	data: McpServerEventPayload;

	/** The users who can receive the occurrence. `null`: every subscriber. */
	@JsonColumn({ nullable: true })
	recipientUserIds: string[] | null;

	@Column({ type: 'varchar', length: 16 })
	source: McpServerEventOccurrenceSource;

	@Column({ type: 'varchar', length: 36, nullable: true })
	workflowId: string | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	executionId: string | null;

	@Column({ type: 'int', default: 0 })
	deliveryCount: number;

	@DateTimeColumn({ precision: 3, default: () => DB_NOW })
	createdAt: Date;
}
