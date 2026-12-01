import {
	MCP_AGENT_SCOPES,
	MCP_SKILL_SCOPES,
	MCP_PREFERENCE_SCOPES,
	MCP_INSTANCE_SCOPES,
	MCP_REQUEST_ONLY_SCOPES,
} from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { INSTANCE_MCP_RESOURCE_ID } from '@n8n/constants';
import { Container, Service } from '@n8n/di';

import type {
	ConsentScopeDetails,
	ProtectedResource,
	ResourcePrincipal,
	ResourceUser,
} from '@n8n/inbound-auth';
import { UrlService } from '@n8n/backend-services';
import { SkillsGate, SkillSyncFlagGate } from '@/modules/skills';
import { AiGatewayService } from '@/services/ai-gateway.service';

import {
	ACTIVITY_LOG_TOOLS,
	BUILDER_TOOLS,
	FOLDER_FEATURE_TOOLS,
	SKILL_SOURCE_TOOLS,
	TOOLS_BY_SCOPE,
} from './mcp-scopes';
import {
	areAgentToolsAvailable,
	canReadMigrationReport,
	isCommunityNodeInstallAvailable,
	areMcpPreferencesAvailable,
	isMigrationReportAvailable,
} from './mcp-tool-availability';
import { GATEWAY_TOKEN_SCOPE, canClientHoldGatewayToken } from './mcp-gateway-token';
import { McpConfig } from './mcp.config';
import { McpSettingsService } from './mcp.settings.service';

/**
 * Scopes a user can grant on the consent screen. Enforced per-tool via the
 * mapping in `mcp-scopes.ts` when the MCP server registers tools.
 */
export const SUPPORTED_SCOPES: string[] = [...MCP_INSTANCE_SCOPES];
const AGENT_SCOPES = new Set<string>(MCP_AGENT_SCOPES);
const SKILL_SCOPES = new Set<string>(MCP_SKILL_SCOPES);
const PREFERENCE_SCOPES = new Set<string>(MCP_PREFERENCE_SCOPES);
const MIGRATION_REPORT_SCOPES = new Set<string>([
	'breakingChanges:list',
	'breakingChanges:migrate',
]);

const MCP_RESOURCE_PATH = '/mcp-server/http';

// Pre-RFC-8707 audience value. Do not modify — existing tokens were signed with this string
// and changing it would force all active clients to re-authenticate.
const LEGACY_MCP_AUDIENCE = 'mcp-server-api';

/**
 * The instance MCP server's protected-resource descriptor, registered with the
 * shared OAuth server on module init.
 *
 * Single source of truth for the canonical MCP resource URL — the minted JWT
 * `aud`, the persisted authorization-code `resource`, the RFC 9728 discovery
 * document, and the audience the resource-server middleware validates against
 * all resolve through here, so they can never drift.
 */
@Service()
export class McpProtectedResource implements ProtectedResource {
	readonly id = INSTANCE_MCP_RESOURCE_ID;

	readonly surface = 'instance-mcp' as const;

	/**
	 * Fallback audience for token requests without an RFC 8707 resource
	 * indicator — the instance MCP server predates resource indicators, so
	 * resource-less requests from its clients must keep working.
	 */
	readonly isDefault = true;

	/** Spending Gateway credits from outside n8n is never part of a default grant. */
	readonly requestOnlyScopes = MCP_REQUEST_ONLY_SCOPES;

	constructor(
		private readonly urlService: UrlService,
		private readonly mcpSettingsService: McpSettingsService,
		private readonly mcpConfig: McpConfig,
		private readonly globalConfig: GlobalConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly licenseState: LicenseState,
	) {}

