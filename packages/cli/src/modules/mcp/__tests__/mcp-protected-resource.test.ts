import type { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import { User } from '@n8n/db';
import * as permissions from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

const report = vi.hoisted(() => ({ target: null as 'v3' | null }));

vi.mock('@n8n/api-types', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/api-types')>()),
	get MIGRATION_REPORT_TARGET_VERSION() {
		return report.target;
	},
}));

vi.mock('@n8n/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof permissions>()),
	hasGlobalScope: vi.fn(),
}));

const hasGlobalScope = vi.mocked(permissions.hasGlobalScope);

/** The role holds every global scope except the ones listed. */
const denyGlobalScopes = (...denied: string[]) =>
	hasGlobalScope.mockImplementation((_user, scope) =>
		[scope].flat().every((s) => !denied.includes(s)),
	);

import type { McpConfig } from '../mcp.config';
import type { McpSettingsService } from '../mcp.settings.service';
import { PostHogClient, type UrlService } from '@n8n/backend-services';

import { CustomMcpServersGate } from '@n8n/backend-module-mcp-servers';
import { Container } from '@n8n/di';

import { CommunityPackagesConfig } from '@/modules/community-packages/community-packages.config';
import { SkillsGate, SkillSyncGate } from '@/modules/skills';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';

import { ACTIVITY_LOG_TOOLS, INSTANCE_CONTEXT_TOOLS } from '../mcp-scopes';
import { McpProtectedResource } from '../mcp-protected-resource';

const makeGlobalConfig = ({
	builderEnabled = true,
	managedByEnv = false,
	activityLogEnabled = true,
} = {}) =>
	({
		activityLog: { enabled: activityLogEnabled },
		endpoints: { mcpBuilderEnabled: builderEnabled, mcpAppsEnabled: true },
		instanceSettingsLoader: { communityPackagesManagedByEnv: managedByEnv },
	}) as unknown as GlobalConfig;

