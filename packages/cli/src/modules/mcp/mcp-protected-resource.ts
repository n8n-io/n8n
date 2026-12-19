import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { UrlService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type { ProtectedResource, ResourcePrincipal, ResourceUser } from '@n8n/inbound-auth';
import { getApiKeyScopesForRole, hasGlobalScope, type ApiKeyScope } from '@n8n/permissions';

import { McpConfig } from './mcp.config';
import { McpSettingsService } from './mcp.settings.service';
import {
	allowsEditorScope,
	isEditorScope,
	scopeAtoms,
	type EditorScope,
	type Operation,
} from './operation';

type ScopeOperation = Pick<Operation, 'name' | 'scope' | 'enabled'> &
	Partial<Pick<Operation, 'risk'>>;

type InstanceScope = ApiKeyScope | EditorScope;

// An instance grant covers one scope. Do not interpret older grants as instance grants.
const oauthScope = (scope: InstanceScope) => `instance:${scope}`;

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

	getKeyOperations() {
		return this.operations
			.filter(({ enabled }) => !enabled || enabled())
			.map(({ scope, risk }) => ({ scope, risk }));
	}

	private scopeTools() {
		const tools = new Map<InstanceScope, string[]>();
		for (const { name, scope, enabled } of this.operations) {
			if (enabled && !enabled()) continue;
			for (const atom of scopeAtoms(scope)) {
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

	private allowedScopes(
		user: ResourcePrincipal,
		access: 'mcp:oauth' | 'mcpApiKey:create' = 'mcp:oauth',
	): InstanceScope[] {
		if ('disabled' in user && user.disabled) return [];
		if (!user.role?.scopes || !hasGlobalScope(user, access)) return [];
		const allowed = getApiKeyScopesForRole(user);
		if (!allowed.length) return [];
		return [...this.scopeTools().keys()].filter((scope) =>
			isEditorScope(scope) ? allowsEditorScope(user, scope) : allowed.includes(scope),
		);
	}

	editorScopesForKey(user: ResourcePrincipal): EditorScope[] {
		return this.allowedScopes(user, 'mcpApiKey:create').filter(isEditorScope);
	}

	grantedScopes(user: ResourcePrincipal, tokenScopes: readonly string[] = []) {
		const granted = this.allowedScopes(user).filter((scope) =>
			tokenScopes.includes(oauthScope(scope)),
		);
		return {
			scopes: granted.filter((scope) => !isEditorScope(scope)),
			editorScopes: granted.filter(isEditorScope),
		};
	}

	async getGrantableScopes(user: ResourceUser): Promise<string[]> {
		return this.allowedScopes(user).map(oauthScope);
	}
}
