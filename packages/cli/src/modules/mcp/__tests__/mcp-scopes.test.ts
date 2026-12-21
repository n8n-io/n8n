import { Container } from '@n8n/di';
import type { Mock } from 'vitest';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import {
	EventService,
	UrlService,
	RoleService,
	FolderFinderService,
	InstanceWriteAccessService,
	ExecutionRedactionServiceProxy,
	WorkflowPublishedDataService,
	AiPreferenceService,
	CredentialsFinderService,
	NodeTypesProxy,
	PostHogClient,
	ProjectScopeService,
	TelemetryProxy,
} from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { EndpointsConfig, ExecutionsConfig, GlobalConfig, WorkflowsConfig } from '@n8n/config';
import {
	GLOBAL_CHAT_USER_ROLE,
	GLOBAL_MEMBER_ROLE,
	GLOBAL_OWNER_ROLE,
	ProjectRepository,
	SharedWorkflowRepository,
	User,
	WorkflowRepository,
} from '@n8n/db';
import { registerWorkflowPreviewApp } from '@n8n/mcp-apps/server';
import { InstanceSettings } from 'n8n-core';

import { CustomMcpServersGate } from '@n8n/backend-module-mcp-servers';
import { McpPostSaveMetricsService } from '../mcp-post-save-metrics.service';
import {
	ACTIVITY_LOG_TOOLS,
	AGENT_TOOLS,
	BUILDER_TOOLS,
	COMMUNITY_PACKAGE_TOOLS,
	CUSTOM_MCP_SERVER_TOOLS,
	getAllowedToolNames,
	INSTANCE_CONTEXT_TOOLS,
	MIGRATION_REPORT_TOOLS,
	SKILL_TOOLS,
	TOOLS_BY_SCOPE,
} from '../mcp-scopes';
import { McpConfig } from '../mcp.config';
import { McpService } from '../mcp.service';
import type { McpFeatureFlags } from '../mcp.service';
import { McpAgentToolsService } from '../tools/agents/agent-tools.service';

import { ActiveExecutions } from '@/active-executions';
import { CollaborationService } from '@/collaboration/collaboration.service';
import { CredentialsService } from '@/credentials/credentials.service';
import { ExecutionListService } from '@/executions/execution-list.service';

import { ExecutionService } from '@/executions/execution.service';
import { BreakingChangeMigrationService } from '@/modules/breaking-changes/breaking-changes.migration.service';
import { MigrationRegistry } from '@/modules/breaking-changes/breaking-changes.migration-registry.service';
import { RuleRegistry } from '@/modules/breaking-changes/breaking-changes.rule-registry.service';
import { MigrationFindingQueryService } from '@/modules/breaking-changes/query/migration-finding-query.service';
import { MigrationFindingSyncService } from '@/modules/breaking-changes/sync/migration-finding-sync.service';
import { MigrationFindingTriageService } from '@/modules/breaking-changes/triage/migration-finding-triage.service';
import { SkillService, SkillSourceService, SkillsGate, SkillSyncGate } from '@/modules/skills';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';
import { DataTableProxyService } from '@n8n/backend-module-data-table';
import { InstanceContextService } from '@/modules/instance-ai/instance-context.service';
import {
	EMPTY_INSTANCE_CONTEXT_TEXT,
	INSTANCE_CONTEXT_RESOURCE_URI,
	NOTHING_EXPOSED_TEXT,
} from '../tools/get-instance-context.tool';
import { WorkflowDependencyQueryService } from '@/modules/workflow-index/workflow-dependency-query.service';
import { NodeCatalogService } from '@/node-catalog';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { FolderService } from '@/services/folder.service';
import { NodeResourceExplorerService } from '@/services/node-resource-explorer.service';
import { ProjectService } from '@/services/project.service.ee';

import { TagService } from '@/services/tag.service';
import { WorkflowRunner } from '@/workflow-runner';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';

import { WorkflowService } from '@/workflows/workflow.service';
import { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';
import { McpPreferencesNoteService } from '../mcp-preferences-note.service';

const report = vi.hoisted(() => ({ target: null as 'v3' | null }));

vi.mock('@n8n/api-types', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/api-types')>()),
	get MIGRATION_REPORT_TARGET_VERSION() {
		return report.target;
	},
}));

vi.mock('@n8n/mcp-apps/server', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/mcp-apps/server')>()),
	registerWorkflowPreviewApp: vi.fn(),
}));

const ALL_MAPPED_TOOLS = new Set(Object.values(TOOLS_BY_SCOPE).flat());

const mcpFeatureFlags = (overrides: Partial<McpFeatureFlags> = {}): McpFeatureFlags => ({
	instanceContextEnabled: false,
	...overrides,
});

/** Reaches the resource's own read callback, which registration assertions never touch. */
const readResourceText = async (server: unknown, uri: string): Promise<string> => {
	const registered = (
		server as {
			_registeredResources: Record<string, { readCallback: () => Promise<unknown> }>;
		}
	)._registeredResources[uri];
	const result = (await registered.readCallback()) as { contents: Array<{ text: string }> };
	return result.contents[0].text;
};

const getRegisteredResourceUris = (server: unknown): Set<string> =>
	new Set(
		Object.keys((server as { _registeredResources: Record<string, unknown> })._registeredResources),
	);

const getRegisteredToolNames = (server: unknown): Set<string> =>
	new Set(Object.keys((server as { _registeredTools: Record<string, unknown> })._registeredTools));

