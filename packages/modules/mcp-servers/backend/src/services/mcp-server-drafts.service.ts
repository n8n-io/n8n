import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import type { McpServerVersion } from '../database/entities/mcp-server-version.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import {
	McpServerRepository,
	type McpServerRecord,
	type NewMcpServer,
} from '../database/repositories/mcp-server.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerVersionRepository } from '../database/repositories/mcp-server-version.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServersConfig } from '../mcp-servers.config';

/** The new draft that a save writes to. */
export type McpServerDraft = { serverId: string; versionId: string; ctx: OperationContext };

export type McpServerDraftSave = {
	/** The draft version id that the client last saw. A save refuses a draft that moved since. */
	seenDraftVersionId?: string;
	userId: string | null;
	/** Changes of the server fields. Fields that are left out keep the value of the old draft. */
	changes?: Partial<Pick<McpServerVersion, 'name' | 'slug' | 'description'>>;
};

export type McpServerDraftSaveResult<T> = {
	/** The server with the fields of the new draft. */
	server: McpServerRecord;
	/** The server before the save, with the fields of the old draft. */
	previous: McpServerRecord;
	/** Whether the save also published the new draft. */
	published: boolean;
	result: T;
};

/**
 * Every builder change goes through a save: n8n writes a new version with no number, copies the
 * tools of the old draft, applies the change, and moves the draft pointer. While the setting
 * `previewAndPublish` is off, each save also publishes, so the server URL serves every change at
 * once.
 */
@Service()
export class McpServerDraftsService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly versions: McpServerVersionRepository,
		private readonly tools: McpServerToolRepository,
		private readonly config: McpServersConfig,
		private readonly txRunner: TransactionRunner,
	) {}

	/** Whether each save also publishes. */
	get publishesEachSave(): boolean {
		return !this.config.previewAndPublish;
	}

	/** Writes the server and its first version. The version is published while the setting is off. */
	async create(row: NewMcpServer): Promise<McpServerRecord> {
		return await this.txRunner.run({}, async (ctx) => {
			const server = await this.servers.insert(row, ctx);
			await this.servers.reserveSlug(server.id, row.slug, ctx);
			const version = await this.versions.insert(
				{
					serverId: server.id,
					name: row.name,
					slug: row.slug,
					description: row.description,
					createdById: row.createdById,
				},
				ctx,
			);
			if (!(await this.servers.moveDraft(server.id, null, version.id, ctx))) {
				throw new McpServerNotFoundError();
			}
			if (this.publishesEachSave) await this.publish(server, version, row.createdById, ctx);
			return await this.read(server.projectId, server.id, ctx);
		});
	}

	/**
	 * Saves a change to the draft in one transaction. `apply` writes the change of the tools to the
	 * new draft. A save with a stale `seenDraftVersionId` answers 409.
	 */
	async save<T = undefined>(
		projectId: string,
		serverId: string,
		{ seenDraftVersionId, userId, changes = {} }: McpServerDraftSave,
		apply?: (draft: McpServerDraft) => Promise<T>,
	): Promise<McpServerDraftSaveResult<T>> {
		return await this.txRunner.run({}, async (ctx) => {
			const row = await this.servers.lockInProject(projectId, serverId, ctx);
			if (!row) throw new McpServerNotFoundError();
			const previous = await this.read(projectId, serverId, ctx);
			if (seenDraftVersionId !== undefined && seenDraftVersionId !== previous.draftVersionId) {
				throw new McpServerDraftChangedError();
			}

			const slug = changes.slug ?? previous.slug;
			if (slug !== previous.slug) await this.servers.reserveSlug(serverId, slug, ctx);
			const version = await this.versions.insert(
				{
					serverId,
					name: changes.name ?? previous.name,
					slug,
					description: changes.description ?? previous.description,
					createdById: userId,
				},
				ctx,
			);
			await this.tools.copyVersion(serverId, previous.draftVersionId, version.id, ctx);
			const result = apply
				? await apply({ serverId, versionId: version.id, ctx })
				: (undefined as T);
			// The fence: if another save moved the draft after the read, nothing changes.
			if (!(await this.servers.moveDraft(serverId, previous.draftVersionId, version.id, ctx))) {
				throw new McpServerDraftChangedError();
			}
			if (this.publishesEachSave) await this.publish(row, version, userId, ctx);
			return {
				server: await this.read(projectId, serverId, ctx),
				previous,
				published: this.publishesEachSave,
				result,
			};
		});
	}

	/** Gives the version the next number, points the server URL to it, and writes the event. */
	private async publish(
		server: Pick<McpServer, 'id'>,
		version: McpServerVersion,
		userId: string | null,
		ctx: OperationContext,
	): Promise<void> {
		await this.versions.assignNextNumber(server.id, version.id, ctx);
		await this.servers.setPublished(server.id, version, ctx);
		await this.versions.insertPublishEvent(
			{ serverId: server.id, versionId: version.id, event: 'published', userId },
			ctx,
		);
	}

	private async read(
		projectId: string,
		serverId: string,
		ctx: OperationContext,
	): Promise<McpServerRecord> {
		const record = await this.servers.findInProject(projectId, serverId, ctx);
		if (!record) throw new McpServerNotFoundError();
		return record;
	}
}
