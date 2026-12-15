import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import type { McpServerVersion } from '../database/entities/mcp-server-version.entity';
import type { McpServerVersionLabel } from '../database/repositories/mcp-server-version.repository';
import {
	McpServerRepository,
	type McpServerRecord,
	type NewMcpServer,
} from '../database/repositories/mcp-server.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerVersionRepository } from '../database/repositories/mcp-server-version.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';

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
	result: T;
};

export type McpServerDraftPublish = {
	/** The draft version that the publish dialog showed. A publish refuses a draft that moved since. */
	seenDraftVersionId: string;
	userId: string | null;
	label: McpServerVersionLabel;
	/**
	 * Runs after the lock and the draft check, before the publish. It throws to stop the publish,
	 * and returns the workflow, agent, and skill versions that are live, for the publish event.
	 */
	prepare: () => Promise<unknown[]>;
};

export type McpServerDraftPublishResult<T> = {
	/** The server with the fields of the published version, which is also the draft. */
	server: McpServerRecord;
	/** The server with the fields of the version that was published before, or `null`. */
	previous: McpServerRecord | null;
	versionNumber: number;
	result: T;
};

/**
 * Every builder change goes through a save: n8n writes a new version with no number, copies the
 * tools of the old draft, applies the change, and moves the draft pointer. The server URL keeps
 * the published version until a publish gives the draft the next number.
 */
@Service()
export class McpServerDraftsService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly versions: McpServerVersionRepository,
		private readonly tools: McpServerToolRepository,
		private readonly txRunner: TransactionRunner,
	) {}

	/** Writes the server and its first version as the draft. The server is not published. */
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
			return { server: await this.read(projectId, serverId, ctx), previous, result };
		});
	}

	/**
	 * Publishes the draft in one transaction: gives it the next number and the label, points the
	 * server URL to it, and writes the event `published`. A publish with a stale
	 * `seenDraftVersionId` answers 409. `onPublished` runs in the same transaction, after the publish.
	 */
	async publish<T = undefined>(
		projectId: string,
		serverId: string,
		{ seenDraftVersionId, userId, label, prepare }: McpServerDraftPublish,
		onPublished?: (published: {
			server: McpServerRecord;
			previous: McpServerRecord | null;
			ctx: OperationContext;
		}) => Promise<T>,
	): Promise<McpServerDraftPublishResult<T>> {
		return await this.txRunner.run({}, async (ctx) => {
			// The lock makes parallel publishes on many mains wait, and the check then refuses them.
			const row = await this.servers.lockInProject(projectId, serverId, ctx);
			if (!row) throw new McpServerNotFoundError();
			if (row.draftVersionId !== seenDraftVersionId) throw new McpServerDraftChangedError();
			const version = await this.versions.findInServer(serverId, seenDraftVersionId, ctx);
			if (!version) throw new McpServerNotFoundError();
			if (version.number !== null) {
				throw new BadRequestError('The draft has no changes to publish.');
			}
			const previous = await this.servers.findPublishedInProject(projectId, serverId, ctx);
			const dependencies = await prepare();

			const versionNumber = await this.versions.assignNextNumber(serverId, version.id, ctx);
			await this.versions.setLabel(serverId, version.id, label, ctx);
			await this.servers.setPublished(serverId, version, ctx);
			await this.versions.insertPublishEvent(
				{ serverId, versionId: version.id, event: 'published', userId, dependencies },
				ctx,
			);
			const server = await this.read(projectId, serverId, ctx);
			const result = onPublished ? await onPublished({ server, previous, ctx }) : (undefined as T);
			return { server, previous, versionNumber, result };
		});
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
