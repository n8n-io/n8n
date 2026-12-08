import {
	mcpServerSchema,
	type CreateMcpServerDto,
	type McpServerListItem,
	type McpServerResponse,
	type McpServerSlugAvailability,
	type UpdateMcpServerDto,
	type McpServerConnectorApp,
} from '@n8n/api-types';
import { EventService, ProjectScopeService } from '@n8n/backend-services';
import { TransactionRunner, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError, UnexpectedError } from '@n8n/errors';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import {
	McpServerRepository,
	type McpServerProject,
} from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { RefreshTokenPort } from '../ports/refresh-token.port';
import { classifyMcpServerBuilderError } from '../utils/mcp-server-builder-error';
import { readConnector } from '../utils/mcp-server-connector';
import type {
	McpServerActor,
	McpServerBuilderAction,
	McpServerUpdatedField,
} from '../utils/mcp-server-events';
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';

function toResponse(server: McpServer, project: McpServerProject): McpServerResponse {
	return {
		id: server.id,
		projectId: server.projectId,
		project,
		name: server.name,
		slug: server.slug,
		description: server.description,
		createdAt: server.createdAt.toISOString(),
		updatedAt: server.updatedAt.toISOString(),
	};
}

/**
 * The builder actions on servers. The REST controllers check the project scopes, and later the
 * Assistant tool calls the same methods.
 */
/**
 * The apps of the connectors of each server, for the icons of its card. A registry app shows
 * once, also with several connectors. A connector added by URL shows by its title or its name.
 */
function toConnectorApps(
	rows: Array<Pick<McpServerTool, 'serverId' | 'toolName' | 'toolData'>>,
): Map<string, McpServerConnectorApp[]> {
	const apps = new Map<string, McpServerConnectorApp[]>();
	for (const row of rows) {
		const connector = readConnector(row.toolData);
		if (!connector) continue;
		const list = apps.get(row.serverId) ?? [];
		const nodeTypeName = connector.metadata?.nodeTypeName;
		if (nodeTypeName && list.some((app) => app.nodeTypeName === nodeTypeName)) continue;
		list.push({
			...(nodeTypeName && { nodeTypeName }),
			title: connector.metadata?.title ?? connector.name,
		});
		apps.set(row.serverId, list);
	}
	return apps;
}

