import { AsyncLocalStorage } from 'node:async_hooks';

import type { McpServerApp } from '@n8n/api-types';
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
import { McpServerUrlChangedError } from '../errors/mcp-server-url-changed.error';
import { renameAppTools } from '../utils/mcp-server-app-runtime';

/** The new draft that a save writes to, and the server as the locked read saw it. */
export type McpServerDraft = {
	serverId: string;
	versionId: string;
	slug: string;
	previous: McpServerRecord;
	ctx: OperationContext;
};

type DraftSource = Pick<McpServerRecord, 'name' | 'slug' | 'description' | 'apps' | 'versionId'>;

export type McpServerDraftSave = {
	/** The draft version id that the client last saw. A save refuses a draft that moved since. */
	seenDraftVersionId?: string;
	/** The slug that the client last saw. A save refuses a draft whose slug changed since. */
	expectedSlug?: string;
	userId: string | null;
	/** Start from the published version instead of the current draft. */
	revert?: boolean;
	/** Restore the fields and tools of this version instead of copying the current draft. */
	restoreVersionId?: string;
	/** Changes of the server fields. Fields that are left out keep the value of the old draft. */
	changes?: Partial<Pick<McpServerVersion, 'name' | 'slug' | 'description'>> & {
		apps?: McpServerApp[];
	};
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
	prepare: (ctx: OperationContext) => Promise<unknown[]>;
};

