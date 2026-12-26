import type { McpServerPreviewAccess } from '@n8n/api-types';
import { DateTimeColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/**
 * A custom MCP server of a project. The row holds the identity and two pointers. The name, the
 * slug, the description, and the tools live in `McpServerVersion`. A delete sets `deletedAt` and
 * keeps the slugs reserved. A project delete removes the server row, so its slugs are free again.
 */
@Entity({ name: 'mcp_server' })
export class McpServer extends WithTimestamps {
	@PrimaryColumn('uuid')
	id: string;

	@Index()
	@Column({ type: 'varchar', length: 36 })
	projectId: string;

	/**
	 * Mirror column: a copy of the published version (or else the draft), so the down migration
	 * has the value. n8n writes it but never reads it. A later migration drops it.
	 */
	@Column({ type: 'varchar', length: 128 })
	name: string;

	/**
	 * Mirror column, see `name`. Not unique: `mcp_server_reserved_slug` decides which server owns a
	 * slug.
	 */
	@Column({ type: 'varchar', length: 128 })
	slug: string;

	/** Mirror column, see `name`. */
	@Column({ type: 'text', default: '' })
	description: string;

	/** The version that the editor and the preview show. `null` only inside the insert transaction. */
	@Index()
	@Column({ type: 'uuid', nullable: true })
	draftVersionId: string | null;

	/** The version that the server URL serves. `null` when the server is not published. */
	@Index()
	@Column({ type: 'uuid', nullable: true })
	publishedVersionId: string | null;

	@Column({ type: 'varchar', length: 16, default: 'editors' })
	previewAccess: McpServerPreviewAccess;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	createdById: string | null;

	@DateTimeColumn({ precision: 3, nullable: true })
	deletedAt: Date | null;
}
