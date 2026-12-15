import { DateTimeColumn, dbTxNowLiteral, dbType, JsonColumn } from '@n8n/db';
import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from '@n8n/typeorm';

// The migration has the same default. Without it on the entity, TypeORM inserts NULL on SQLite.
const DB_NOW = dbTxNowLiteral(dbType === 'postgresdb');

export type McpServerPublishEventKind = 'published' | 'unpublished';

/** One publish or unpublish of a server, for the publish timeline. */
@Entity({ name: 'mcp_server_publish_event' })
@Index(['serverId', 'createdAt'])
export class McpServerPublishEvent extends BaseEntity {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'uuid' })
	serverId: string;

	@Index()
	@Column({ type: 'uuid' })
	versionId: string;

	@Column({ type: 'varchar', length: 32 })
	event: McpServerPublishEventKind;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	userId: string | null;

	/** The workflow, agent, and skill versions that were live at the publish. No run reads it. */
	@JsonColumn({ nullable: true })
	dependencies: unknown[] | null;

	@DateTimeColumn({ precision: 3, default: () => DB_NOW })
	createdAt: Date;
}
