import type { McpServerUrlTarget } from '@n8n/api-types';
import { DateTimeColumn, dbTxNowLiteral, dbType } from '@n8n/db';
import { BaseEntity, Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

// The migration has the same default. Without it on the entity, TypeORM inserts NULL on SQLite.
const DB_NOW = dbTxNowLiteral(dbType === 'postgresdb');

export type McpServerConnectionTarget = McpServerUrlTarget;

/** One AI client of one person on one URL of a server. */
@Entity({ name: 'mcp_server_connection' })
export class McpServerConnection extends BaseEntity {
	@PrimaryColumn('uuid')
	serverId: string;

	@Index()
	@PrimaryColumn('uuid')
	userId: string;

	@Index()
	@PrimaryColumn({ type: 'varchar' })
	oauthClientId: string;

	/** The server URL or the preview URL. One client can connect to both. */
	@PrimaryColumn({ type: 'varchar', length: 16, default: 'published' })
	target: McpServerConnectionTarget;

	@Column({ type: 'varchar', length: 255 })
	clientName: string;

	@DateTimeColumn({ precision: 3, default: () => DB_NOW })
	firstUsedAt: Date;

	@DateTimeColumn({ precision: 3, default: () => DB_NOW })
	lastUsedAt: Date;
}
