import type {
	McpServerShare,
	McpServerShareClickClient,
	McpServerShareClickMethod,
	McpServerSharePublic,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { isPerson, UserRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';

import type { McpServerRecord } from '../database/repositories/mcp-server.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerUnpublishedError } from '../errors/mcp-server-unpublished.error';
import { isContentItemKind } from '../utils/mcp-server-collection-item';
import { McpServerToolsService } from './mcp-server-tools.service';
import { McpServerProtectedResource } from './mcp-server-protected-resource.service';

/**
 * The share page of a server. Anyone with the link sees how to connect. Only a person who can
 * connect also sees the description and the tools.
 */
@Service()
export class McpServerShareService {
	constructor(
		private readonly resources: McpServerProtectedResource,
		private readonly servers: McpServerRepository,
		private readonly tools: McpServerToolsService,
		private readonly users: UserRepository,
		private readonly events: EventService,
	) {}

	/** `null` for an unknown server, and for every server when the flag is off. */
	async publicShare(slug: string): Promise<McpServerSharePublic | null> {
		const server = await this.resources.findServer(slug);
		const share = server ? await this.toPublic(server) : null;
		await this.trackView(slug, share);
		return share;
	}

	async shareFor(slug: string, user: User): Promise<McpServerShare | null> {
		const share = await this.findShareFor(slug, user);
		await this.trackView(slug, share, user.id);
		return share;
	}

	/**
	 * Records a client button click from a signed-out visitor on the share page.
	 * Returns `false` when the server does not exist or custom MCP servers are off.
	 */
	async trackPublicClick(
		slug: string,
		click: { client: McpServerShareClickClient; method: McpServerShareClickMethod },
	): Promise<boolean> {
		const server = await this.resources.findServer(slug);
		if (!server) return false;
		this.events.emit('mcp-server-share-clicked', {
			serverId: server.id,
			client: click.client,
			method: click.method,
		});
		return true;
	}

	private async findShareFor(slug: string, user: User): Promise<McpServerShare | null> {
		const server = await this.resources.findServer(slug);
		if (!server) return null;
		const share = await this.toPublic(server);
		if (!share || !(await this.resources.canConnect({ server, target: 'published' }, user)))
			return share;

		// A broken tool fails on each call, so the page does not offer it. The page shows the tools
		// of the published version, which the server URL serves.
		const tools = await this.tools.listToolsOf(server);
		return {
			...share,
			canConnect: true,
			description: server.description,
			// Clients read skills and collections as resources, not as tools.
			tools: tools
				.filter((tool) => !isContentItemKind(tool.kind) && tool.brokenReason === null)
				.map(({ toolName, description }) => ({ toolName, description })),
		};
	}

	/**
	 * The backend sends the page view, because the editor starts telemetry only after a sign-in.
	 * Each page load reads exactly one of the two routes.
	 */
	private async trackView(slug: string, share: McpServerShare | null, userId?: string) {
		this.events.emit('mcp-server-share-viewed', {
			serverId: share?.id,
			userId,
			canConnect: share?.canConnect ?? false,
			result: share ? 'found' : 'not_found',
		});
		if (!share && (await this.resources.isUnpublished(slug))) throw new McpServerUnpublishedError();
	}

	private async toPublic(server: McpServerRecord): Promise<McpServerSharePublic | null> {
		const [row] = await this.servers.withProjects([server]);
		if (!row) return null;
		return {
			id: server.id,
			slug: server.slug,
			name: server.name,
			serverUrl: this.resources.serverUrl(server),
			projectName:
				row.project.type === 'personal' ? await this.ownerName(server.projectId) : row.project.name,
			projectType: row.project.type,
			canConnect: false,
		};
	}

	/** The name of a personal project also holds the email, which the page must not show. */
	private async ownerName(projectId: string): Promise<string | null> {
		const owner = await this.users.findPersonalOwnerForProject(projectId);
		if (!owner || !isPerson(owner)) return null;
		const name = [owner.firstName, owner.lastName].filter(Boolean).join(' ');
		return name || null;
	}
}