	get scopes(): string[] {
		const agentsAvailable = areAgentToolsAvailable(this.globalConfig, this.moduleRegistry);
		const skillsAvailable = Container.get(SkillsGate).isEnabled;
		const preferencesAvailable = areMcpPreferencesAvailable(this.moduleRegistry);
		const migrationReportAvailable = isMigrationReportAvailable(this.moduleRegistry);
		// Same predicate as the endpoint, so a grant is never recorded for a token n8n cannot issue.
		const gatewayCreditsEnabled = Container.get(AiGatewayService).isEnabled();
		return SUPPORTED_SCOPES.filter(
			(scope) =>
				(agentsAvailable || !AGENT_SCOPES.has(scope)) &&
				(skillsAvailable || !SKILL_SCOPES.has(scope)) &&
				(preferencesAvailable || !PREFERENCE_SCOPES.has(scope)) &&
				(migrationReportAvailable || !MIGRATION_REPORT_SCOPES.has(scope)) &&
				(gatewayCreditsEnabled || scope !== GATEWAY_TOKEN_SCOPE),
		);
	}

	/**
	 * Filtered to the tools this instance actually exposes, so the consent
	 * screen never advertises tools a grant cannot deliver.
	 */
	async getScopeTools(): Promise<Record<string, string[]>> {
		const builderEnabled = this.globalConfig.endpoints.mcpBuilderEnabled;
		const tagsDisabled = this.globalConfig.tags.disabled;
		const foldersLicensed = this.licenseState.isFoldersLicensed();
		const supportedScopes = new Set(this.scopes);
		const instanceContextAvailable =
			this.moduleRegistry.isActive('instance-ai') && this.globalConfig.activityLog.enabled;

		// Consent has no user, so it reads only the instance part of the Skill Sync gate. A user
		// without the Skill Sync flag still sees the source tools here and gets none of them.
		const skillSourcesAvailable = Container.get(SkillSyncFlagGate).isAvailable;

		return Object.fromEntries(
			Object.entries(TOOLS_BY_SCOPE)
				.filter(([scope]) => supportedScopes.has(scope))
				.map(([scope, tools]) => [
					scope,
					tools.filter(
						(tool) =>
							(builderEnabled || !BUILDER_TOOLS.has(tool)) &&
							(!tagsDisabled || tool !== 'list_workflow_tags') &&
							(foldersLicensed || !FOLDER_FEATURE_TOOLS.has(tool)) &&
							(instanceContextAvailable || !ACTIVITY_LOG_TOOLS.has(tool)) &&
							(skillSourcesAvailable || !SKILL_SOURCE_TOOLS.has(tool)),
					),
				]),
		);
	}

	getResourceUrl(): string {
		// A dedicated MCP base URL (split-hostname deployments) takes precedence
		// as the canonical resource: it is what clients are told to use.
		if (this.mcpConfig.baseUrl) {
			return `${this.mcpConfig.baseUrl}${MCP_RESOURCE_PATH}`;
		}
		const baseUrl = this.urlService.getInstanceBaseUrl().replace(/\/$/, '');
		return `${baseUrl}${MCP_RESOURCE_PATH}`;
	}