describe('McpProtectedResource', () => {
	const urlService = mock<UrlService>();
	const mcpSettingsService = mock<McpSettingsService>();
	const mcpConfig = mock<McpConfig>();
	const moduleRegistry = mock<ModuleRegistry>({ settings: mock<ModuleRegistry['settings']>() });
	const licenseState = mock<LicenseState>();
	const postHogClient = mock<PostHogClient>();
	const globalConfig = makeGlobalConfig();
	const resource = new McpProtectedResource(
		urlService,
		mcpSettingsService,
		mcpConfig,
		globalConfig,
		moduleRegistry,
		licenseState,
	);

	function mockModuleSettings(overrides: Record<string, Record<string, unknown>>) {
		const settings: Record<string, Record<string, unknown>> = {
			mcp: { preferencesEnabled: true },
			...overrides,
		};
		vi.mocked(moduleRegistry.settings.get).mockImplementation((name) => settings[name]);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		report.target = null;
		mcpConfig.baseUrl = '';
		mcpConfig.workflowFormsEnabled = true;
		globalConfig.endpoints.mcpAppsEnabled = true;
		moduleRegistry.isActive.mockReturnValue(true);
		mockModuleSettings({});
		licenseState.isFoldersLicensed.mockReturnValue(true);
		Container.set(
			CommunityPackagesConfig,
			mock<CommunityPackagesConfig>({ enabled: true, verifiedEnabled: true }),
		);
		Container.set(PostHogClient, postHogClient);
		Container.set(SkillsGate, mock<SkillsGate>({ isEnabled: true }));
		Container.set(SkillSyncGate, mock<SkillSyncGate>({ isEnabled: true }));
		Container.set(
			AiPreferenceSettingsService,
			mock<AiPreferenceSettingsService>({ isEnabled: true }),
		);
		Container.set(
			CustomMcpServersGate,
			mock<CustomMcpServersGate>({ isEnabled: vi.fn().mockResolvedValue(true) }),
		);
	});

	describe('getScopeTools', () => {
		it.each([
			[true, true],
			['variant', false],
			[undefined, false],
		])('with the credential setup flag %j, lists the tool: %j', async (flag, listed) => {
			postHogClient.getFeatureFlagForInstance.mockResolvedValue(flag);

			const tools = (await resource.getScopeTools())['workflow:write'];

			expect(tools.includes('setup_credentials')).toBe(listed);
		});

		it('lists the workflow form tools only while forms and MCP Apps are on', async () => {
			expect((await resource.getScopeTools())['workflow:execute']).toEqual(
				expect.arrayContaining(['open_workflow_form', 'submit_workflow_form']),
			);

			mcpConfig.workflowFormsEnabled = false;
			expect((await resource.getScopeTools())['workflow:execute']).not.toContain(
				'open_workflow_form',
			);

			mcpConfig.workflowFormsEnabled = true;
			globalConfig.endpoints.mcpAppsEnabled = false;
			expect((await resource.getScopeTools())['workflow:execute']).not.toContain(
				'submit_workflow_form',
			);
		});

		it('lists description updates', async () => {
			expect((await resource.getScopeTools())['credential:update']).toEqual([
				'update_credential_description',
			]);
		});

		it('withholds Agent scopes and tools when Agents is disabled', async () => {
			mockModuleSettings({ agents: { enabled: false } });
			const scopeTools = await resource.getScopeTools();
			expect(resource.scopes).not.toContain('agent:read');
			expect(resource.scopes).not.toContain('agent:write');
			expect(scopeTools['agent:read']).toBeUndefined();
		});

		it('withholds skill scopes and tools while the skills gate is off', async () => {
			Container.set(SkillsGate, mock<SkillsGate>({ isEnabled: false }));

			expect(resource.scopes).toContain('agent:read');
			expect(resource.scopes).not.toContain('skill:read');
			expect(resource.scopes).not.toContain('skill:write');
			expect(await resource.getScopeTools()).not.toHaveProperty('skill:read');
		});

		it('lists the skill source tools while Skill Sync is on for the instance', async () => {
			const scopeTools = await resource.getScopeTools();

			expect(scopeTools['skill:read']).toEqual([
				'search_n8n_skills',
				'get_skill',
				'list_skill_sources',
			]);
			expect(scopeTools['skill:write']).toEqual(
				expect.arrayContaining(['discover_skill_source', 'import_skills_from_source']),
			);
		});

		it('withholds the skill source tools while Skill Sync is off for the instance', async () => {
			Container.set(SkillSyncGate, mock<SkillSyncGate>({ isEnabled: false }));

			const scopeTools = await resource.getScopeTools();

			expect(scopeTools['skill:read']).toEqual(['search_n8n_skills', 'get_skill']);
			expect(scopeTools['skill:write']).toEqual([
				'create_skill',
				'update_skill',
				'delete_skill',
				'search_n8n_skills',
				'get_skill',
			]);
		});

		it('withholds preference scopes while the MCP Preferences switch is off', () => {
			mockModuleSettings({ mcp: { preferencesEnabled: false } });

			expect(resource.scopes).not.toContain('aiPreference:read');
			expect(resource.scopes).not.toContain('aiPreference:write');
			expect(resource.scopes).toContain('skill:read');
		});

		it('withholds preference scopes while the instance preferences switch is off', () => {
			Container.set(
				AiPreferenceSettingsService,
				mock<AiPreferenceSettingsService>({ isEnabled: false }),
			);

			expect(resource.scopes).not.toContain('aiPreference:read');
			expect(resource.scopes).not.toContain('aiPreference:write');
			expect(resource.scopes).toContain('skill:read');
		});

		it('keeps skill scopes when Agents is disabled', () => {
			mockModuleSettings({ agents: { enabled: false } });

			expect(resource.scopes).not.toContain('agent:read');
			expect(resource.scopes).toContain('skill:read');
			expect(resource.scopes).toContain('skill:write');
		});

		it('should expose the full tool mapping when all features are enabled', async () => {
			const scopeTools = await resource.getScopeTools();

			expect(resource.scopes).toContain('agent:read');
			expect(resource.scopes).toContain('agent:write');
			expect(scopeTools['workflow:read']).toContain('search_workflows');
			expect(scopeTools['workflow:read']).toContain('search_nodes');
			expect(scopeTools['agent:read']).toContain('search_agents');
			expect(scopeTools['skill:read']).toContain('search_n8n_skills');
			expect(scopeTools['skill:write']).toContain('create_skill');
			expect(scopeTools['tag:read']).toContain('list_workflow_tags');
		});

		/** Consent must not advertise a tool that `tools/list` will not carry. */
		it('advertises the instance-context tools while the module is active', async () => {
			moduleRegistry.isActive.mockReturnValue(true);

			const scopeTools = await resource.getScopeTools();

			for (const tool of INSTANCE_CONTEXT_TOOLS) {
				expect(scopeTools['workflow:read']).toContain(tool);
			}
		});

		it('keeps only the index tools in consent when the module is inactive', async () => {
			moduleRegistry.isActive.mockImplementation((name) => name !== 'instance-ai');

			const scopeTools = await resource.getScopeTools();

			for (const tool of ACTIVITY_LOG_TOOLS) {
				expect(scopeTools['workflow:read']).not.toContain(tool);
			}
			expect(scopeTools['workflow:read']).toContain('get_node_usage');
			expect(scopeTools['workflow:read']).toContain('get_dependencies');
			// Unrelated entries under the same scope are untouched.
			expect(scopeTools['workflow:read']).toContain('search_workflows');
		});

		it('keeps only the index tools in consent when the activity log is off', async () => {
			const scopeTools = await new McpProtectedResource(
				urlService,
				mcpSettingsService,
				mcpConfig,
				makeGlobalConfig({ activityLogEnabled: false }),
				moduleRegistry,
				licenseState,
			).getScopeTools();

			for (const tool of ACTIVITY_LOG_TOOLS) {
				expect(scopeTools['workflow:read']).not.toContain(tool);
			}
			expect(scopeTools['workflow:read']).toContain('get_node_usage');
			expect(scopeTools['workflow:read']).toContain('get_dependencies');
		});

		it('should drop tools this instance does not expose', async () => {
			const limitedResource = new McpProtectedResource(
				urlService,
				mcpSettingsService,
				mcpConfig,
				makeGlobalConfig({ builderEnabled: false }),
				moduleRegistry,
				licenseState,
			);

			const scopeTools = await limitedResource.getScopeTools();

			expect(limitedResource.scopes).not.toContain('agent:read');
			expect(limitedResource.scopes).not.toContain('agent:write');
			expect(scopeTools['workflow:read']).toContain('search_workflows');
			// builder-only tools are hidden when the builder is off
			expect(scopeTools['workflow:read']).not.toContain('search_nodes');
			expect(scopeTools['workflow:write']).not.toContain('create_workflow_from_code');
			expect(scopeTools['project:read']).toEqual([]);
			expect(scopeTools['agent:read']).toBeUndefined();
			expect(scopeTools['agent:write']).toBeUndefined();
		});

		it('should drop folder tools when folders are not licensed', async () => {
			licenseState.isFoldersLicensed.mockReturnValue(false);

			const scopeTools = await resource.getScopeTools();

			expect(scopeTools['project:write']).not.toContain('create_folder');
			expect(scopeTools['project:write']).not.toContain('update_folder');
			expect(scopeTools['workflow:write']).not.toContain('move_workflows_to_folder');
			expect(scopeTools['agent:write']).not.toContain('move_agent');
			expect(scopeTools['project:write']).not.toContain('search_folders');
			expect(scopeTools['project:read']).not.toContain('search_folders');
			expect(scopeTools['project:read']).toContain('search_projects');
		});

		it('advertises the preferences scope with its one tool', async () => {
			expect(resource.scopes).toContain('aiPreference:read');
			expect((await resource.getScopeTools())['aiPreference:read']).toEqual([
				'get_user_preferences',
			]);
		});

		it('advertises the preferences write scope with its three tools', async () => {
			expect(resource.scopes).toContain('aiPreference:write');
			expect((await resource.getScopeTools())['aiPreference:write']).toEqual([
				'save_user_preference',
				'update_user_preference',
				'undo_user_preference',
			]);
		});

		// The flag is per-user PostHog and unreachable from the descriptor, so the scope is
		// offered to everyone; granting it yields no tool until the flag is on.
		it('keeps advertising the preferences scope regardless of the builder', async () => {
			const withoutBuilder = new McpProtectedResource(
				urlService,
				mcpSettingsService,
				mcpConfig,
				makeGlobalConfig({ builderEnabled: false }),
				moduleRegistry,
				licenseState,
			);

			expect((await withoutBuilder.getScopeTools())['aiPreference:read']).toEqual([
				'get_user_preferences',
			]);
		});

		it('should drop agent scopes and tools when the agents module is inactive', async () => {
			moduleRegistry.isActive.mockReturnValue(false);

			expect(resource.scopes).not.toContain('agent:read');
			expect(resource.scopes).not.toContain('agent:write');
			expect(await resource.getScopeTools()).not.toHaveProperty('agent:read');
			expect(await resource.getScopeTools()).not.toHaveProperty('agent:write');
		});

		it('exposes custom MCP server scopes and tools when the module is active and flag is on', async () => {
			const scopeTools = await resource.getScopeTools();

			expect(resource.scopes).toContain('mcpServer:read');
			expect(resource.scopes).toContain('mcpServer:write');
			expect(scopeTools['mcpServer:read']).toEqual([
				'list_custom_mcp_servers',
				'get_custom_mcp_server',
			]);
			expect(scopeTools['mcpServer:write']).toEqual(
				expect.arrayContaining([
					'list_custom_mcp_servers',
					'get_custom_mcp_server',
					'create_custom_mcp_server',
					'publish_custom_mcp_server',
					'unpublish_custom_mcp_server',
					'add_custom_mcp_server_workflow_tools',
				]),
			);
		});

		it('withholds custom MCP server scopes and tools when the flag is off', async () => {
			Container.set(
				CustomMcpServersGate,
				mock<CustomMcpServersGate>({ isEnabled: vi.fn().mockResolvedValue(false) }),
			);

			const advertisedScopes = await resource.getAdvertisedScopes();
			const scopeTools = await resource.getScopeTools();

			expect(advertisedScopes).not.toContain('mcpServer:read');
			expect(advertisedScopes).not.toContain('mcpServer:write');
			expect(scopeTools).not.toHaveProperty('mcpServer:read');
			expect(scopeTools).not.toHaveProperty('mcpServer:write');
		});

		it('advertises custom MCP server scopes when the module is active and flag is on', async () => {
			const advertisedScopes = await resource.getAdvertisedScopes();

			expect(advertisedScopes).toContain('mcpServer:read');
			expect(advertisedScopes).toContain('mcpServer:write');
		});

		it('drops custom MCP server scopes when the mcp-servers module is inactive', async () => {
			moduleRegistry.isActive.mockImplementation((name) => name !== 'mcp-servers');

			expect(resource.scopes).not.toContain('mcpServer:read');
			expect(resource.scopes).not.toContain('mcpServer:write');
			expect(await resource.getAdvertisedScopes()).not.toContain('mcpServer:read');
			expect(await resource.getAdvertisedScopes()).not.toContain('mcpServer:write');
			expect(await resource.getScopeTools()).not.toHaveProperty('mcpServer:read');
			expect(await resource.getScopeTools()).not.toHaveProperty('mcpServer:write');
		});
	});

	describe('getResourceUrl', () => {
		it('should append the MCP resource path to the instance base URL', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
			expect(resource.getResourceUrl()).toBe('https://n8n.example.com/mcp-server/http');
		});

		it('should preserve a subpath in the base URL', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://example.com/n8n');
			expect(resource.getResourceUrl()).toBe('https://example.com/n8n/mcp-server/http');
		});

		it('should strip a trailing slash from the base URL', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://example.com/n8n/');
			expect(resource.getResourceUrl()).toBe('https://example.com/n8n/mcp-server/http');
		});
	});

	describe('getProtectedResourceMetadataUrl', () => {
		it('should insert the well-known prefix before the resource path (RFC 9728)', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
			expect(resource.getProtectedResourceMetadataUrl()).toBe(
				'https://n8n.example.com/.well-known/oauth-protected-resource/mcp-server/http',
			);
		});

		it('should preserve a subpath in the base URL', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://example.com/n8n');
			expect(resource.getProtectedResourceMetadataUrl()).toBe(
				'https://example.com/.well-known/oauth-protected-resource/n8n/mcp-server/http',
			);
		});

		it('should derive from the configured MCP base URL when set', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
			mcpConfig.baseUrl = 'https://n8n-mcp.example.com';
			expect(resource.getProtectedResourceMetadataUrl()).toBe(
				'https://n8n-mcp.example.com/.well-known/oauth-protected-resource/mcp-server/http',
			);
		});
	});

	describe('getAudiences', () => {
		it('should accept the canonical resource URL and the legacy audience', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
			expect(resource.getAudiences()).toEqual([
				'https://n8n.example.com/mcp-server/http',
				'mcp-server-api',
			]);
		});
	});

	describe('isAvailable', () => {
		it.each([true, false])(
			'should follow the instance MCP access setting (%s)',
			async (enabled) => {
				mcpSettingsService.getEnabled.mockResolvedValue(enabled);

				await expect(resource.isAvailable()).resolves.toBe(enabled);
				await expect(resource.authorize(mock())).resolves.toBe(enabled);
			},
		);
	});

	describe('getAllowedRedirectUris', () => {
		it('should delegate to the MCP settings service', async () => {
			mcpSettingsService.getAllowedRedirectUris.mockResolvedValue(['https://example.com/callback']);
			await expect(resource.getAllowedRedirectUris()).resolves.toEqual([
				'https://example.com/callback',
			]);
		});
	});

	it('should be the default audience for resource-less token requests', () => {
		expect(resource.isDefault).toBe(true);
	});

	describe('with a dedicated MCP base URL (split-hostname deployments)', () => {
		beforeEach(() => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
			mcpConfig.baseUrl = 'https://n8n-mcp.example.com';
		});

		it('should use the configured base URL as the canonical resource', () => {
			expect(resource.getResourceUrl()).toBe('https://n8n-mcp.example.com/mcp-server/http');
		});

		it('should keep serving the instance-base-URL-derived resource', () => {
			expect(resource.getResourceUrls()).toEqual([
				'https://n8n-mcp.example.com/mcp-server/http',
				'https://n8n.example.com/mcp-server/http',
			]);
		});

		it('should accept audiences for both resource URLs plus the legacy audience', () => {
			expect(resource.getAudiences()).toEqual([
				'https://n8n-mcp.example.com/mcp-server/http',
				'https://n8n.example.com/mcp-server/http',
				'mcp-server-api',
			]);
		});

		it('should collapse to a single resource URL when unset', () => {
			mcpConfig.baseUrl = '';
			expect(resource.getResourceUrls()).toEqual(['https://n8n.example.com/mcp-server/http']);
		});
	});

	describe('getGrantableScopes', () => {
		const user = Object.assign(new User(), { id: 'user-1' });

		it('offers the install scope to a user whose role allows installing', async () => {
			hasGlobalScope.mockReturnValue(true);

			expect(await resource.getGrantableScopes(user)).toContain('communityPackage:install');
		});

		it('withholds the install scope from a user whose role does not allow installing', async () => {
			// Otherwise a member could tick a box that records a grant which can
			// never do anything, because install_community_node is never registered
			// for them.
			denyGlobalScopes('communityPackage:install');

			const scopes = await resource.getGrantableScopes(user);

			expect(scopes).not.toContain('communityPackage:install');
			expect(scopes.length).toBe(resource.scopes.length - 1);
		});

		it('keys off the global scope, not a role name, so custom roles work', async () => {
			hasGlobalScope.mockReturnValue(false);

			await resource.getGrantableScopes(user);

			expect(hasGlobalScope).toHaveBeenCalledWith(user, 'communityPackage:install');
		});

		it('narrows only the install scope, leaving every other scope grantable', async () => {
			denyGlobalScopes('communityPackage:install');

			const scopes = await resource.getGrantableScopes(user);

			expect(scopes).toEqual(resource.scopes.filter((s) => s !== 'communityPackage:install'));
		});

		it('withholds the install scope when verified packages are off, whatever the role', async () => {
			// The screen pre-checks every offered scope on first consent, so
			// offering one the tool cannot honour records a dead grant. This tracks
			// full tool availability, not just the caller's role.
			hasGlobalScope.mockReturnValue(true);
			Container.set(
				CommunityPackagesConfig,
				mock<CommunityPackagesConfig>({ enabled: true, verifiedEnabled: false }),
			);

			expect(await resource.getGrantableScopes(user)).not.toContain('communityPackage:install');
		});

		it('withholds the install scope when packages are managed from the environment', async () => {
			hasGlobalScope.mockReturnValue(true);
			const envManaged = new McpProtectedResource(
				urlService,
				mcpSettingsService,
				mcpConfig,
				makeGlobalConfig({ managedByEnv: true }),
				moduleRegistry,
				licenseState,
			);

			expect(await envManaged.getGrantableScopes(user)).not.toContain('communityPackage:install');
		});

		it('still advertises the install scope in discovery, which is unauthenticated', () => {
			hasGlobalScope.mockReturnValue(false);

			// `scopes` describes what the resource supports; only the consent
			// screen narrows to the caller.
			expect(resource.scopes).toContain('communityPackage:install');
		});

		describe('preference scopes', () => {
			beforeEach(() => {
				hasGlobalScope.mockReturnValue(true);
			});

			it('offers both preference scopes', async () => {
				const scopes = await resource.getGrantableScopes(user);

				expect(scopes).toContain('aiPreference:read');
				expect(scopes).toContain('aiPreference:write');
			});

			it('keeps the preference scopes when the install scope is narrowed', async () => {
				denyGlobalScopes('communityPackage:install');

				const scopes = await resource.getGrantableScopes(user);

				expect(scopes).toEqual(resource.scopes.filter((s) => s !== 'communityPackage:install'));
			});

			it('advertises the preference scopes in discovery, which is unauthenticated', () => {
				expect(resource.scopes).toContain('aiPreference:read');
				expect(resource.scopes).toContain('aiPreference:write');
			});
		});

		describe('migration report scopes', () => {
			const READ_TOOLS = ['get_migration_report', 'get_migration_findings'];
			const ALL_TOOLS = [...READ_TOOLS, 'migrate_workflow', 'set_migration_finding_status'];

			beforeEach(() => {
				report.target = 'v3';
			});

			it('offers both to a user whose role holds both permissions', async () => {
				hasGlobalScope.mockReturnValue(true);

				const scopes = await resource.getGrantableScopes(user);

				expect(scopes).toContain('breakingChanges:list');
				expect(scopes).toContain('breakingChanges:migrate');
			});

			it('offers both to a user who can read the report, as the REST routes do', async () => {
				denyGlobalScopes('breakingChanges:migrate');

				const scopes = await resource.getGrantableScopes(user);

				expect(scopes).toContain('breakingChanges:list');
				expect(scopes).toContain('breakingChanges:migrate');
			});

			it('offers neither to a user who cannot read the report', async () => {
				denyGlobalScopes('breakingChanges:list');

				const scopes = await resource.getGrantableScopes(user);

				expect(scopes).not.toContain('breakingChanges:list');
				expect(scopes).not.toContain('breakingChanges:migrate');
				expect(hasGlobalScope).toHaveBeenCalledWith(user, 'breakingChanges:list');
			});

			it.each([
				{ reason: 'the module is inactive', moduleActive: false, target: 'v3' },
				{ reason: 'there is no migration target', moduleActive: true, target: null },
			] as const)('drops both scopes everywhere when $reason', async ({ moduleActive, target }) => {
				report.target = target;
				hasGlobalScope.mockReturnValue(true);
				moduleRegistry.isActive.mockImplementation(
					(name) => name !== 'breaking-changes' || moduleActive,
				);

				const scopeTools = await resource.getScopeTools();
				const grantableScopes = await resource.getGrantableScopes(user);
				for (const scope of ['breakingChanges:list', 'breakingChanges:migrate']) {
					expect(resource.scopes).not.toContain(scope);
					expect(grantableScopes).not.toContain(scope);
					expect(scopeTools).not.toHaveProperty([scope]);
				}
			});

			it('lists the tools of each on the consent screen while the module is active', async () => {
				expect(await resource.getScopeTools()).toMatchObject({
					'breakingChanges:list': READ_TOOLS,
					'breakingChanges:migrate': ALL_TOOLS,
				});
			});
		});

		describe('custom MCP server scopes', () => {
			beforeEach(() => {
				hasGlobalScope.mockReturnValue(true);
			});

			it('offers both scopes when the module is active and the flag is on', async () => {
				const scopes = await resource.getGrantableScopes(user);

				expect(scopes).toContain('mcpServer:read');
				expect(scopes).toContain('mcpServer:write');
			});

			it('withholds both scopes at consent when the feature flag is off', async () => {
				Container.set(
					CustomMcpServersGate,
					mock<CustomMcpServersGate>({ isEnabled: vi.fn().mockResolvedValue(false) }),
				);

				const scopes = await resource.getGrantableScopes(user);

				expect(scopes).not.toContain('mcpServer:read');
				expect(scopes).not.toContain('mcpServer:write');
			});
		});
	});

	it('is served on the instance-mcp surface', () => {
		expect(resource.surface).toBe('instance-mcp');
	});
});
