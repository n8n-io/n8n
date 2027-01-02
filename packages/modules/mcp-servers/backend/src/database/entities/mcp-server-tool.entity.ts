import type { McpServerToolDraftSource, McpServerToolKind } from '@n8n/api-types';
import { JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/**
 * One tool of a server version. Each version has its own rows. A save copies the rows of the old
 * draft with new ids and the same `key`. `targetId` has no foreign key, because its table depends
 * on `kind`.
 */
@Entity({ name: 'mcp_server_tool' })
@Index(['versionId', 'toolName'], { unique: true })
@Index(['kind', 'targetId'])
export class McpServerTool extends WithTimestamps {
	/** The id of this row. Only the call log uses it. The API calls the `key` the tool id. */
	@PrimaryColumn('uuid')
	id: string;

	@Index()
	@Column({ type: 'uuid' })
	serverId: string;

	@Column({ type: 'uuid' })
	versionId: string;

	/** The same in every version of the server, so a changed tool is not a removed and an added one. */
	@Column({ type: 'uuid' })
	key: string;

	@Column({ type: 'varchar', length: 16 })
	kind: McpServerToolKind;

	@Column({ type: 'varchar', length: 36, nullable: true })
	targetId: string | null;

	@Column({ type: 'varchar', length: 64 })
	toolName: string;

	@Column({ type: 'text', default: '' })
	description: string;

	@Column({ type: 'varchar', length: 16, default: 'defaults' })
	draftSource: McpServerToolDraftSource;

	/**
	 * Settings of the tool. For a workflow tool: `{ inputs: { [inputName]: { mode?: 'ai', description, required } | { mode: 'fixed', value } } }`,
	 * the settings of its trigger inputs (`mode` defaults to `'ai'` for older rows). `null` when
	 * the builder set nothing. Code reads it with `readInputSettings`, because the column can hold
	 * any JSON.
	 */
	@JsonColumn({ nullable: true })
	toolData: Record<string, unknown> | null;

	@Column({ type: 'int', default: 0 })
	position: number;
}
