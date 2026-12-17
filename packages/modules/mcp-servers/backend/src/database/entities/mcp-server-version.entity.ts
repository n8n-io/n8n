import type { McpServerEventDefinition } from '@n8n/api-types';
import { DateTimeColumn, dbTxNowLiteral, dbType } from '@n8n/db';
import { BaseEntity, Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

// The migration has the same default. Without it on the entity, TypeORM inserts NULL on SQLite.
const DB_NOW = dbTxNowLiteral(dbType === 'postgresdb');

/**
 * One state of a server: its name, URL slug, description, events, and tools. Each save writes a
 * new version. The draft is the newest version with no number. A publish gives the draft the
 * next number. A row never changes after the insert, except `number` and the label.
 */
@Entity({ name: 'mcp_server_version' })
@Index(['serverId', 'number'], { unique: true })
export class McpServerVersion extends BaseEntity {
	@PrimaryColumn('uuid')
	id: string;

	@Column({ type: 'uuid' })
	serverId: string;

	/** 1, 2, 3 for a published version. `null` for a saved version. */
	@Column({ type: 'int', nullable: true })
	// eslint-disable-next-line id-denylist -- the version number of the spec
	number: number | null;

	@Column({ type: 'varchar', length: 128 })
	name: string;

	@Index()
	@Column({ type: 'varchar', length: 128 })
	slug: string;

	@Column({ type: 'text', default: '' })
	description: string;

	@Column({ type: 'simple-json', nullable: true })
	events: McpServerEventDefinition[] | null;

	@Column({ type: 'varchar', length: 128, nullable: true })
	labelName: string | null;

	@Column({ type: 'text', nullable: true })
	labelDescription: string | null;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	createdById: string | null;

	@DateTimeColumn({ precision: 3, default: () => DB_NOW })
	createdAt: Date;
}
