import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { UrlService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type { ProtectedResource, ResourcePrincipal, ResourceUser } from '@n8n/inbound-auth';
import { getApiKeyScopesForRole, hasGlobalScope, type ApiKeyScope } from '@n8n/permissions';

import { McpConfig } from './mcp.config';
import { McpSettingsService } from './mcp.settings.service';
import type { Operation } from './operation';

import { scopesInRequirement } from '@/public-api/public-api-route-resolver';

type ScopeOperation = Pick<Operation, 'name' | 'scope' | 'enabled'>;

// An instance grant covers one API key scope. Do not interpret older grants as API key scopes.
const oauthScope = (scope: ApiKeyScope) => `instance:${scope}`;

@Service()
export class McpProtectedResource implements ProtectedResource {
	readonly id = 'instance-mcp';

	readonly surface = 'instance-mcp' as const;

	readonly isDefault = true;

	readonly displayName = 'n8n instance MCP server';

	private operations: readonly ScopeOperation[] = [];

	constructor(
		private readonly urlService: UrlService,
		private readonly settings: McpSettingsService,
		private readonly config: McpConfig,
		_globalConfig: GlobalConfig,
		private readonly modules: ModuleRegistry,
		_license: LicenseState,
	) {}

	getResourceUrls(): string[] {
		const bases = [this.config.baseUrl, this.urlService.getInstanceBaseUrl()].filter(Boolean);
		return [...new Set(bases.map((base) => `${base.replace(/\/$/, '')}/mcp-server/http`))];
	}

	getResourceUrl(): string {
		return this.getResourceUrls()[0];
	}

	getAudiences(): string[] {
		return [...this.getResourceUrls(), 'mcp-server-api'];
	}

	async getAllowedRedirectUris(): Promise<string[]> {
		return await this.settings.getAllowedRedirectUris();
	}

	async isAvailable(): Promise<boolean> {
		return this.modules.isActive('mcp') && (await this.settings.isEnabled());
	}

	oauthEnabled(): boolean {
		return this.modules.isActive('inbound-auth-core') && this.modules.isActive('oauth-server');
	}

	async authorize(user: ResourcePrincipal): Promise<boolean> {
		return this.oauthEnabled() && (await this.isAvailable()) && this.allowedScopes(user).length > 0;
	}

	/** Use the same operations as the transport. Only enabled operations contribute scopes. */
	registerOperations(operations: readonly ScopeOperation[]) {
		this.operations = operations;
	}

	private scopeTools() {
		const tools = new Map<ApiKeyScope, string[]>();
		for (const { name, scope, enabled } of this.operations) {
			if (enabled && !enabled()) continue;
			for (const atom of scopesInRequirement(scope)) {
				const names = tools.get(atom) ?? [];
				names.push(name);
				tools.set(atom, names);
			}
		}
		return tools;
	}

	getScopeTools(): Record<string, string[]> {
		return Object.fromEntries(
			[...this.scopeTools()].map(([scope, names]) => [oauthScope(scope), names]),
		);
	}

	get scopes(): string[] {
		return [...this.scopeTools().keys()].map(oauthScope);
	}

	async getAdvertisedScopes(): Promise<string[]> {
		return this.scopes;
	}

	private allowedScopes(user: ResourcePrincipal): ApiKeyScope[] {
		if ('disabled' in user && user.disabled) return [];
		if (!user.role?.scopes || !hasGlobalScope(user, 'mcp:oauth')) return [];
		const allowed = getApiKeyScopesForRole(user);
		return [...this.scopeTools().keys()].filter((scope) => allowed.includes(scope));
	}

	grantedScopes(user: ResourcePrincipal, tokenScopes: readonly string[] = []): ApiKeyScope[] {
		return this.allowedScopes(user).filter((scope) => tokenScopes.includes(oauthScope(scope)));
	}

	async getGrantableScopes(user: ResourceUser): Promise<string[]> {
		return this.allowedScopes(user).map(oauthScope);
	}
}