	/**
	 * RFC 9728 §3.1 metadata URL for this resource: `/.well-known/
	 * oauth-protected-resource` with the resource's path inserted after it.
	 * Advertised in `WWW-Authenticate: resource_metadata=...` on 401s so clients
	 * discover the metadata directly instead of guessing the well-known path.
	 */
	getProtectedResourceMetadataUrl(): string {
		const url = new URL(this.getResourceUrl());
		return `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
	}

	/**
	 * Canonical resource URL first, then the instance-base-URL-derived one when
	 * a dedicated MCP base URL is configured — clients connecting through the
	 * main hostname (and tokens minted before the config change) must keep
	 * working.
	 */
	getResourceUrls(): string[] {
		const instanceUrl = `${this.urlService.getInstanceBaseUrl().replace(/\/$/, '')}${MCP_RESOURCE_PATH}`;
		return [...new Set([this.getResourceUrl(), instanceUrl])];
	}

	getAudiences(): string[] {
		// The legacy audience stays scoped to this resource only — it must never
		// be accepted at another protected resource's gate.
		return [...this.getResourceUrls(), LEGACY_MCP_AUDIENCE];
	}

	async getAllowedRedirectUris(): Promise<string[]> {
		return await this.mcpSettingsService.getAllowedRedirectUris();
	}

	/**
	 * Scopes narrowed to what this user can actually exercise on this instance.
	 *
	 * `communityPackage:install` is dropped unless `install_community_node` would
	 * really register, so the consent screen never records a grant that can do
	 * nothing. Delegates to the same predicate registration uses rather than
	 * re-checking one of its conditions: the screen pre-checks every offered
	 * scope on first consent, so a scope offered here is a scope granted.
	 *
	 * `breakingChanges:list` and `breakingChanges:migrate` are dropped for a user
	 * whose role cannot read the migration report, for the first reason:
	 * registration checks the same permission, so the grant could do nothing.
	 *
	 * `aiGateway:token` is dropped for a user that the Gateway credits setting does not
	 * allow. The token endpoint checks the same rule on every call.
	 */
	async getGrantableScopes(user: ResourceUser): Promise<string[]> {
		const { CommunityPackagesConfig } = await import(
			'@/modules/community-packages/community-packages.config.js'
		);
		const installAvailable = isCommunityNodeInstallAvailable(
			this.moduleRegistry,
			Container.get(CommunityPackagesConfig),
			this.globalConfig,
			this.mcpConfig,
			user,
		);
		const migrationReportReadable = canReadMigrationReport(this.moduleRegistry, user);
		const gatewayCreditsAllowed =
			this.scopes.includes(GATEWAY_TOKEN_SCOPE) &&
			(await this.mcpSettingsService.canUseGatewayCredits(user));

		return this.scopes.filter(
			(scope) =>
				(installAvailable || scope !== 'communityPackage:install') &&
				(migrationReportReadable || !MIGRATION_REPORT_SCOPES.has(scope)) &&
				(gatewayCreditsAllowed || scope !== GATEWAY_TOKEN_SCOPE),
		);
	}

	/**
	 * `aiGateway:token` is granted only to a client whose every redirect URI is on the user's own
	 * computer or allowlisted, by the operator or by an admin. The token endpoint runs the same
	 * check on every call.
	 */
	async narrowScopesForClient(
		scopes: string[],
		redirectUris: readonly string[],
	): Promise<string[]> {
		if (!scopes.includes(GATEWAY_TOKEN_SCOPE)) return scopes;
		const allowlist = await this.gatewayCreditsRedirectAllowlist();
		if (canClientHoldGatewayToken(redirectUris, allowlist)) return scopes;
		return scopes.filter((scope) => scope !== GATEWAY_TOKEN_SCOPE);
	}

	/** Redirect URIs of apps on other servers: the operator's environment list plus the admin's list. */
	async gatewayCreditsRedirectAllowlist(): Promise<string[]> {
		return [
			...this.mcpConfig.gatewayCreditsAllowedRedirectUris,
			...(await this.mcpSettingsService.getGatewayCreditsAllowedRedirectUris()),
		];
	}

	/** The daily limit that the consent screen shows for `aiGateway:token`. */
	async getScopeDetails(): Promise<Record<string, ConsentScopeDetails>> {
		if (!this.scopes.includes(GATEWAY_TOKEN_SCOPE)) return {};
		return {
			[GATEWAY_TOKEN_SCOPE]: {
				dailySpendLimitUsd: await this.mcpSettingsService.getGatewayCreditsDailyLimitUsd(),
			},
		};
	}

	async isAvailable(): Promise<boolean> {
		return await this.mcpSettingsService.getEnabled();
	}

	async authorize(_user: ResourcePrincipal): Promise<boolean> {
		// The instance MCP server has no per-user authorization rule: any
		// authenticated user may access it while the server is enabled, and all
		// users are denied when it is disabled.
		return await this.isAvailable();
	}
}