describe('getAllowedToolNames', () => {
	it('keeps credential update and read grants separate', () => {
		expect(getAllowedToolNames(['credential:update'])).toEqual(
			new Set(['update_credential_description']),
		);
		expect(getAllowedToolNames(['credential:read'])).not.toContain('update_credential_description');
	});

	it('returns undefined for non-scope-bearing credentials (full access)', () => {
		expect(getAllowedToolNames(undefined)).toBeUndefined();
	});

	it('returns an empty set for an empty grant', () => {
		expect(getAllowedToolNames([])).toEqual(new Set());
	});

	it('unions the tools of all granted scopes', () => {
		const allowed = getAllowedToolNames(['execution:read', 'tag:read']);
		expect(allowed).toEqual(
			new Set(['get_workflow_execution', 'search_workflow_executions', 'list_workflow_tags']),
		);
	});

	it('resolves the preferences scope to its one tool', () => {
		expect(getAllowedToolNames(['aiPreference:read'])).toEqual(new Set(['get_user_preferences']));
	});

	// The read tool does not ride along on the write grant: the consent screen shows them as
	// two scopes, and a client that may write is expected to hold both.
	it('resolves the preferences write scope to the save, update and undo tools only', () => {
		expect(getAllowedToolNames(['aiPreference:write'])).toEqual(
			new Set(['save_user_preference', 'update_user_preference', 'undo_user_preference']),
		);
	});

	it('ignores unknown scopes', () => {
		expect(getAllowedToolNames(['tool:listWorkflows', 'openid'])).toEqual(new Set());
	});

	it('allows integration updates, publishing and archiving with agent:write', () => {
		const allowed = getAllowedToolNames(['agent:write']);

		expect(allowed).toContain('archive_agent');
		expect(allowed).toContain('update_agent_integration');
		expect(allowed).toContain('publish_agent');
		expect(allowed).toContain('unpublish_agent');
	});

	it('grants only the read skill tools with skill:read', () => {
		expect(getAllowedToolNames(['skill:read'])).toEqual(
			new Set(['search_n8n_skills', 'get_skill', 'list_skill_sources']),
		);
	});

	it('grants the read skill tools with skill:write too', () => {
		expect(getAllowedToolNames(['skill:write'])).toEqual(
			new Set([
				'create_skill',
				'update_skill',
				'delete_skill',
				'search_n8n_skills',
				'get_skill',
				'list_skill_sources',
				'discover_skill_source',
				'import_skills_from_source',
			]),
		);
	});

	it('grants only call_agent with agent:execute', () => {
		expect(getAllowedToolNames(['agent:execute'])).toEqual(new Set(['call_agent']));
	});

	it('exposes the renamed list_n8n_gateway_services tool via credential:read', () => {
		expect(getAllowedToolNames(['credential:read'])).toContain('list_n8n_gateway_services');
	});

	it('resolves the migration report read scope to the two read tools', () => {
		expect(getAllowedToolNames(['breakingChanges:list'])).toEqual(
			new Set(['get_migration_report', 'get_migration_findings']),
		);
	});

	// A fix or a status starts from the findings, so the read tools ride along.
	it('resolves the migration report write scope to the fix and status tools plus the reads', () => {
		expect(getAllowedToolNames(['breakingChanges:migrate'])).toEqual(
			new Set([
				'get_migration_report',
				'get_migration_findings',
				'migrate_workflow',
				'set_migration_finding_status',
			]),
		);
	});

	// A hand fix needs `workflow:write`: the migration scopes must not open general editing.
	it('keeps update_workflow and the workflow reads off the migration report scopes', () => {
		const allowed = getAllowedToolNames(['breakingChanges:list', 'breakingChanges:migrate']);
		expect(allowed).not.toContain('update_workflow');
		expect(allowed).not.toContain('get_workflow_details');
	});

	it('keeps the migration report tools off the workflow scopes', () => {
		const allowed = getAllowedToolNames(['workflow:read', 'workflow:write']);
		for (const name of MIGRATION_REPORT_TOOLS) expect(allowed).not.toContain(name);
	});
});

