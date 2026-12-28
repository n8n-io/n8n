import {
	mcpServerSchema,
	type CreateMcpServerDto,
	type McpServerListItem,
	type McpServerResponse,
	type McpServerSlugAvailability,
	type McpServerUsage,
	type McpServerUsageKind,
	type PublishMcpServerDto,
	type UpdateMcpServerDto,
} from '@n8n/api-types';
import { EventService, ProjectScopeService } from '@n8n/backend-services';
import { McpObservability } from '@n8n/backend-services/observability';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError, UnexpectedError } from '@n8n/errors';

import { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import {
	McpServerRepository,
	type McpServerProject,
	type McpServerRecord,
} from '../database/repositories/mcp-server.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerUrlChangedError } from '../errors/mcp-server-url-changed.error';
import { McpServerFilePort } from '../ports/file.port';
import { RefreshTokenPort } from '../ports/refresh-token.port';
import { classifyMcpServerBuilderError } from '../utils/mcp-server-builder-error';
import type {
	McpServerActor,
	McpServerBuilderAction,
	McpServerUpdatedField,
} from '../utils/mcp-server-events';
import { McpServerDraftsService, type McpServerDraft } from './mcp-server-drafts.service';
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';
import { McpServerPublishService } from './mcp-server-publish.service';
import { McpServerToolsService } from './mcp-server-tools.service';

function toResponse(server: McpServerRecord, project: McpServerProject): McpServerResponse {
	return {
		id: server.id,
		projectId: server.projectId,
		project,
		name: server.name,
		slug: server.slug,
		publishedSlug: server.publishedSlug,
		description: server.description,
		draftVersionId: server.draftVersionId,
		publishState: {
			status: server.publishedVersionId === null ? 'unpublished' : 'published',
			hasPendingChanges: server.hasPendingChanges,
			publishedVersionNumber: server.publishedVersionNumber,
			draftVersionId: server.draftVersionId,
		},
		createdAt: server.createdAt.toISOString(),
		updatedAt: server.updatedAt.toISOString(),
	};
}

/**
 * The builder actions on servers. The REST controllers check the project scopes, and later the
 * Assistant tool calls the same methods.
 */
@Service()
export class McpServersService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly tools: McpServerToolRepository,
		private readonly connections: McpServerConnectionRepository,
		private readonly projectScopeService: ProjectScopeService,
		private readonly events: EventService,
		private readonly resources: McpServerProtectedResource,
		private readonly refreshTokens: RefreshTokenPort,
		private readonly drafts: McpServerDraftsService,
		private readonly publishing: McpServerPublishService,
		private readonly files: McpServerFilePort,
		private readonly toolsService: McpServerToolsService,
		private readonly observability: McpObservability,
	) {}

	async create(
		projectId: string,
		dto: CreateMcpServerDto,
		actor: McpServerActor,
	): Promise<McpServerResponse> {
		const created = await this.trackBuilderAction('create_server', actor, {}, async () => {
			if (!(await this.servers.projectExists(projectId))) {
				throw new NotFoundError('Project not found');
			}
			const server = await this.drafts.create({
				projectId,
				name: dto.name,
				slug: dto.slug,
				description: dto.description,
				createdById: actor.userId,
			});
			// A slug is free again after its project is deleted. Grants for the old server must not
			// reach the new one.
			for (const url of [this.resources.serverUrl(server), this.resources.previewUrl(server)]) {
				await this.refreshTokens.deleteForResource(url);
			}
			this.events.emit('mcp-server-created', { ...actor, serverId: server.id, projectId });
			return server;
		});
		// The server is saved. A failed read of the response is not a failed builder action.
		return await this.withProject(created);
	}

	async list(projectId: string, user: User): Promise<McpServerListItem[]> {
		if (!(await this.servers.projectExists(projectId))) {
			throw new NotFoundError('Project not found');
		}
		const canRead = await this.projectScopeService.hasScopes(user, projectId, ['mcpServer:read']);
		return await this.toListItems(await this.servers.listInProjects([projectId]), () => canRead);
	}

	/** The servers of each project in which the user has the scope `mcpServer:list`. */
	async listForUser(user: User): Promise<McpServerListItem[]> {
		const [projectIds, readableProjectIds] = await Promise.all([
			this.projectScopeService.getProjectIds(user, ['mcpServer:list']),
			this.projectScopeService.getProjectIds(user, ['mcpServer:read']),
		]);
		// `null` means a global scope: the user can read the servers of every project.
		const readable = readableProjectIds === null ? null : new Set(readableProjectIds);
		return await this.toListItems(
			await this.servers.listInProjects(projectIds),
			(projectId) => readable === null || readable.has(projectId),
		);
	}

	/**
	 * The servers whose draft or published version uses the workflow, agent, or skill. It names the
	 * servers that `user` can read. It counts the others only for a user who can archive or delete
	 * the resource: the person who sees the warning before that action. For all other users the
	 * count stays 0.
	 */
	async listUsing(user: User, kind: McpServerUsageKind, targetId: string): Promise<McpServerUsage> {
		const servers = await this.servers.listUsing(kind, targetId);
		if (servers.length === 0) return { servers: [], hiddenCount: 0 };
		const readableProjectIds = await this.projectScopeService.getProjectIds(user, [
			'mcpServer:read',
		]);
		// `null` means a global scope: the user can read the servers of every project.
		const readable = readableProjectIds === null ? null : new Set(readableProjectIds);
		const visible = servers.filter((server) => readable === null || readable.has(server.projectId));
		const hidden = servers.length - visible.length;
		const canCount = hidden > 0 && (await this.toolsService.canDeleteTarget(user, kind, targetId));
		return {
			servers: visible.map(({ id, name, projectId }) => ({ id, name, projectId })),
			hiddenCount: canCount ? hidden : 0,
		};
	}

	async get(projectId: string, serverId: string): Promise<McpServerResponse> {
		return await this.withProject(await this.find(projectId, serverId));
	}

	/** The Assistant and n8n MCP need the same draft review and connection URLs. */
	async getWithChangeset(projectId: string, serverId: string) {
		// A save can change the draft between the two reads. Retry the pair once.
		for (let attempt = 0; attempt < 2; attempt++) {
			const [server, changeset] = await Promise.all([
				this.get(projectId, serverId),
				this.publishing.changeset(projectId, serverId),
			]);
			if (server.draftVersionId !== changeset.draftVersionId) continue;
			return {
				...server,
				serverUrl: this.resources.serverUrl({ slug: server.publishedSlug ?? server.slug }),
				previewUrl: this.resources.previewUrl(server),
				changeset,
			};
		}
		throw new McpServerDraftChangedError();
	}

	/** Publishes the draft that the dialog showed. See `McpServerPublishService.publish`. */
	async publish(
		projectId: string,
		serverId: string,
		dto: PublishMcpServerDto,
		actor: McpServerActor,
	): Promise<McpServerResponse> {
		const published = await this.trackBuilderAction(
			'publish_server',
			actor,
			{ serverId },
			async () => await this.publishing.publish(projectId, serverId, dto, actor),
		);
		// The version is live. A failed read of the response is not a failed builder action.
		return await this.withProject(published);
	}

	async unpublish(
		projectId: string,
		serverId: string,
		actor: McpServerActor,
	): Promise<McpServerResponse> {
		const unpublished = await this.trackBuilderAction(
			'unpublish_server',
			actor,
			{ serverId },
			async () => {
				if (!this.isServerId(serverId)) throw new McpServerNotFoundError();
				const { server, versionNumber } = await this.drafts.unpublish(
					projectId,
					serverId,
					actor.userId,
				);
				this.events.emit('mcp-server-unpublished', {
					...actor,
					serverId,
					projectId,
					versionNumber,
				});
				return server;
			},
		);
		return await this.withProject(unpublished);
	}

	async revert(
		projectId: string,
		serverId: string,
		user: User,
		seenDraftVersionId?: string,
	): Promise<McpServerResponse> {
		if (!this.isServerId(serverId)) throw new McpServerNotFoundError();
		const current = await this.servers.findInProject(projectId, serverId);
		if (!current) throw new McpServerNotFoundError();
		const draftVersionId = seenDraftVersionId ?? current.draftVersionId;
		if (current.publishedVersionId) {
			// A revert can bring back agents that the draft removed.
			await this.toolsService.assertCanRestoreAgents(user, {
				projectId,
				serverId,
				versionId: current.publishedVersionId,
				draftVersionId,
			});
		}
		const { server } = await this.drafts.save(
			projectId,
			serverId,
			{ userId: user.id, seenDraftVersionId: draftVersionId, revert: true },
			this.onDraftSlugChange,
		);
		return await this.withProject(server);
	}

	async restoreVersion(
		projectId: string,
		serverId: string,
		versionId: string,
		draftVersionId: string,
		user: User,
	): Promise<McpServerResponse> {
		if (
			!this.isServerId(serverId) ||
			!mcpServerSchema.shape.draftVersionId.safeParse(versionId).success
		) {
			throw new McpServerNotFoundError();
		}
		await this.toolsService.assertCanRestoreAgents(user, {
			projectId,
			serverId,
			versionId,
			draftVersionId,
		});
		const { server } = await this.drafts.save(
			projectId,
			serverId,
			{ userId: user.id, seenDraftVersionId: draftVersionId, restoreVersionId: versionId },
			this.onDraftSlugChange,
		);
		return await this.withProject(server);
	}

	async update(
		projectId: string,
		serverId: string,
		dto: UpdateMcpServerDto,
		actor: McpServerActor,
	): Promise<McpServerResponse> {
		const action: McpServerBuilderAction = dto.slug !== undefined ? 'change_url' : 'update_server';
		const updated = await this.trackBuilderAction(action, actor, { serverId }, async () => {
			if (dto.name === undefined && dto.description === undefined && dto.slug === undefined) {
				throw new BadRequestError('Give a name, a description, or a URL to change.');
			}
			if (dto.expectedSlug !== undefined && dto.slug === undefined) {
				throw new BadRequestError('Send expectedSlug only when changing the URL.');
			}
			if (!this.isServerId(serverId)) throw new McpServerNotFoundError();

			const { slug, expectedSlug, draftVersionId, name, description } = dto;
			const current = await this.find(projectId, serverId);
			// The save checks both again under the lock. These checks only stop a stale no-op.
			if (expectedSlug !== undefined && expectedSlug !== current.slug) {
				throw new McpServerUrlChangedError();
			}
			if (draftVersionId !== undefined && draftVersionId !== current.draftVersionId) {
				throw new McpServerDraftChangedError();
			}
			// A field with its current value is no change, so a save with only such fields writes nothing.
			const slugChanged = slug !== undefined && slug !== current.slug;
			const nameChanged = name !== undefined && name !== current.name;
			const descriptionChanged = description !== undefined && description !== current.description;
			const updatedFields: McpServerUpdatedField[] = [
				...(nameChanged ? (['name'] as const) : []),
				...(descriptionChanged ? (['description'] as const) : []),
			];
			if (!slugChanged && updatedFields.length === 0) return current;

			// A URL change goes to the draft. The publish moves the server URL and ends the connections.
			const { server } = await this.drafts.save(
				projectId,
				serverId,
				{
					seenDraftVersionId: draftVersionId,
					expectedSlug,
					userId: actor.userId,
					changes: {
						...(nameChanged && { name }),
						...(descriptionChanged && { description }),
						...(slugChanged && { slug }),
					},
				},
				this.onDraftSlugChange,
			);

			if (updatedFields.length > 0) {
				this.events.emit('mcp-server-updated', {
					...actor,
					serverId: server.id,
					fields: updatedFields,
				});
			}

			return server;
		});
		// The change is saved. A failed read of the response is not a failed builder action.
		return await this.withProject(updated);
	}

	/** Also deletes the refresh tokens of the server at once, so no client keeps a way back in. */
	async delete(projectId: string, serverId: string, actor: McpServerActor): Promise<void> {
		await this.trackBuilderAction('delete_server', actor, { serverId }, async () => {
			const server = await this.find(projectId, serverId);
			// Count before the delete, so a failed count does not report a deleted server as failed.
			const toolCounts = await this.tools.countByVersions([server.versionId]);
			// The tokens go first. If their delete fails, the server stays and a retry works.
			for (const url of await this.resources.urlsOf(server)) {
				await this.refreshTokens.deleteForResource(url);
			}
			if (!(await this.servers.softDelete(projectId, server.id))) {
				throw new McpServerNotFoundError();
			}
			// The soft delete keeps the server row, so no cascade deletes the files.
			await this.files.deleteAll({ projectId, serverId: server.id });
			const serverAgeSeconds =
				server.createdAt instanceof Date
					? Math.max(0, Math.floor((Date.now() - server.createdAt.getTime()) / 1000))
					: 0;
			this.events.emit('mcp-server-deleted', {
				...actor,
				serverId,
				projectId,
				serverAgeSeconds,
				toolCount: toolCounts?.get(server.versionId) ?? 0,
			});
		});
	}

	/**
	 * Slugs are unique on the instance, so the check looks at the servers of all projects. With
	 * `server`, a slug that this server reserved earlier is available to it again.
	 */
	async slugAvailability(
		slug: string,
		server?: { projectId: string; serverId: string },
	): Promise<McpServerSlugAvailability> {
		const owner = server ? await this.find(server.projectId, server.serverId) : undefined;
		const status = await this.servers.slugStatus(slug, owner?.id);
		return status === 'free'
			? { available: true, reason: null }
			: { available: false, reason: status };
	}

	/** The test URL moves with the draft. Production connections stay until publish. */
	private readonly onDraftSlugChange = async (draft: McpServerDraft) => {
		const { serverId, previous, slug, ctx } = draft;
		if (slug === previous.slug) return;
		await this.connections.deleteForServer(serverId, ctx, 'preview');
		await this.refreshTokens.deleteForResource(this.resources.previewUrl(previous), ctx);
		await this.refreshTokens.deleteForResource(this.resources.previewUrl({ slug }), ctx);
	};

	/** Counts the action, and also sends the telemetry event of a failed one. */
	private async trackBuilderAction<T>(
		action: McpServerBuilderAction,
		actor: McpServerActor,
		meta: { serverId?: string },
		fn: () => Promise<T>,
	): Promise<T> {
		try {
			const result = await fn();
			this.observability.recordBuilderAction({ action, source: actor.source });
			return result;
		} catch (error) {
			const { errorReason, errorName } = classifyMcpServerBuilderError(error);
			this.observability.recordBuilderAction({ action, source: actor.source, errorReason });
			this.events.emit('mcp-server-builder-action-failed', {
				...actor,
				action,
				errorReason,
				errorName,
				// The id comes from the request path. Send only a valid id, never other text.
				...(meta.serverId !== undefined &&
					this.isServerId(meta.serverId) && { serverId: meta.serverId }),
			});
			throw error;
		}
	}

	async find(projectId: string, serverId: string): Promise<McpServerRecord> {
		const server = this.isServerId(serverId)
			? await this.servers.findInProject(projectId, serverId)
			: null;
		if (!server) throw new McpServerNotFoundError();
		return server;
	}

	// An id that is not a UUID cannot exist, and Postgres refuses it in a uuid column.
	private isServerId(serverId: string) {
		return mcpServerSchema.shape.id.safeParse(serverId).success;
	}

	private async withProject(server: McpServerRecord): Promise<McpServerResponse> {
		const [response] = await this.toResponses([server]);
		// A server row always has its project row: a project delete also deletes its servers.
		if (!response)
			throw new UnexpectedError('MCP server has no project', { extra: { serverId: server.id } });
		return response;
	}

	private async toResponses(servers: McpServerRecord[]): Promise<McpServerResponse[]> {
		const rows = await this.servers.withProjects(servers);
		return rows.map(({ server, project }) => toResponse(server, project));
	}

	/**
	 * The counts need `mcpServer:read`, as on the detail route. A custom role can grant
	 * `mcpServer:list` without it: such a user gets `null` for every count. The list sends counts
	 * only. The card loads the items from the detail route when the person opens the pill.
	 */
	private async toListItems(
		servers: McpServerRecord[],
		canRead: (projectId: string) => boolean,
	): Promise<McpServerListItem[]> {
		if (servers.length === 0) return [];
		const readableServers = servers.filter((server) => canRead(server.projectId));
		const readableIds = readableServers.map((server) => server.id);
		const [rows, toolCounts, fileCounts, connectionCounts] = await Promise.all([
			this.servers.withProjects(servers),
			this.tools.countByVersions(readableServers.map((server) => server.versionId)),
			this.files.countByServers(readableIds),
			this.connections.countActiveByServers(readableIds),
		]);
		return rows.map(({ server, project }) => {
			const readable = canRead(server.projectId);
			return {
				...toResponse(server, project),
				toolCount: readable ? (toolCounts.get(server.versionId) ?? 0) : null,
				fileCount: readable ? (fileCounts.get(server.id) ?? 0) : null,
				connectionCount: readable ? (connectionCounts.get(server.id) ?? 0) : null,
			};
		});
	}
}
