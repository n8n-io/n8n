import {
	mcpServerSchema,
	type McpServerChangeset,
	type McpServerPublishBlocker,
	type PublishMcpServerDto,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { ConflictError, UnprocessableRequestError } from '@n8n/errors';

import { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import {
	McpServerRepository,
	type McpServerRecord,
} from '../database/repositories/mcp-server.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { RefreshTokenPort } from '../ports/refresh-token.port';
import { diffCapabilities } from '../utils/mcp-server-changeset';
import type { McpServerActor } from '../utils/mcp-server-events';
import { McpServerDraftsService } from './mcp-server-drafts.service';
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';
import { McpServerToolsService } from './mcp-server-tools.service';

/** The draft moved after the publish dialog loaded it. The error carries the new changeset. */
class McpServerPublishStaleError extends ConflictError {
	constructor(changeset: McpServerChangeset) {
		super(
			'The draft changed after you opened the publish dialog. Check the changes and publish again.',
			undefined,
			{ changeset },
		);
	}
}

/** A workflow or an agent of the draft cannot run. The error carries the blockers. */
class McpServerPublishBlockedError extends UnprocessableRequestError {
	constructor(blockers: McpServerPublishBlocker[]) {
		super(
			'Publish the workflows and agents of the tools first.',
			'A published server must not have a tool that cannot run.',
			{ blockers },
		);
	}
}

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
		return {
			draftVersionId: draft.draftVersionId,
			publishedVersionNumber: published?.versionNumber ?? null,
			name: { published: published?.name ?? null, draft: draft.name },
			slug: { published: published?.slug ?? null, draft: draft.slug },
			description: { published: published?.description ?? null, draft: draft.description },
			capabilities: diffCapabilities(draftTools, publishedTools),
			blockers,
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

		const dependencies = await this.toolsService.liveDependencies(projectId, dto.draftVersionId);
		let published;
		try {
			published = await this.drafts.publish(
				projectId,
				serverId,
				{
					seenDraftVersionId: dto.draftVersionId,
					userId: actor.userId,
					label: { labelName: dto.versionName, labelDescription: dto.description || null },
					dependencies,
				},
				async ({ server, previous, ctx }) => {
					if (!previous || previous.slug === server.slug) return null;
					// A blocked person has no access, so only the connections of the other people end.
					const [connections, blocks] = await Promise.all([
						this.connections.listByServer(serverId, ctx),
						this.blocks.listByServer(serverId, ctx),
					]);
					const blocked = new Set(blocks.map((block) => block.userId));
					const connectionCount = connections.filter((c) => !blocked.has(c.userId)).length;
					await this.connections.deleteForServer(serverId, ctx);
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
