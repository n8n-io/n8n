import { MIGRATION_REPORT_TARGET_VERSION } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import { PostHogClient } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { hasGlobalScope, type AuthPrincipal } from '@n8n/permissions';

import type { CommunityPackagesConfig } from '@/modules/community-packages/community-packages.config';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';

import type { McpConfig } from './mcp.config';
import { MCP_CREDENTIAL_SETUP_FLAG } from './mcp.constants';

/**
 * Whether this instance has a migration report to serve: a target version is
 * set and the module that builds the report is active. Consent and registration
 * both use it, so the scope is never offered for tools that cannot register.
 */
export function isMigrationReportAvailable(moduleRegistry: ModuleRegistry): boolean {
	return MIGRATION_REPORT_TARGET_VERSION !== null && moduleRegistry.isActive('breaking-changes');
}

/**
 * Whether the migration report tools register for this caller. The REST routes need the
 * same permission. A fix or a status also needs edit access to the workflow, which each
 * tool checks.
 */
export function canReadMigrationReport(
	moduleRegistry: ModuleRegistry,
	user: AuthPrincipal,
): boolean {
	return isMigrationReportAvailable(moduleRegistry) && hasGlobalScope(user, 'breakingChanges:list');
}

export function areMcpPreferencesAvailable(moduleRegistry: ModuleRegistry): boolean {
	return (
		Container.get(AiPreferenceSettingsService).isEnabled &&
		moduleRegistry.settings.get('mcp')?.preferencesEnabled === true
	);
}

export function areAgentToolsAvailable(
	globalConfig: GlobalConfig,
	moduleRegistry: ModuleRegistry,
): boolean {
	return (
		globalConfig.endpoints.mcpBuilderEnabled &&
		moduleRegistry.isActive('agents') &&
		moduleRegistry.settings.get('agents')?.enabled !== false
	);
}

/**
 * Whether custom MCP server tools are available on this instance: the `mcp-servers` module
 * is active and the instance PostHog flag is enabled.
 */
export async function areCustomMcpServerToolsAvailable(
	moduleRegistry: ModuleRegistry,
): Promise<boolean> {
	if (!moduleRegistry.isActive('mcp-servers')) return false;
	const { CustomMcpServersGate } = await import('@n8n/backend-module-mcp-servers');
	return await Container.get(CustomMcpServersGate).isEnabled();
}

/** Whether `setup_credentials` is available: the builder and the instance PostHog flag are on. */
export async function isCredentialSetupAvailable(globalConfig: GlobalConfig): Promise<boolean> {
	if (!globalConfig.endpoints.mcpBuilderEnabled) return false;
	const flag =
		await Container.get(PostHogClient).getFeatureFlagForInstance(MCP_CREDENTIAL_SETUP_FLAG);
	return flag === true;
}

/**
 * Whether `install_community_node` should be registered for this caller.
 *
 * Every condition is checked before registration rather than inside the
 * handler: an unregistered tool is neither listed nor callable, so the agent is
 * never told about a capability that could only refuse. Verified packages must
 * be enabled because only vetted packages are installable, so with the catalog
 * off there is nothing the tool could ever install. When packages are managed
 * declaratively from the environment, `install()` rejects every call, so the
 * tool would exist only to fail.
 *
 * The builder and discovery flags belong here too, not only at the
 * registration site: `McpProtectedResource.getGrantableScopes` offers the
 * matching consent scope through this same predicate, and a scope offered
 * while the tool cannot register would be recorded as a grant that silently
 * becomes install capability the day an operator flips the flag on.
 */
export function isCommunityNodeInstallAvailable(
	moduleRegistry: ModuleRegistry,
	config: Pick<CommunityPackagesConfig, 'enabled' | 'verifiedEnabled'>,
	globalConfig: {
		endpoints: Pick<GlobalConfig['endpoints'], 'mcpBuilderEnabled'>;
		instanceSettingsLoader: Pick<
			GlobalConfig['instanceSettingsLoader'],
			'communityPackagesManagedByEnv'
		>;
	},
	mcpConfig: Pick<McpConfig, 'communityNodeDiscoveryEnabled'>,
	user: AuthPrincipal,
): boolean {
	return (
		globalConfig.endpoints.mcpBuilderEnabled &&
		mcpConfig.communityNodeDiscoveryEnabled &&
		moduleRegistry.isActive('community-packages') &&
		config.enabled &&
		config.verifiedEnabled &&
		!globalConfig.instanceSettingsLoader.communityPackagesManagedByEnv &&
		hasGlobalScope(user, 'communityPackage:install')
	);
}