export type McpServerDraftPublishResult<T> = {
	/** The server with the fields of the published version, which is also the draft. */
	server: McpServerRecord;
	/** The previous live version, including after an unpublish. `null` for the first publish. */
	previous: McpServerVersion | null;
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
	/** The draft that the last save of the current `capture` wrote. */
	private readonly savedDrafts = new AsyncLocalStorage<{ draftVersionId?: string }>();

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
	 * Runs `fn` and returns the draft version id of the last save that `fn` committed. Each write
	 * route returns that id, so the client can send it with its next save. `undefined` when `fn`
	 * saved nothing.
	 */
	async capture<T>(fn: () => Promise<T>): Promise<{ result: T; draftVersionId?: string }> {
		const store: { draftVersionId?: string } = {};
		const result = await this.savedDrafts.run(store, fn);
		return { result, draftVersionId: store.draftVersionId };
	}

	/**
	 * Saves a change to the draft in one transaction. `apply` writes the change of the tools to the
	 * new draft. A save with a stale `seenDraftVersionId` answers 409.
	 */
	async save<T = undefined>(
		projectId: string,
		serverId: string,
		{
			seenDraftVersionId,
			expectedSlug,
			userId,
			changes = {},
			revert,
			restoreVersionId,
		}: McpServerDraftSave,
		apply?: (draft: McpServerDraft) => Promise<T>,
	): Promise<McpServerDraftSaveResult<T>> {
		const saved = await this.txRunner.run({}, async (ctx) => {
			const row = await this.servers.lockInProject(projectId, serverId, ctx);
			if (!row) throw new McpServerNotFoundError();
			const previous = await this.read(projectId, serverId, ctx);
			if (seenDraftVersionId !== undefined && seenDraftVersionId !== previous.draftVersionId) {
				throw new McpServerDraftChangedError();
			}
			if (expectedSlug !== undefined && expectedSlug !== previous.slug) {
				throw new McpServerUrlChangedError();
			}

			const source = await this.saveSource(projectId, serverId, previous, ctx, {
				revert,
				restoreVersionId,
			});
			const slug = changes.slug ?? source.slug;
			if (slug !== previous.slug) await this.servers.reserveSlug(serverId, slug, ctx);
			const version = await this.copyVersion(serverId, source, userId, ctx, changes);
			const result = apply
				? await apply({ serverId, versionId: version.id, slug, previous, ctx })
				: (undefined as T);
			if (apply) await this.followToolNames(version, source.versionId, ctx);
			// The fence: if another save moved the draft after the read, nothing changes.
			if (!(await this.servers.moveDraft(serverId, previous.draftVersionId, version.id, ctx))) {
				throw new McpServerDraftChangedError();
			}
			return { server: await this.read(projectId, serverId, ctx), previous, result };
		});
		// Only after the commit: a rolled back save leaves the draft where it was.
		const store = this.savedDrafts.getStore();
		if (store) store.draftVersionId = saved.server.draftVersionId;
		return saved;
	}

	/** An app names the tools that it calls, so a new tool name also goes into the apps. */
	private async followToolNames(
		{ id, apps }: McpServerVersion,
		sourceVersionId: string,
		ctx: OperationContext,
	) {
		if (!apps?.length) return;
		const renamed = renameAppTools(
			apps,
			await this.tools.listByVersion(sourceVersionId, ctx),
			await this.tools.listByVersion(id, ctx),
		);
		if (renamed !== apps) await this.versions.setApps(id, renamed, ctx);
	}

	/** Picks the version that a save copies: the published version, a restored version, or the draft. */
	private async saveSource(
		projectId: string,
		serverId: string,
		previous: McpServerRecord,
		ctx: OperationContext,
		{ revert, restoreVersionId }: Pick<McpServerDraftSave, 'revert' | 'restoreVersionId'>,
	): Promise<DraftSource> {
		if (revert) {
			const published = await this.servers.findPublishedInProject(projectId, serverId, ctx);
			if (!published) throw new BadRequestError('This server is not published yet.');
			if (!previous.hasPendingChanges) {
				throw new BadRequestError('The draft has no changes to revert.');
			}
			return published;
		}
		if (restoreVersionId) {
			const restored = await this.versions.findInServer(serverId, restoreVersionId, ctx);
			if (!restored) throw new McpServerNotFoundError();
			return { ...restored, versionId: restored.id };
		}
		return previous;
	}

	private async copyVersion(
		serverId: string,
		source: DraftSource,
		userId: string | null,
		ctx: OperationContext,
		changes: McpServerDraftSave['changes'] = {},
	) {
		const version = await this.versions.insert(
			{
				serverId,
				name: changes.name ?? source.name,
				slug: changes.slug ?? source.slug,
				description: changes.description ?? source.description,
				apps: changes.apps ?? source.apps ?? null,
				createdById: userId,
			},
			ctx,
		);
		await this.tools.copyVersion(serverId, source.versionId, version.id, ctx);
		return version;
	}

	async unpublish(projectId: string, serverId: string, userId: string) {
		return await this.txRunner.run({}, async (ctx) => {
			const row = await this.servers.lockInProject(projectId, serverId, ctx);
			if (!row) throw new McpServerNotFoundError();
			const published = row.publishedVersionId
				? await this.versions.findInServer(serverId, row.publishedVersionId, ctx)
				: null;
			if (!published || published.number === null) {
				throw new BadRequestError('This server is not published yet.');
			}
			await this.servers.clearPublished(serverId, ctx);
			await this.versions.insertPublishEvent(
				{ serverId, versionId: published.id, event: 'unpublished', userId },
				ctx,
			);
			return {
				server: await this.read(projectId, serverId, ctx),
				versionNumber: published.number,
			};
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
			previous: McpServerVersion | null;
			ctx: OperationContext;
		}) => Promise<T>,
	): Promise<McpServerDraftPublishResult<T>> {
		return await this.txRunner.run({}, async (ctx) => {
			// The lock makes parallel publishes on many mains wait, and the check then refuses them.
			const row = await this.servers.lockInProject(projectId, serverId, ctx);
			if (!row) throw new McpServerNotFoundError();
			if (row.draftVersionId !== seenDraftVersionId) throw new McpServerDraftChangedError();
			const draft = await this.read(projectId, serverId, ctx);
			if (!draft.hasPendingChanges) {
				throw new BadRequestError('The draft has no changes to publish.');
			}
			// Republish an unchanged server as a new version. Keep the old number and label intact.
			const version =
				draft.versionNumber === null
					? { ...draft, id: draft.versionId }
					: await this.copyVersion(serverId, draft, userId, ctx);
			if (
				version.id !== seenDraftVersionId &&
				!(await this.servers.moveDraft(serverId, seenDraftVersionId, version.id, ctx))
			) {
				throw new McpServerDraftChangedError();
			}
			const previous = await this.versions.lastPublished(serverId, ctx);
			const dependencies = await prepare(ctx);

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