describe('McpService scope enforcement', () => {
	// A real MCP caller always arrives with its role loaded: `get_user_preferences` and
	// `list_workflow_tags` both read the role to check a scope.
	const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });

	const buildService = ({
		builderEnabled = true,
		foldersLicensed = true,
		instanceAiActive = false,
		breakingChangesActive = false,
		agentsActive = false,
		mcpSettings = { skillsEnabled: true },
		mcpServersActive = false,
		activityLogEnabled = true,
		postHogClient = mockInstance(PostHogClient),
	}: {
		builderEnabled?: boolean;
		foldersLicensed?: boolean;
		instanceAiActive?: boolean;
		breakingChangesActive?: boolean;
		agentsActive?: boolean;
		mcpSettings?: { skillsEnabled: boolean };
		mcpServersActive?: boolean;
		activityLogEnabled?: boolean;
		postHogClient?: PostHogClient;
	} = {}) =>
		new McpService(
			mockLogger(),
			mockInstance(ExecutionsConfig, { mode: 'regular' }),
			mockInstance(InstanceSettings, { hostId: 'test-host-id', instanceId: 'test-instance-id' }),
			mockInstance(WorkflowFinderService),
			mockInstance(WorkflowService),
			mockInstance(UrlService),
			mockInstance(CredentialsService),
			mockInstance(CredentialsFinderService),
			mockInstance(ActiveExecutions),
			mockInstance(GlobalConfig, {
				activityLog: { enabled: activityLogEnabled, retentionDays: 0, maxEntries: 1_000 },
				endpoints: {
					...new EndpointsConfig(),
					webhook: '/webhook',
					webhookTest: '/webhook-test',
					rest: 'rest',
					mcpBuilderEnabled: builderEnabled,
					mcpAppsEnabled: true,
				},
				diagnostics: { enabled: false, frontendConfig: '' },
			}),
			mockInstance(TelemetryProxy),
			mockInstance(WorkflowRunner),
			mockInstance(RoleService),
			mockInstance(ProjectService),
			mockInstance(NodeCatalogService),
			mockInstance(WorkflowCreationService),
			mockInstance(NodeTypesProxy),
			mockInstance(ProjectRepository),
			mockInstance(FolderFinderService),
			mockInstance(SharedWorkflowRepository),
			mockInstance(ExecutionService),
			mockInstance(ExecutionListService),
			mockInstance(DataTableProxyService),
			mockInstance(CollaborationService),
			mockInstance(NodeResourceExplorerService),
			mockInstance(TagService),
			mockInstance(LicenseState, {
				isFoldersLicensed: vi.fn().mockReturnValue(foldersLicensed),
			}),
			postHogClient,
			mockInstance(WorkflowHistoryService),
			mockInstance(WorkflowsConfig),
			mockInstance(WorkflowPublishedDataService),
			mockInstance(ErrorWorkflowValidationService),
			mockInstance(AiGatewayService, {
				isAvailable: vi.fn().mockResolvedValue({ available: false }),
			}),
			mockInstance(McpPostSaveMetricsService),
			mockInstance(ModuleRegistry, {
				isActive: vi
					.fn()
					.mockImplementation(
						(name: string) =>
							(instanceAiActive && name === 'instance-ai') ||
							(agentsActive && name === 'agents') ||
							(breakingChangesActive && name === 'breaking-changes') ||
							(mcpServersActive && name === 'mcp-servers'),
					),
				settings: {
					get: (name: string) =>
						name === 'mcp' ? { preferencesEnabled: true, ...mcpSettings } : undefined,
				} as unknown as ModuleRegistry['settings'],
			}),
			mockInstance(EventService),
			mockInstance(FolderService),
			mockInstance(AiPreferenceService),
			mockInstance(McpConfig, { workflowFormsEnabled: true }),
			mockInstance(ExecutionRedactionServiceProxy),
			mockInstance(InstanceWriteAccessService),
			mockInstance(McpPreferencesNoteService),
			mockInstance(WorkflowPublicationStatusService),
		);

	beforeEach(() => {
		vi.clearAllMocks();
		mockInstance(SkillsGate, { isEnabled: false });
		mockInstance(AiPreferenceSettingsService, { isEnabled: true });
	});

	it.each([false, true])(
		'applies instance protection to registered tools: %s',
		async (readOnly) => {
			const service = buildService();
			vi.mocked(Container.get(InstanceWriteAccessService).isReadOnly).mockReturnValue(readOnly);
			const registeredTools = new Map<
				string,
				{ handler: Mock; invoke: (args: unknown, extra: unknown) => Promise<unknown> }
			>();
			const createRegistrar = service.createToolRegistrar.bind(service);
			vi.spyOn(service, 'createToolRegistrar').mockImplementation((...args) => {
				const register = createRegistrar(...args);
				return (tool) => {
					const handler = vi.fn().mockResolvedValue({ content: [] });
					const registered = register({ ...tool, handler });
					registeredTools.set(tool.name, {
						handler,
						invoke: registered.handler as (args: unknown, extra: unknown) => Promise<unknown>,
					});
					return registered;
				};
			});

			await service.getServer(user, mcpFeatureFlags());

			const blockedTools = new Set([
				'update_credential_description',
				'test_workflow',
				'create_workflow_from_code',
				'update_workflow',
				'archive_workflow',
				'restore_workflow_version',
				'publish_workflow',
				'unpublish_workflow',
				'move_workflows_to_folder',
				'create_folder',
				'update_folder',
				'create_data_table',
				'rename_data_table',
				'add_data_table_column',
				'delete_data_table_column',
				'rename_data_table_column',
				'add_data_table_rows',
				'save_user_preference',
				'update_user_preference',
				'undo_user_preference',
			]);
			for (const name of blockedTools) expect(registeredTools.has(name), name).toBe(true);
			for (const name of ['execute_workflow', 'test_workflow', 'search_workflows']) {
				expect(registeredTools.has(name), name).toBe(true);
			}

			for (const [name, { handler, invoke }] of registeredTools) {
				const args = name === 'execute_workflow' ? { executionMode: 'production' } : {};
				const result = await invoke(args, {});
				if (readOnly && blockedTools.has(name)) {
					expect(result, name).toMatchObject({ isError: true });
					expect(handler, name).not.toHaveBeenCalled();
				} else {
					expect(result, name).toEqual({ content: [] });
					expect(handler, name).toHaveBeenCalledOnce();
				}
			}
		},
	);

	it.each([
		{ scopes: ['credential:update'], expected: true },
		{ scopes: ['credential:read'], expected: false },
		{ scopes: ['credential:read', 'credential:update'], expected: true },
		{ scopes: undefined, expected: true },
	])('gates description updates for $scopes', async ({ scopes, expected }) => {
		const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
			grantedScopes: scopes,
		});
		expect(getRegisteredToolNames(server).has('update_credential_description')).toBe(expected);
	});

	it.each([
		{ scopes: ['credential:read'], expected: true },
		{ scopes: ['credential:update'], expected: false },
		{ scopes: ['workflow:read', 'execution:read'], expected: false },
		{ scopes: undefined, expected: true },
	])(
		'registers the credential test and names it in the instructions for $scopes: $expected',
		async ({ scopes, expected }) => {
			const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
				grantedScopes: scopes,
			});
			const instructions =
				(server as unknown as { server: { _instructions?: string } }).server._instructions ?? '';

			expect(getRegisteredToolNames(server).has('test_credential')).toBe(expected);
			expect(instructions.includes('test_credential')).toBe(expected);
		},
	);

	it('every tool registered by getServer is covered by the scope map (drift guard)', async () => {
		const server = await buildService().getServer(user, mcpFeatureFlags());
		const registered = getRegisteredToolNames(server);

		const unmapped = [...registered].filter((name) => !ALL_MAPPED_TOOLS.has(name));
		expect(unmapped).toEqual([]);
	});

	it('every tool in the scope map is registered when all tools are enabled (drift guard)', async () => {
		const server = await buildService().getServer(user, mcpFeatureFlags());
		const registered = getRegisteredToolNames(server);

		// Agent and skill tools require the agents module (inactive here). The agent
		// tools' own drift guard lives in agent-tools.service.test.ts, and the skill
		// tools are covered by the skill tools tests below. Community-package
		// tools need that module, the verified catalog, and a scope-bearing
		// caller; their registration guard lives in
		// install-community-node.registration.test.ts. Instance-context tools
		// need the `instance-ai` module, inactive here for the same reason.
		// Migration report tools need the `breaking-changes` module; their
		// registration tests are below.
		const unregistered = [...ALL_MAPPED_TOOLS].filter(
			(name) =>
				!registered.has(name) &&
				!AGENT_TOOLS.has(name) &&
				!SKILL_TOOLS.has(name) &&
				!CUSTOM_MCP_SERVER_TOOLS.has(name) &&
				!COMMUNITY_PACKAGE_TOOLS.has(name) &&
				!INSTANCE_CONTEXT_TOOLS.has(name) &&
				!MIGRATION_REPORT_TOOLS.has(name),
		);
		expect(unregistered).toEqual([]);
	});

	it.each([true, false])(
		'registers the skill tools only while the skills gate is on: %s',
		async (skillsEnabled) => {
			mockInstance(SkillService);
			mockInstance(SkillSourceService);
			mockInstance(SkillsGate, { isEnabled: skillsEnabled });
			mockInstance(SkillSyncGate, { isEnabled: true });
			const server = await buildService({
				builderEnabled: false,
				agentsActive: true,
			}).getServer(user, mcpFeatureFlags());
			const registered = getRegisteredToolNames(server);

			expect(registered.has('mutate_agent')).toBe(false);
			expect([...SKILL_TOOLS].filter((name) => registered.has(name))).toEqual(
				skillsEnabled ? [...SKILL_TOOLS] : [],
			);
		},
	);

	it('keeps skill tools when the admin disables the extension between requests', async () => {
		mockInstance(SkillService);
		mockInstance(SkillSourceService);
		mockInstance(SkillsGate, { isEnabled: true });
		mockInstance(SkillSyncGate, { isEnabled: true });
		const mcpSettings = { skillsEnabled: true };
		const service = buildService({ builderEnabled: false, agentsActive: true, mcpSettings });
		const flags = mcpFeatureFlags({ skillsExtensionEnabled: true });
		const before = await service.getServer(user, flags);
		expect(before.server.getCapabilities().extensions).toEqual({
			'io.modelcontextprotocol/skills': {},
		});

		mcpSettings.skillsEnabled = false;
		const after = await service.getServer(user, flags);
		const tools = getRegisteredToolNames(after);
		for (const name of SKILL_TOOLS) expect(tools).toContain(name);
		expect(after.server.getCapabilities().extensions).toBeUndefined();
	});

	it.each([
		['skills on and an API key', true, true, undefined, true],
		['skills on and skill:read', true, true, ['skill:read'], true],
		['skills on and skill:write', true, true, ['skill:write'], true],
		['skills on and no skill scope', true, true, ['workflow:read'], false],
		['skills off', false, true, undefined, false],
		['the feature flag off', true, false, undefined, false],
	])(
		'declares the skills extension with %s',
		async (_, skillsEnabled, skillsExtensionEnabled, grantedScopes, declared) => {
			mockInstance(SkillService);
			mockInstance(SkillSourceService);
			mockInstance(SkillSyncGate, { isEnabled: false });
			mockInstance(SkillsGate, { isEnabled: skillsEnabled });
			const server = await buildService({ builderEnabled: false }).getServer(
				user,
				mcpFeatureFlags({ skillsExtensionEnabled }),
				undefined,
				{ grantedScopes },
			);

			expect(server.server.getCapabilities().extensions).toEqual(
				declared ? { 'io.modelcontextprotocol/skills': {} } : undefined,
			);
		},
	);

	it('registers all context tools and the resource without telemetry', async () => {
		mockInstance(InstanceContextService);
		mockInstance(WorkflowDependencyQueryService);
		const config = mockInstance(GlobalConfig, {
			diagnostics: { enabled: false },
			featureFlags: { override: {} },
		});
		const service = buildService({
			instanceAiActive: true,
			postHogClient: new PostHogClient(mockInstance(InstanceSettings), config),
		});

		const flags = await service.resolveFeatureFlags(user);
		const server = await service.getServer(user, flags);

		const registered = getRegisteredToolNames(server);
		for (const name of INSTANCE_CONTEXT_TOOLS) expect(registered.has(name)).toBe(true);
		expect(getRegisteredResourceUris(server).has(INSTANCE_CONTEXT_RESOURCE_URI)).toBe(true);
	});

	/**
	 * Node usage reads the dependency index, which belongs to no module, so it does not follow the
	 * activity tools off the instance when the AI assistant is disabled.
	 */
	it('keeps the index tools but drops the activity tools when the module is inactive', async () => {
		mockInstance(WorkflowDependencyQueryService);

		const server = await buildService({ instanceAiActive: false }).getServer(
			user,
			mcpFeatureFlags({ instanceContextEnabled: true }),
		);

		const registered = getRegisteredToolNames(server);
		// Driven off the sets so a new tool cannot be added without this case noticing.
		const indexBound = [...INSTANCE_CONTEXT_TOOLS].filter((name) => !ACTIVITY_LOG_TOOLS.has(name));

		expect(indexBound).toEqual(['get_node_usage', 'get_dependencies']);
		for (const name of indexBound) expect(registered).toContain(name);
		for (const name of ACTIVITY_LOG_TOOLS) expect(registered).not.toContain(name);
		expect(getRegisteredResourceUris(server)).not.toContain(INSTANCE_CONTEXT_RESOURCE_URI);
	});

	it('keeps the index tools but drops the activity tools when the activity log is off', async () => {
		mockInstance(InstanceContextService);
		mockInstance(WorkflowDependencyQueryService);

		const server = await buildService({
			instanceAiActive: true,
			activityLogEnabled: false,
		}).getServer(user, mcpFeatureFlags({ instanceContextEnabled: true }));

		const registered = getRegisteredToolNames(server);
		expect(registered).toContain('get_node_usage');
		expect(registered).toContain('get_dependencies');
		for (const name of ACTIVITY_LOG_TOOLS) expect(registered).not.toContain(name);
		expect(getRegisteredResourceUris(server)).not.toContain(INSTANCE_CONTEXT_RESOURCE_URI);
	});

	/** They ride on `workflow:read`, so a grant without it must not reach them. */
	it('withholds them from a grant that does not cover them', async () => {
		mockInstance(InstanceContextService);
		mockInstance(WorkflowDependencyQueryService);

		const server = await buildService({ instanceAiActive: true }).getServer(
			user,
			mcpFeatureFlags({ instanceContextEnabled: true }),
			undefined,
			{ grantedScopes: ['execution:read'] },
		);

		const registered = getRegisteredToolNames(server);
		for (const name of INSTANCE_CONTEXT_TOOLS) expect(registered).not.toContain(name);
	});

	/** The resource is how a client that reads resources gets the opening context without asking. */
	it('registers the instance-context resource alongside the tool', async () => {
		mockInstance(InstanceContextService);
		mockInstance(WorkflowDependencyQueryService);

		const server = await buildService({ instanceAiActive: true }).getServer(
			user,
			mcpFeatureFlags({ instanceContextEnabled: true }),
		);

		expect(getRegisteredResourceUris(server)).toContain(INSTANCE_CONTEXT_RESOURCE_URI);
		expect(getRegisteredToolNames(server)).toContain('get_instance_context');
	});

	it('registers no instance-context resource with the flag off', async () => {
		const server = await buildService({ instanceAiActive: true }).getServer(
			user,
			mcpFeatureFlags({ instanceContextEnabled: false }),
		);

		expect(getRegisteredResourceUris(server)).not.toContain(INSTANCE_CONTEXT_RESOURCE_URI);
	});

	/**
	 * The read callback, not just the registration. It is not a pass-through — it maps an empty
	 * read to its own text and emits its own telemetry — so the two paths can drift silently.
	 */
	it('serves the block through the resource, and the withheld text when nothing is exposed', async () => {
		const instanceContext = mockInstance(InstanceContextService);
		mockInstance(WorkflowDependencyQueryService);

		const server = await buildService({ instanceAiActive: true }).getServer(
			user,
			mcpFeatureFlags({ instanceContextEnabled: true }),
		);

		instanceContext.buildBlock.mockResolvedValue({
			state: 'injected',
			isUpdate: false,
			legs: { inventory: 2, events: 0, runs: 0 },
			block: 'Workflows that already exist here: 2',
			cursor: {
				activityMark: 1,
				activityFloor: 0,
				activityCategories: ['workflow', 'credential'],
				activitySeen: [],
				runsThrough: '2026-09-16T00:00:00.000Z',
			},
		});
		expect(await readResourceText(server, INSTANCE_CONTEXT_RESOURCE_URI)).toBe(
			'Workflows that already exist here: 2',
		);

		// Empty read plus an estate that exists: the client must not be told the instance is empty.
		instanceContext.buildBlock.mockResolvedValue({ state: 'absent', reason: 'empty' });
		instanceContext.hasWithheldWorkflows.mockResolvedValue(true);
		expect(await readResourceText(server, INSTANCE_CONTEXT_RESOURCE_URI)).toBe(
			NOTHING_EXPOSED_TEXT,
		);

		instanceContext.hasWithheldWorkflows.mockResolvedValue(false);
		expect(await readResourceText(server, INSTANCE_CONTEXT_RESOURCE_URI)).toBe(
			EMPTY_INSTANCE_CONTEXT_TEXT,
		);
	});

	/**
	 * The resource carries the same instance data as the tool, so a grant that cannot call the
	 * tool must not be able to read it instead. `registerResource` does no filtering of its own.
	 */
	it('withholds the resource from a grant that does not cover the tool', async () => {
		mockInstance(InstanceContextService);
		mockInstance(WorkflowDependencyQueryService);

		const server = await buildService({ instanceAiActive: true }).getServer(
			user,
			mcpFeatureFlags({ instanceContextEnabled: true }),
			undefined,
			{ grantedScopes: ['execution:read'] },
		);

		expect(getRegisteredToolNames(server)).not.toContain('get_instance_context');
		expect(getRegisteredResourceUris(server)).not.toContain(INSTANCE_CONTEXT_RESOURCE_URI);
	});

	/**
	 * The outer half of the credential gate, observed through `getServer` rather than restated:
	 * a copy of `allowedToolNames?.has('list_credentials') ?? true` in a test would still pass if
	 * the service stopped deriving it, read the wrong tool name, or hard-coded the value.
	 */
	it('derives the credential grant from the token, not from a hard-coded value', async () => {
		const instanceContext = mockInstance(InstanceContextService);
		mockInstance(WorkflowDependencyQueryService);
		instanceContext.listPage.mockResolvedValue({ entries: [], hasMore: false });

		const grantedScopeOf = async (grantedScopes: string[]) => {
			const server = await buildService({ instanceAiActive: true }).getServer(
				user,
				mcpFeatureFlags({ instanceContextEnabled: true }),
				undefined,
				{ grantedScopes },
			);
			const tool = (
				server as unknown as {
					_registeredTools: Record<
						string,
						{ handler: (args: unknown, extra: unknown) => Promise<unknown> }
					>;
				}
			)._registeredTools.get_instance_activity;

			await tool.handler({}, {});
			const call = instanceContext.listPage.mock.calls.at(-1)?.[0];
			return (call?.scope as { credentialGranted: boolean }).credentialGranted;
		};

		expect(await grantedScopeOf(['workflow:read', 'credential:read'])).toBe(true);
		expect(await grantedScopeOf(['workflow:read'])).toBe(false);
	});

	it('BUILDER_TOOLS matches the tools gated behind the builder flag (drift guard)', async () => {
		const withBuilder = getRegisteredToolNames(
			await buildService().getServer(user, mcpFeatureFlags()),
		);
		const withoutBuilder = getRegisteredToolNames(
			await buildService({ builderEnabled: false }).getServer(user, mcpFeatureFlags()),
		);

		const gated = [...withBuilder].filter((name) => !withoutBuilder.has(name)).sort();
		// Community-package tools are builder-gated but register in neither
		// service here, because this harness has the module inactive. Their
		// builder gating is asserted in install-community-node.registration.test.ts.
		const expected = [...BUILDER_TOOLS].filter((name) => !COMMUNITY_PACKAGE_TOOLS.has(name)).sort();
		expect(gated).toEqual(expected);
	});

	describe('get_user_preferences registration', () => {
		it('registers the tool', async () => {
			const server = await buildService().getServer(user, mcpFeatureFlags());

			expect(getRegisteredToolNames(server)).toContain('get_user_preferences');
		});

		// Preferences cover Agents, data tables and folders too, none of which are
		// builder-gated, so the tool must not disappear with the builder.
		it('registers the tool with the builder disabled', async () => {
			const server = await buildService({ builderEnabled: false }).getServer(
				user,
				mcpFeatureFlags(),
			);

			expect(getRegisteredToolNames(server)).toContain('get_user_preferences');
		});

		it('registers no preference tool and drops the instructions while preferences are off', async () => {
			mockInstance(AiPreferenceSettingsService, { isEnabled: false });
			const server = await buildService().getServer(user, mcpFeatureFlags());
			const registered = getRegisteredToolNames(server);
			const instructions =
				(server as unknown as { server: { _instructions?: string } }).server._instructions ?? '';

			expect(
				[
					'get_user_preferences',
					'save_user_preference',
					'update_user_preference',
					'undo_user_preference',
				].filter((name) => registered.has(name)),
			).toEqual([]);
			expect(instructions).not.toContain('get_user_preferences');
		});

		it('is not a builder tool, so it stays out of the builder-gated set', () => {
			expect(BUILDER_TOOLS.has('get_user_preferences')).toBe(false);
		});

		it('is out of reach of a grant that does not hold the preferences scope', async () => {
			const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
				grantedScopes: ['workflow:read', 'workflow:write'],
			});

			expect(getRegisteredToolNames(server)).not.toContain('get_user_preferences');
		});
	});

	describe('preference write tools registration', () => {
		const WRITE_TOOLS = ['save_user_preference', 'update_user_preference', 'undo_user_preference'];

		it('registers the three write tools', async () => {
			const server = await buildService().getServer(user, mcpFeatureFlags());

			for (const name of WRITE_TOOLS) expect(getRegisteredToolNames(server)).toContain(name);
		});

		it('registers them with the builder disabled, like the read tool', async () => {
			const server = await buildService({ builderEnabled: false }).getServer(
				user,
				mcpFeatureFlags(),
			);

			for (const name of WRITE_TOOLS) expect(getRegisteredToolNames(server)).toContain(name);
		});

		// A granted scope set is fixed at authorization, so a client that consented before the
		// write scope existed cannot write until the user consents again.
		it('keeps them out of reach of a grant that holds only the read scope', async () => {
			const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
				grantedScopes: ['aiPreference:read'],
			});

			const registered = getRegisteredToolNames(server);
			expect(registered).toContain('get_user_preferences');
			for (const name of WRITE_TOOLS) expect(registered).not.toContain(name);
		});

		it('registers them, and not the read tool, for a write-only grant', async () => {
			const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
				grantedScopes: ['aiPreference:write'],
			});

			const registered = getRegisteredToolNames(server);
			expect(registered).not.toContain('get_user_preferences');
			for (const name of WRITE_TOOLS) expect(registered).toContain(name);
		});
	});

	it('does not register folder tools when folders are not licensed', async () => {
		const server = await buildService({ foldersLicensed: false }).getServer(
			user,
			mcpFeatureFlags(),
		);
		const registered = getRegisteredToolNames(server);

		expect(registered).not.toContain('search_folders');
		expect(registered).not.toContain('create_folder');
		expect(registered).not.toContain('update_folder');
		expect(registered).not.toContain('move_workflows_to_folder');
		expect(registered).toContain('search_projects');
	});

	it.each([false, true])(
		'gates Agent move registration on the folder license: %s',
		async (foldersLicensed) => {
			mockInstance(McpAgentToolsService, {
				registerTools: vi.fn((registerTool) => {
					for (const name of ['move_agent', 'create_agent']) {
						registerTool({ name, config: {}, handler: vi.fn() });
					}
				}),
			});
			const server = await buildService({ foldersLicensed, agentsActive: true }).getServer(
				user,
				mcpFeatureFlags(),
			);
			const registered = getRegisteredToolNames(server);

			expect(registered.has('move_agent')).toBe(foldersLicensed);
			expect(registered).toContain('create_agent');
		},
	);

	it('registers all tools when no scopes are provided (API keys, legacy tokens)', async () => {
		const service = buildService();
		const unscoped = await service.getServer(user, mcpFeatureFlags());
		const fullyScoped = await service.getServer(user, mcpFeatureFlags(), undefined, {
			grantedScopes: Object.keys(TOOLS_BY_SCOPE),
		});

		expect(getRegisteredToolNames(fullyScoped)).toEqual(getRegisteredToolNames(unscoped));
	});

	it('registers only the tools covered by the granted scopes', async () => {
		const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
			grantedScopes: ['workflow:read'],
		});

		// Instance-context tools ride on this scope but need their own flag and the `instance-ai`
		// module, neither of which is on here.
		expect(getRegisteredToolNames(server)).toEqual(
			new Set(TOOLS_BY_SCOPE['workflow:read'].filter((name) => !INSTANCE_CONTEXT_TOOLS.has(name))),
		);
	});

	it('filters builder tools out of a scope when the builder is disabled', async () => {
		const server = await buildService({ builderEnabled: false }).getServer(
			user,
			mcpFeatureFlags(),
			undefined,
			{ grantedScopes: ['workflow:read'] },
		);

		expect(getRegisteredToolNames(server)).toEqual(
			new Set([
				'search_workflows',
				'get_workflow_details',
				'get_workflow_history',
				'get_workflow_version',
				'get_workflow_versions_diff',
			]),
		);
	});

	it('registers no tools for an empty grant', async () => {
		const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
			grantedScopes: [],
		});

		expect(getRegisteredToolNames(server)).toEqual(new Set());
	});

	it('does not register the MCP app when the create tool is out of scope', async () => {
		const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
			grantedScopes: ['workflow:read'],
		});

		expect(getRegisteredToolNames(server)).not.toContain('create_workflow_from_code');
		expect(registerWorkflowPreviewApp).not.toHaveBeenCalled();
	});

	describe('migration report tools registration', () => {
		const READ_TOOLS = ['get_migration_report', 'get_migration_findings'];
		const WRITE_TOOLS = ['migrate_workflow', 'set_migration_finding_status'];
		const owner = Object.assign(new User(), { id: 'owner-1', role: GLOBAL_OWNER_ROLE });
		const chatUser = Object.assign(new User(), { id: 'chat-1', role: GLOBAL_CHAT_USER_ROLE });

		const getInstructions = (server: unknown) =>
			(server as { server: { _instructions?: string } }).server._instructions ?? '';

		beforeEach(() => {
			report.target = 'v3';
			mockInstance(RuleRegistry);
			mockInstance(MigrationRegistry);
			mockInstance(MigrationFindingSyncService);
			mockInstance(MigrationFindingQueryService);
			mockInstance(MigrationFindingTriageService);
			mockInstance(BreakingChangeMigrationService);
			mockInstance(WorkflowRepository);
		});

		afterEach(() => {
			report.target = null;
		});

		it('registers no migration report tools when there is no migration target', async () => {
			report.target = null;
			const server = await buildService({ breakingChangesActive: true }).getServer(
				owner,
				mcpFeatureFlags(),
			);

			const registered = getRegisteredToolNames(server);
			for (const name of MIGRATION_REPORT_TOOLS) expect(registered).not.toContain(name);
			expect(getInstructions(server)).not.toContain('get_migration_report');
		});

		it('registers all four for an owner while the module serves a report', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				owner,
				mcpFeatureFlags(),
			);

			const registered = getRegisteredToolNames(server);
			for (const name of [...READ_TOOLS, ...WRITE_TOOLS]) expect(registered).toContain(name);
			expect(getInstructions(server)).toContain('get_migration_report');
		});

		it('registers all four for a member, as the REST routes allow', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				user,
				mcpFeatureFlags(),
			);

			const registered = getRegisteredToolNames(server);
			for (const name of [...READ_TOOLS, ...WRITE_TOOLS]) expect(registered).toContain(name);
		});

		it('registers none for a user who cannot read the report', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				chatUser,
				mcpFeatureFlags(),
			);

			const registered = getRegisteredToolNames(server);
			for (const name of MIGRATION_REPORT_TOOLS) expect(registered).not.toContain(name);
			expect(getInstructions(server)).not.toContain('get_migration_report');
		});

		it('registers none while the module is inactive', async () => {
			const server = await buildService({ breakingChangesActive: false }).getServer(
				owner,
				mcpFeatureFlags(),
			);

			const registered = getRegisteredToolNames(server);
			for (const name of MIGRATION_REPORT_TOOLS) expect(registered).not.toContain(name);
		});

		it('keeps them, and the pointer to them, from a grant without the scope', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				owner,
				mcpFeatureFlags(),
				undefined,
				{ grantedScopes: ['workflow:read', 'workflow:write'] },
			);

			const registered = getRegisteredToolNames(server);
			for (const name of MIGRATION_REPORT_TOOLS) expect(registered).not.toContain(name);
			expect(getInstructions(server)).not.toContain('get_migration_report');
		});

		it('registers exactly the four for an owner whose grant holds only the write scope', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				owner,
				mcpFeatureFlags(),
				undefined,
				{ grantedScopes: ['breakingChanges:migrate'] },
			);

			expect(getRegisteredToolNames(server)).toEqual(new Set([...READ_TOOLS, ...WRITE_TOOLS]));
		});

		it('registers only the read tools for an owner whose grant holds only the read scope', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				owner,
				mcpFeatureFlags(),
				undefined,
				{ grantedScopes: ['breakingChanges:list'] },
			);

			expect(getRegisteredToolNames(server)).toEqual(new Set(READ_TOOLS));
		});

		it('registers only the read tools for a member whose grant holds only the read scope', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				user,
				mcpFeatureFlags(),
				undefined,
				{ grantedScopes: ['breakingChanges:list'] },
			);

			expect(getRegisteredToolNames(server)).toEqual(new Set(READ_TOOLS));
		});

		// A grant can outlive the role it was made under, so the role is checked on every request.
		it('registers none for a user who cannot read the report and holds the write scope', async () => {
			const server = await buildService({ breakingChangesActive: true }).getServer(
				chatUser,
				mcpFeatureFlags(),
				undefined,
				{ grantedScopes: ['breakingChanges:migrate'] },
			);

			const registered = getRegisteredToolNames(server);
			for (const name of MIGRATION_REPORT_TOOLS) expect(registered).not.toContain(name);
		});

		it('registers them with the builder disabled', async () => {
			const server = await buildService({
				breakingChangesActive: true,
				builderEnabled: false,
			}).getServer(owner, mcpFeatureFlags());

			const registered = getRegisteredToolNames(server);
			for (const name of MIGRATION_REPORT_TOOLS) expect(registered).toContain(name);
		});
	});

	it('registers the MCP app and the marked create tool when it is in scope', async () => {
		const server = await buildService().getServer(user, mcpFeatureFlags(), undefined, {
			grantedScopes: ['workflow:write'],
		});

		expect(getRegisteredToolNames(server)).toContain('create_workflow_from_code');
		expect(registerWorkflowPreviewApp).toHaveBeenCalledTimes(1);
	});

	describe('custom MCP server tools registration', () => {
		const getInstructions = (server: unknown) =>
			(server as { server: { _instructions?: string } }).server._instructions ?? '';

		beforeEach(() => {
			mockInstance(CustomMcpServersGate).isEnabled.mockResolvedValue(true);
			mockInstance(ProjectScopeService);
			mockInstance(ProjectRepository);
			mockInstance(TelemetryProxy);
			mockInstance(UrlService);
		});

		it('registers all custom MCP server tools when the module is active and flag is on', async () => {
			const server = await buildService({ mcpServersActive: true }).getServer(
				user,
				mcpFeatureFlags(),
			);
			const registered = getRegisteredToolNames(server);

			for (const name of CUSTOM_MCP_SERVER_TOOLS) expect(registered).toContain(name);
			expect(getInstructions(server)).toContain('create_custom_mcp_server');
		});

		it('registers them even when the workflow builder is disabled', async () => {
			const server = await buildService({
				mcpServersActive: true,
				builderEnabled: false,
			}).getServer(user, mcpFeatureFlags());
			const registered = getRegisteredToolNames(server);

			for (const name of CUSTOM_MCP_SERVER_TOOLS) expect(registered).toContain(name);
		});

		it('registers none when the mcp-servers module is inactive', async () => {
			const server = await buildService({ mcpServersActive: false }).getServer(
				user,
				mcpFeatureFlags(),
			);
			const registered = getRegisteredToolNames(server);

			for (const name of CUSTOM_MCP_SERVER_TOOLS) expect(registered).not.toContain(name);
			expect(getInstructions(server)).not.toContain('create_custom_mcp_server');
		});

		it('registers none when the custom MCP servers feature flag is off', async () => {
			mockInstance(CustomMcpServersGate).isEnabled.mockResolvedValue(false);
			const server = await buildService({ mcpServersActive: true }).getServer(
				user,
				mcpFeatureFlags(),
			);
			const registered = getRegisteredToolNames(server);

			for (const name of CUSTOM_MCP_SERVER_TOOLS) expect(registered).not.toContain(name);
			expect(getInstructions(server)).not.toContain('create_custom_mcp_server');
		});

		it('registers only read tools for mcpServer:read and omits builder instructions', async () => {
			const server = await buildService({ mcpServersActive: true }).getServer(
				user,
				mcpFeatureFlags(),
				undefined,
				{ grantedScopes: ['mcpServer:read'] },
			);

			expect(getRegisteredToolNames(server)).toEqual(new Set(TOOLS_BY_SCOPE['mcpServer:read']));
			expect(getInstructions(server)).not.toContain('create_custom_mcp_server');
		});

		it('registers all custom MCP server tools and instructions for mcpServer:write', async () => {
			const server = await buildService({ mcpServersActive: true }).getServer(
				user,
				mcpFeatureFlags(),
				undefined,
				{ grantedScopes: ['mcpServer:write'] },
			);

			expect(getRegisteredToolNames(server)).toEqual(CUSTOM_MCP_SERVER_TOOLS);
			expect(getInstructions(server)).toContain('create_custom_mcp_server');
		});

		it('blocks mutating custom MCP server tools on a read-only instance', async () => {
			const service = buildService({ mcpServersActive: true });
			vi.mocked(Container.get(InstanceWriteAccessService).isReadOnly).mockReturnValue(true);
			const registeredTools = new Map<
				string,
				{ handler: Mock; invoke: (args: unknown, extra: unknown) => Promise<unknown> }
			>();
			const createRegistrar = service.createToolRegistrar.bind(service);
			vi.spyOn(service, 'createToolRegistrar').mockImplementation((...args) => {
				const register = createRegistrar(...args);
				return (tool) => {
					const handler = vi.fn().mockResolvedValue({ content: [] });
					const registered = register({ ...tool, handler });
					registeredTools.set(tool.name, {
						handler,
						invoke: registered.handler as (args: unknown, extra: unknown) => Promise<unknown>,
					});
					return registered;
				};
			});

			await service.getServer(user, mcpFeatureFlags(), undefined, {
				grantedScopes: ['mcpServer:write'],
			});

			const readOnlyTools = new Set([
				'list_custom_mcp_servers',
				'get_custom_mcp_server',
				'list_custom_mcp_server_tool_candidates',
			]);
			for (const [name, { handler, invoke }] of registeredTools) {
				const result = await invoke({}, {});
				if (readOnlyTools.has(name)) {
					expect(result, name).toEqual({ content: [] });
					expect(handler, name).toHaveBeenCalledOnce();
				} else {
					expect(result, name).toMatchObject({ isError: true });
					expect(handler, name).not.toHaveBeenCalled();
				}
			}
		});
	});
});
