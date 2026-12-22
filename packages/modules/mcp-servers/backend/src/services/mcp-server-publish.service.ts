import { mcpServerSchema, type McpServerChangeset, type PublishMcpServerDto } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';

import { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import {
	McpServerRepository,
	type McpServerRecord,
} from '../database/repositories/mcp-server.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerPublishBlockedError } from '../errors/mcp-server-publish-blocked.error';
import { McpServerPublishStaleError } from '../errors/mcp-server-publish-stale.error';
import { RefreshTokenPort } from '../ports/refresh-token.port';
import { unavailableAppTools } from '../utils/mcp-server-app-runtime';
import { diffApps, diffCapabilities, diffModelVisibility } from '../utils/mcp-server-changeset';
import type { McpServerActor } from '../utils/mcp-server-events';
import { McpServerDraftsService } from './mcp-server-drafts.service';
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';
import { McpServerToolsService } from './mcp-server-tools.service';

/** The changeset of the draft, and the publish of the draft as the next version. */
@Service()
export class McpServerPublishService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly tools: McpServerToolRepository,
		private readonly connections: McpServerConnectionRepository,
		private readonly blocks: McpServerBlockRepository,
		private readonly toolsService: McpServerToolsService,
		private readonly drafts: McpServerDraftsService,
		private readonly resources: McpServerProtectedResource,
		private readonly refreshTokens: RefreshTokenPort,
		private readonly events: EventService,
	) {}

	/** The difference between the draft and the published version, and the blockers of the draft. */
	async changeset(projectId: string, serverId: string): Promise<McpServerChangeset> {
		const draft = await this.find(projectId, serverId);
		const published = await this.servers.findPublishedInProject(projectId, serverId);
		const [draftTools, publishedTools, blockers] = await Promise.all([
			this.tools.listByVersion(draft.draftVersionId),
			published ? this.tools.listByVersion(published.versionId) : null,
			this.toolsService.publishBlockers(projectId, draft.draftVersionId),
		]);
		const apps = draft.apps ?? [];
		const publishedApps = published?.apps ?? [];
		const appChanges = diffApps(apps, draftTools, publishedApps, publishedTools ?? []);
		const modelVisibility = diffModelVisibility(
			apps,
			draftTools,
			publishedApps,
			publishedTools ?? [],
		);
		return {
			...(appChanges.length > 0 && { appChanges }),
			...(modelVisibility && { modelVisibility }),
			draftVersionId: draft.draftVersionId,
			publishedVersionNumber: published?.versionNumber ?? null,
			name: { published: published?.name ?? null, draft: draft.name },
			slug: { published: published?.slug ?? null, draft: draft.slug },
			description: { published: published?.description ?? null, draft: draft.description },
			capabilities: diffCapabilities(draftTools, publishedTools),
			blockers: [
				...blockers,
				...unavailableAppTools(apps, draftTools).map((call) => ({
					kind: 'app' as const,
					reason: 'unavailable_tool' as const,
					...call,
				})),
			],
		};
	}

	/**
	 * Publishes the draft that the dialog showed as the next version. Answers 409 with the new
	 * changeset when the draft moved, and 422 with the blockers when a tool cannot run. A new URL
	 * ends the connections of the old URL.
	 */
	async publish(
		projectId: string,
		serverId: string,
		dto: PublishMcpServerDto,
		actor: McpServerActor,
	): Promise<McpServerRecord> {
		const changeset = await this.changeset(projectId, serverId);
		if (changeset.draftVersionId !== dto.draftVersionId) {
			throw new McpServerPublishStaleError(changeset);
		}
		if (changeset.blockers.length > 0) throw new McpServerPublishBlockedError(changeset.blockers);

		let published;
		try {
			published = await this.drafts.publish(
				projectId,
				serverId,
				{
					seenDraftVersionId: dto.draftVersionId,
					userId: actor.userId,
					label: { labelName: dto.versionName, labelDescription: dto.description || null },
					// The check again under the lock: a workflow or an agent can lose its publish meanwhile.
					prepare: async (ctx) => {
						const blockers = await this.toolsService.publishBlockers(
							projectId,
							dto.draftVersionId,
							ctx,
						);
						if (blockers.length > 0) throw new McpServerPublishBlockedError(blockers);
						return await this.toolsService.liveDependencies(projectId, dto.draftVersionId, ctx);
					},
				},
				async ({ server, previous, ctx }) => {
					if (!previous || previous.slug === server.slug) return null;
					// A blocked person has no access, so only the connections of the other people end. The
					// Test URL uses the draft slug, which a publish does not change, so its connections stay.
					const [connections, blocks] = await Promise.all([
						this.connections.listByServer(serverId, ctx, 'published'),
						this.blocks.listByServer(serverId, ctx),
					]);
					const blocked = new Set(blocks.map((block) => block.userId));
					const connectionCount = connections.filter((c) => !blocked.has(c.userId)).length;
					await this.connections.deleteForServer(serverId, ctx, 'published');
					// The tokens of both URLs go in the transaction, so a failure keeps the old URL, and a
					// URL that a server takes back never revives old tokens.
					await this.refreshTokens.deleteForResource(this.resources.serverUrl(previous), ctx);
					await this.refreshTokens.deleteForResource(this.resources.serverUrl(server), ctx);
					return { connectionCount };
				},
			);
		} catch (error) {
			if (error instanceof McpServerDraftChangedError) {
				throw new McpServerPublishStaleError(await this.changeset(projectId, serverId));
			}
			throw error;
		}

		const { server, previous, versionNumber, result: urlChange } = published;
		if (urlChange) {
			this.events.emit('mcp-server-url-changed', {
				...actor,
				serverId,
				connectionCount: urlChange.connectionCount,
			});
		}
		this.events.emit('mcp-server-published', {
			...actor,
			serverId,
			projectId,
			versionNumber,
			capabilityCount: await this.capabilityCount(server.versionId),
			changedCapabilityCount: changeset.capabilities.length,
			firstPublish: previous === null,
		});
		return server;
	}

	private async capabilityCount(versionId: string): Promise<number> {
		const counts = await this.tools.countByVersions([versionId]);
		return counts.get(versionId) ?? 0;
	}

	private async find(projectId: string, serverId: string): Promise<McpServerRecord> {
		const server = mcpServerSchema.shape.id.safeParse(serverId).success
			? await this.servers.findInProject(projectId, serverId)
			: null;
		if (!server) throw new McpServerNotFoundError();
		return server;
	}
}