@Service()
export class McpServersService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly tools: McpServerToolRepository,
		private readonly connections: McpServerConnectionRepository,
		private readonly blocks: McpServerBlockRepository,
		private readonly projectScopeService: ProjectScopeService,
		private readonly events: EventService,
		private readonly resources: McpServerProtectedResource,
		private readonly refreshTokens: RefreshTokenPort,
		private readonly txRunner: TransactionRunner,
	) {}

	async create(
		projectId: string,
		dto: CreateMcpServerDto,
		actor: McpServerActor,
	): Promise<McpServerResponse> {
		const created = await this.withFailureEvent('create_server', actor, {}, async () => {
			if (!(await this.servers.projectExists(projectId))) {
				throw new NotFoundError('Project not found');
			}
			const server = await this.servers.create({
				projectId,
				name: dto.name,
				slug: dto.slug,
				description: dto.description,
				createdById: actor.userId,
			});
			// A slug is free again after its project is deleted. Grants for the old server must not
			// reach the new one.
			await this.refreshTokens.deleteForResource(this.resources.serverUrl(server));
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

	async get(projectId: string, serverId: string): Promise<McpServerResponse> {
		return await this.withProject(await this.find(projectId, serverId));
	}

	async update(
		projectId: string,
		serverId: string,
		dto: UpdateMcpServerDto,
		actor: McpServerActor,
	): Promise<McpServerResponse> {
		const action: McpServerBuilderAction = dto.slug !== undefined ? 'change_url' : 'update_server';
		const updated = await this.withFailureEvent(action, actor, { serverId }, async () => {
			if (dto.name === undefined && dto.description === undefined && dto.slug === undefined) {
				throw new BadRequestError('Give a name, a description, or a URL to change.');
			}
			if (dto.expectedSlug !== undefined && dto.slug === undefined) {
				throw new BadRequestError('Send expectedSlug only when changing the URL.');
			}
			if (!this.isServerId(serverId)) throw new McpServerNotFoundError();

			const { slug, expectedSlug, ...rest } = dto;
			const updatedFields: McpServerUpdatedField[] = [
				...(rest.name !== undefined ? (['name'] as const) : []),
				...(rest.description !== undefined ? (['description'] as const) : []),
			];
			if (slug === undefined) {
				const server = await this.servers.update(projectId, serverId, rest);
				if (!server) throw new McpServerNotFoundError();
				if (updatedFields.length > 0) {
					this.events.emit('mcp-server-updated', {
						...actor,
						serverId: server.id,
						fields: updatedFields,
					});
				}
				return server;
			}

			const { server, oldSlug, connectionCount } = await this.txRunner.run({}, async (ctx) => {
				const current = await this.servers.findInProjectForUpdate(projectId, serverId, ctx);
				if (!current) throw new McpServerNotFoundError();

				const oldSlug = expectedSlug ?? current.slug;
				if (slug === current.slug && oldSlug === current.slug) {
					if (rest.name === undefined && rest.description === undefined) {
						return { server: current, oldSlug: null, connectionCount: 0 };
					}
					const updated = await this.servers.update(projectId, serverId, rest, ctx);
					if (!updated) throw new McpServerNotFoundError();
					return { server: updated, oldSlug: null, connectionCount: 0 };
				}

				const updated = await this.servers.changeSlug(
					projectId,
					serverId,
					oldSlug,
					slug,
					rest,
					ctx,
				);
				if (!updated) throw new McpServerNotFoundError();
				// A blocked person has no access, so only the connections of the other people end.
				const [connections, blocks] = await Promise.all([
					this.connections.listByServer(serverId, ctx),
					this.blocks.listByServer(serverId, ctx),
				]);
				const blocked = new Set(blocks.map((block) => block.userId));
				const activeCount = connections.filter((c) => !blocked.has(c.userId)).length;
				await this.connections.deleteForServer(serverId, ctx);
				// Revoke refresh and access tokens for the old and new URLs inside the transaction so a
				// failure rolls back the URL change and taking back an old URL never revives old tokens.
				await this.refreshTokens.deleteForResource(
					this.resources.serverUrl({ slug: oldSlug }),
					ctx,
				);
				await this.refreshTokens.deleteForResource(this.resources.serverUrl(updated), ctx);
				return {
					server: updated,
					oldSlug,
					connectionCount: activeCount,
				};
			});

			if (oldSlug !== null) {
				this.events.emit('mcp-server-url-changed', {
					...actor,
					serverId: server.id,
					connectionCount,
				});
			}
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
		await this.withFailureEvent('delete_server', actor, { serverId }, async () => {
			const server = await this.find(projectId, serverId);
			// Count before the delete, so a failed count does not report a deleted server as failed.
			const toolCounts = await this.tools.countByServers([server.id]);
			// The tokens go first. If their delete fails, the server stays and a retry works.
			await this.refreshTokens.deleteForResource(this.resources.serverUrl(server));
			if (!(await this.servers.softDelete(projectId, server.id))) {
				throw new McpServerNotFoundError();
			}
			const serverAgeSeconds =
				server.createdAt instanceof Date
					? Math.max(0, Math.floor((Date.now() - server.createdAt.getTime()) / 1000))
					: 0;
			this.events.emit('mcp-server-deleted', {
				...actor,
				serverId,
				projectId,
				serverAgeSeconds,
				toolCount: toolCounts?.get(server.id) ?? 0,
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

	private async withFailureEvent<T>(
		action: McpServerBuilderAction,
		actor: McpServerActor,
		meta: { serverId?: string },
		fn: () => Promise<T>,
	): Promise<T> {
		try {
			return await fn();
		} catch (error) {
			const { errorReason, errorName } = classifyMcpServerBuilderError(error);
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

	private async find(projectId: string, serverId: string): Promise<McpServer> {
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

	private async withProject(server: McpServer): Promise<McpServerResponse> {
		const [response] = await this.toResponses([server]);
		// A server row always has its project row: a project delete also deletes its servers.
		if (!response)
			throw new UnexpectedError('MCP server has no project', { extra: { serverId: server.id } });
		return response;
	}

	private async toResponses(servers: McpServer[]): Promise<McpServerResponse[]> {
		const rows = await this.servers.withProjects(servers);
		return rows.map(({ server, project }) => toResponse(server, project));
	}

	/**
	 * The counts need `mcpServer:read`, as on the detail route. A custom role can grant
	 * `mcpServer:list` without it: such a user gets `null` for both counts. The list sends counts
	 * only. The card loads the items from the detail route when the person opens the pill.
	 */
	private async toListItems(
		servers: McpServer[],
		canRead: (projectId: string) => boolean,
	): Promise<McpServerListItem[]> {
		if (servers.length === 0) return [];
		const readableIds = servers
			.filter((server) => canRead(server.projectId))
			.map((server) => server.id);
		const [rows, toolCounts, connectionCounts, connectorRows] = await Promise.all([
			this.servers.withProjects(servers),
			this.tools.countByServers(readableIds),
			this.connections.countActiveByServers(readableIds),
			this.tools.listConnectorsOfServers(readableIds),
		]);
		const connectorApps = toConnectorApps(connectorRows);
		return rows.map(({ server, project }) => {
			const readable = canRead(server.projectId);
			return {
				...toResponse(server, project),
				toolCount: readable ? (toolCounts.get(server.id) ?? 0) : null,
				connectionCount: readable ? (connectionCounts.get(server.id) ?? 0) : null,
				connectorApps: readable ? (connectorApps.get(server.id) ?? []) : null,
			};
		});
	}
}
