import {
	MCP_SERVER_CONSENT_TYPE,
	mcpServerSlugSchema,
	type McpServerConnectRefusal,
	type McpServerUrlTarget,
} from '@n8n/api-types';
import { ProjectScopeService, UrlService } from '@n8n/backend-services';
import type { ProtectedResourceResolver } from '@n8n/backend-services/auth';
import { ProjectRelationRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import {
	SYSTEM_TRUSTED_SOURCE_ID,
	type ConsentRefusal,
	type ProtectedResource,
	type ResourcePrincipal,
} from '@n8n/inbound-auth';
import type { Scope } from '@n8n/permissions';

import type { McpServerRecord } from '../database/repositories/mcp-server.repository';
import { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import { McpServerVersionRepository } from '../database/repositories/mcp-server-version.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { CustomMcpServersGate } from './custom-mcp-servers-gate';

/** The path of the runtime endpoint, after the instance base URL. */
export const MCP_SERVERS_PATH = '/mcp-servers';

/** The surface of every protected resource of a custom server. */
export const MCP_SERVERS_SURFACE = 'mcp-servers';

/** The last path segment of the preview URL, after the slug. */
export const MCP_SERVER_PREVIEW_SEGMENT = 'preview';

const CONNECT_SCOPE: Scope = 'mcpServer:connect';
export const EDITOR_PREVIEW_SCOPES: Scope[] = [CONNECT_SCOPE, 'mcpServer:update'];
/** The test URL runs the draft as a manual run, so a project member must also run workflows. */
export const MEMBER_PREVIEW_SCOPES: Scope[] = [CONNECT_SCOPE, 'workflow:execute'];

/** Both URLs require connect. By default, the test URL also requires update. */
function editorsOnly({ server, target }: McpServerServed): boolean {
	return target === 'preview' && server.previewAccess !== 'members';
}

/** The scopes that a URL requires from the user. */
function requiredScopes(served: McpServerServed): Scope[] {
	if (served.target !== 'preview') return [CONNECT_SCOPE];
	return editorsOnly(served) ? EDITOR_PREVIEW_SCOPES : MEMBER_PREVIEW_SCOPES;
}

/** A server as one of its URLs serves it: the published version, or the draft for the preview. */
export type McpServerServed = { server: McpServerRecord; target: McpServerUrlTarget };

/**
 * Two protected resources for each server: the server URL, and the preview URL
 * (`<server URL>/preview`). The URL is the resource URL and the token audience. So a token for
 * one URL does not work on the other URL, on another server, or on the instance MCP. Only the
 * n8n sign-in (the system trusted source) issues these tokens.
 */
@Service()
export class McpServerProtectedResource implements ProtectedResourceResolver {
	readonly id = 'mcp-servers';

	readonly scopes: string[] = [];

	constructor(
		private readonly servers: McpServerRepository,
		private readonly projectScope: ProjectScopeService,
		private readonly projectRelations: ProjectRelationRepository,
		private readonly urls: UrlService,
		private readonly flag: CustomMcpServersGate,
		private readonly blocks: McpServerBlockRepository,
		private readonly versions: McpServerVersionRepository,
	) {}

	serverUrl(server: Pick<McpServerRecord, 'slug'>): string {
		return `${this.urls.getInstanceBaseUrl()}${MCP_SERVERS_PATH}/${server.slug}`;
	}

	/** The preview URL of the server. It serves the draft, so it uses the slug of the draft. */
	previewUrl(server: Pick<McpServerRecord, 'slug'>): string {
		return `${this.serverUrl(server)}/${MCP_SERVER_PREVIEW_SEGMENT}`;
	}

	/** Tokens belong to the last published URL even while the server is offline. */
	async urlsOf(server: Pick<McpServerRecord, 'id' | 'slug' | 'publishedSlug'>): Promise<string[]> {
		const slug = server.publishedSlug ?? (await this.versions.lastPublished(server.id))?.slug;
		return [...(slug ? [this.serverUrl({ slug })] : []), this.previewUrl(server)];
	}

	urlOf({ server, target }: McpServerServed): string {
		if (target === 'preview') return this.previewUrl(server);
		return this.serverUrl({ slug: server.publishedSlug ?? server.slug });
	}

	/** True for a URL that `serverUrl` can return. The server itself can be gone. */
	ownsResourceUrl(url: string): boolean {
		return url.startsWith(`${this.urls.getInstanceBaseUrl()}${MCP_SERVERS_PATH}/`);
	}

	forServer(served: McpServerServed): ProtectedResource {
		const { server, target } = served;
		const url = this.urlOf(served);
		// The server row or the instance switch can change between sign-in and a later request.
		const current = async () => {
			const found = await this.findServer(server.slug, target);
			return found?.id === server.id ? found : null;
		};
		return {
			id: target === 'preview' ? `mcp-server:${server.id}:preview` : `mcp-server:${server.id}`,
			surface: MCP_SERVERS_SURFACE,
			displayName: server.name,
			uiHints: { icon: 'mcp', consentType: MCP_SERVER_CONSENT_TYPE },
			scopes: [],
			getResourceUrl: () => url,
			getAudiences: () => [url],
			getAcceptedSourceIds: () => [SYSTEM_TRUSTED_SOURCE_ID],
			isAvailable: async () => !!(await current()),
			authorize: async (user) => {
				const found = await current();
				return !!found && (await this.canConnect({ server: found, target }, user));
			},
			describeRefusal: async (user) => await this.describeRefusal(served, user),
		};
	}

	/**
	 * The admission calls this on every request, and the consent service before consent. So a
	 * block takes effect at once, also for an access token that is still valid. A block applies
	 * to both URLs.
	 */
	async canConnect(served: McpServerServed, user: ResourcePrincipal): Promise<boolean> {
		if (await this.blocks.isBlocked(served.server.id, user.id)) return false;
		return await this.projectScope.hasScopes(user, served.server.projectId, requiredScopes(served));
	}

	async resolveByUrl(value: string): Promise<ProtectedResource | undefined> {
		const prefix = `${this.urls.getInstanceBaseUrl()}${MCP_SERVERS_PATH}/`;
		if (!value.startsWith(prefix)) return undefined;
		return await this.resolvePath(value.slice(prefix.length));
	}

	async resolveByPath(pathname: string): Promise<ProtectedResource | undefined> {
		const basePath = new URL(this.urls.getInstanceBaseUrl()).pathname.replace(/\/$/, '');
		const prefix = `${basePath}${MCP_SERVERS_PATH}/`;
		if (!pathname.startsWith(prefix)) return undefined;
		return await this.resolvePath(pathname.slice(prefix.length));
	}

	/** The share page can report an offline server, but never returns its draft. */
	async isUnpublished(slug: string): Promise<boolean> {
		return (
			mcpServerSlugSchema.safeParse(slug).success &&
			(await this.servers.hasUnpublishedSlug(slug)) &&
			(await this.flag.isEnabled())
		);
	}

	/**
	 * The server that the URL with this slug serves: the published version for the server URL, the
	 * draft for the preview URL. A flag that is off hides every server, as if none exists.
	 */
	async findServer(
		slug: string,
		target: McpServerUrlTarget = 'published',
	): Promise<McpServerRecord | null> {
		const lookup = await this.lookupServer(slug, target);
		return lookup.status === 'found' ? lookup.server : null;
	}

	/**
	 * Resolves a slug while telling apart an unknown server from one hidden because the flag or
	 * admin switch is off (used by runtime request metrics).
	 */
	async lookupServer(
		slug: string,
		target: McpServerUrlTarget = 'published',
	): Promise<{ status: 'found'; server: McpServerRecord } | { status: 'disabled' | 'not_found' }> {
		if (!mcpServerSlugSchema.safeParse(slug).success) return { status: 'not_found' };
		const server =
			target === 'preview'
				? await this.servers.findByDraftSlug(slug)
				: await this.servers.findByPublishedSlug(slug);
		if (!server) return { status: 'not_found' };
		if (!(await this.flag.isEnabled())) return { status: 'disabled' };
		return { status: 'found', server };
	}

	/** The rest of a URL after `/mcp-servers/`: `<slug>` or `<slug>/preview`. */
	private async resolvePath(rest: string): Promise<ProtectedResource | undefined> {
		const [slug, segment, ...more] = rest.split('/');
		if (more.length > 0 || (segment !== undefined && segment !== MCP_SERVER_PREVIEW_SEGMENT)) {
			return undefined;
		}
		const target: McpServerUrlTarget = segment === undefined ? 'published' : 'preview';
		const server = await this.findServer(slug, target);
		return server ? this.forServer({ server, target }) : undefined;
	}

	/** A block comes first: a blocked person can also have a role that cannot connect. */
	private async describeRefusal(
		served: McpServerServed,
		user: ResourcePrincipal,
	): Promise<ConsentRefusal | undefined> {
		const { server } = served;
		const [withProject] = await this.servers.withProjects([server]);
		if (!withProject) return undefined;
		// The name of a personal project holds the email of its owner, so the screen gets no name.
		const projectName = withProject.project.type === 'team' ? withProject.project.name : undefined;
		if (await this.blocks.isBlocked(server.id, user.id)) return { reason: 'blocked', projectName };
		const role = await this.projectRelations.findProjectRole({
			userId: user.id,
			projectId: server.projectId,
		});
		if (!role) return { reason: 'not_member', projectName };
		const reason: McpServerConnectRefusal =
			served.target === 'preview' &&
			(await this.projectScope.hasScopes(user, server.projectId, [CONNECT_SCOPE]))
				? 'no_preview_access'
				: 'no_connect_scope';
		return { reason, projectName };
	}
}
