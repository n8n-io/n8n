import type { McpServerAppEvent, McpServerToolCallStatus, McpServerToolKind } from '@n8n/api-types';
import { DateTimeColumn, dbTxNowLiteral, dbType } from '@n8n/db';
import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from '@n8n/typeorm';

// The migration has the same default. Without it on the entity, TypeORM inserts NULL on SQLite.
const DB_NOW = dbTxNowLiteral(dbType === 'postgresdb');

/** One tool call made by an AI client through a custom MCP server. */
@Entity({ name: 'mcp_server_tool_call' })
@Index(['serverId', 'startedAt', 'id'])
@Index(['startedAt'])
@Index(['serverId', 'durationMs', 'id'])
@Index(['serverId', 'toolName', 'id'])
@Index(['serverId', 'status', 'id'])
@Index(['serverId', 'isPreview', 'id'])
export class McpServerToolCall extends BaseEntity {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'uuid' })
	serverId: string;

	/** The version that answered. `null` for calls before versions existed. */
	@Index()
	@Column({ type: 'uuid', nullable: true })
	versionId: string | null;

	/** Whether the call came through the preview URL. */
	@Column({ type: 'boolean', default: false })
	isPreview: boolean;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	toolId: string | null;

	@Column({ type: 'varchar', length: 64 })
	toolName: string;

	@Column({ type: 'varchar', length: 16 })
	toolKind: McpServerToolKind;

	@Column({ type: 'varchar', length: 36, nullable: true })
	targetId: string | null;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	userId: string | null;

	@Index()
	@Column({ type: 'varchar', nullable: true })
	oauthClientId: string | null;

	@Column({ type: 'varchar', length: 255 })
	clientName: string;

	@Column({ type: 'varchar', length: 16 })
	status: McpServerToolCallStatus;

	@Column({ type: 'int' })
	durationMs: number;

	@Column({ type: 'varchar', length: 36, nullable: true })
	executionId: string | null;

	@Column({ type: 'text', nullable: true })
	errorMessage: string | null;

	/** `null` for a call that has no link to an app. */
	@Column({ type: 'varchar', length: 16, nullable: true })
	appEvent: McpServerAppEvent | null;

	@DateTimeColumn({ precision: 3, default: () => DB_NOW })
	startedAt: Date;
}
