import { WithTimestampsAndStringId, type ExecutionDataStorageLocation } from '@n8n/db';
import { Column, Entity, Index } from '@n8n/typeorm';

/**
 * A file that a builder uploaded to a custom MCP server. The server serves its
 * files to AI clients. The database deletes the row with its project, but not
 * the stored content: the delete of a server, a project or a user deletes the
 * content (see the module AGENTS.md).
 */
@Entity({ name: 'knowledge_mcp_server_file' })
@Index(['mcpServerId', 'createdAt'])
@Index(['mcpServerId', 'name'], { unique: true })
export class KnowledgeMcpServerFile extends WithTimestampsAndStringId {
	/**
	 * The owning server. The database keeps the foreign key to `mcp_server`. The
	 * entity declares no relation, so this module does not depend on the
	 * mcp-servers module.
	 */
	@Column({ type: 'uuid' })
	mcpServerId: string;

	/** The project of the server. A server never moves, so the project delete finds its files here. */
	@Column({ type: 'varchar', length: 36 })
	projectId: string;

	// name/mimeType/fileSizeBytes keep the values of the upload. They differ from
	// the stored bytes for converted uploads (a PDF is stored as extracted text).
	@Column({ type: 'varchar', length: 255 })
	name: string;

	/** Where the bytes are: 'db' (the `binary_data` table), 'fs', 's3' or 'az'. */
	@Column({ type: 'varchar', length: 2, nullable: false, default: 'db' })
	storedAt: ExecutionDataStorageLocation;

	/** The key of the bytes in `storedAt`. */
	@Column({ type: 'text' })
	storageKey: string;

	@Column({ type: 'varchar', length: 255 })
	mimeType: string;

	@Column({ type: 'int' })
	fileSizeBytes: number;

	@Column({ type: 'uuid', nullable: true })
	createdById: string | null;
}
