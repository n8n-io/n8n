import { MCP_SKILLS_EXTENSION_FLAG } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import { CustomMcpServersGate } from '@n8n/backend-module-mcp-servers';
import { InstanceWriteAccessService, type PostHogClient } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { McpAvailability, type Caller } from '../availability';
import { Catalog } from '../catalog';
import { McpProtectedResource } from '../mcp-protected-resource';
import type { McpSettingsService } from '../mcp.settings.service';
import type { Operation } from '../operation';

import { AgentsSettingsService } from '@/modules/agents';
import { KnowledgeAvailabilityService } from '@/modules/knowledge';
import { SkillsGate } from '@/modules/skills';

vi.mock('@/modules/agents', () => ({ AgentsSettingsService: class {} }));
vi.mock('@/modules/knowledge', () => ({ KnowledgeAvailabilityService: class {} }));
vi.mock('@/modules/skills', () => ({ SkillsGate: class {} }));
vi.mock('@n8n/backend-module-mcp-servers', () => ({ CustomMcpServersGate: class {} }));

const writes = mockInstance(InstanceWriteAccessService);
const agents = mockInstance(AgentsSettingsService);
const knowledge = mockInstance(KnowledgeAvailabilityService);
const servers = mockInstance(CustomMcpServersGate);
const skills = mockInstance(SkillsGate, { isEnabled: true });

function action(name: string, scope: Operation['scope'], direct = false): Operation {
	return {
		name,
		scope,
		direct,
		description: name,
		risk: 'read',
		schema: {},
		invoke: async () => name,
	};
}

const operations = [
	action('list_workflows', 'workflow:list', true),
	action('list_agents', 'agent:list', true),
	action('get_agent', 'agent:read', true),
	action('list_skills', 'skill:list'),
	action('get_instance_context', { anyOf: ['skill:list', 'project:list'] }, true),
	action('list_servers', { editor: 'mcpServer:list' }),
	action('get_knowledge_state', { editor: 'knowledge:read' }),
	action('get_collection', { editor: 'knowledge:read' }),
	action('list_collections', { editor: 'knowledge:list' }),
	action('publish_app', { editor: 'app:update' }),
];
const catalog = new Catalog(operations);

function setup() {
	const modules = mock<ModuleRegistry>();
	modules.isActive.mockReturnValue(true);
	const settings = mock<McpSettingsService>();
	settings.getSettings.mockResolvedValue({
		mcpAccessEnabled: true,
		skillsEnabled: true,
		preferencesEnabled: false,
		autoExposeNewWorkflows: false,
	});
	const flags = mock<PostHogClient>();
	flags.getFeatureFlags.mockResolvedValue({ [MCP_SKILLS_EXTENSION_FLAG]: true });
	const resource = new McpProtectedResource(mock(), settings, mock(), mock(), modules, mock());
	resource.registerOperations(operations);
	const availability = new McpAvailability(modules, settings, flags, resource);
	const caller: Caller = {
		user: new User(),
		scopes: ['workflow:list', 'skill:list', 'agent:list', 'agent:read'],
		editorScopes: ['mcpServer:list', 'knowledge:read', 'knowledge:list'],
	};
	async function request(body: unknown, grant = caller) {
		const effective = await availability.forRequest(body, grant);
		return { ...effective, ctx: {}, signal: new AbortController().signal };
	}
	return { caller, request, settings, flags };
}

beforeEach(() => {
	vi.clearAllMocks();
	writes.isReadOnly.mockReturnValue(false);
	agents.getEnabled.mockResolvedValue(true);
	servers.isEnabled.mockResolvedValue(true);
	knowledge.isCollectionsEnabled.mockResolvedValue(true);
	Object.assign(skills, { isEnabled: true });
});

it('keeps reads but stops direct and routed edits when an instance becomes read-only', async () => {
	const { request } = setup();
	const call = await request({ method: 'tools/list' });
	const edits = new Catalog([
		action('list', 'workflow:list', true),
		{ ...action('save', 'workflow:list', true), risk: 'write' },
		{ ...action('remove', 'workflow:list'), risk: 'destructive' },
	]);
	expect(edits.tools(call).map((tool) => tool.name)).toContain('save');
	writes.isReadOnly.mockReturnValue(true);
	expect(edits.tools(call).map((tool) => tool.name)).toEqual(['list', 'discover_operations']);
	await expect(edits.execute(call, 'save', {})).rejects.toThrow('not available');
	await expect(
		edits.execute(call, 'destructive_operation', { name: 'remove', input: {} }),
	).rejects.toThrow('not available');
	await expect(edits.execute(call, 'list', {})).resolves.toBe('list');
});

it('checks the current user before including skills in a direct tool with mixed grants', async () => {
	const { request, flags } = setup();
	flags.getFeatureFlags.mockImplementation(async ({ id }) => ({
		[MCP_SKILLS_EXTENSION_FLAG]: id === 'eligible',
	}));
	const context = async (id: string) =>
		await request(
			{ method: 'tools/call', params: { name: 'get_instance_context' } },
			{ user: mock<User>({ id }), scopes: ['project:list', 'skill:list'] },
		);

	expect((await context('eligible')).scopes).toEqual(['project:list', 'skill:list']);
	expect((await context('other')).scopes).toEqual(['project:list']);
});

it.each(['gate', 'setting'])('skips the skills rollout when the %s is off', async (off) => {
	const { request, settings, flags } = setup();
	if (off === 'gate') Object.assign(skills, { isEnabled: false });
	if (off === 'setting') {
		settings.getSettings.mockResolvedValue({
			mcpAccessEnabled: true,
			skillsEnabled: false,
			preferencesEnabled: false,
			autoExposeNewWorkflows: false,
		});
	}
	const call = await request({ method: 'tools/list' });

	expect(call.scopes).toEqual(['workflow:list', 'agent:list', 'agent:read']);
	expect(flags.getFeatureFlags).not.toHaveBeenCalled();
});

it('defers the live collection switch to the status operation', async () => {
	const { request } = setup();
	const args = { name: 'get_knowledge_state', input: {} };
	const call = await request({
		method: 'tools/call',
		params: { name: 'read_operation', arguments: args },
	});
	await expect(catalog.execute(call, 'read_operation', args)).resolves.toBe('get_knowledge_state');
	expect(knowledge.isCollectionsEnabled).not.toHaveBeenCalled();
});

it('keeps live agent grants for app bindings and publication', async () => {
	const { request, caller } = setup();
	const call = await request(
		{
			method: 'tools/call',
			params: { name: 'write_operation', arguments: { name: 'publish_app' } },
		},
		{ user: caller.user, scopes: ['agent:publish'], editorScopes: ['app:update'] },
	);
	expect(call.scopes).toEqual(['agent:publish']);
});

it('isolates failures in optional services and still permits unrelated direct tools', async () => {
	const { request, flags } = setup();
	flags.getFeatureFlags.mockRejectedValue(new Error('unknown flag'));
	agents.getEnabled.mockRejectedValue(new Error('unknown setting'));
	servers.isEnabled.mockRejectedValue(new Error('unknown rollout'));
	knowledge.isCollectionsEnabled.mockRejectedValue(new Error('unknown availability'));
	const call = await request({ method: 'tools/list' });

	expect(catalog.tools(call).map(({ name }) => name)).toEqual([
		'list_workflows',
		'discover_operations',
	]);
	await expect(catalog.execute(call, 'list_workflows', {})).resolves.toBe('list_workflows');
});

it('loads only the gate for a routed operation, even with broad grants', async () => {
	const { request, flags } = setup();
	const args = { name: 'list_servers', input: {} };
	const call = await request({
		method: 'tools/call',
		params: { name: 'read_operation', arguments: args },
	});

	await expect(catalog.execute(call, 'read_operation', args)).resolves.toBe('list_servers');
	expect(flags.getFeatureFlags).not.toHaveBeenCalled();
	expect(agents.getEnabled).not.toHaveBeenCalled();
	expect(knowledge.isCollectionsEnabled).not.toHaveBeenCalled();
});

it('retains only the knowledge status check when collections are off', async () => {
	const { request } = setup();
	knowledge.isCollectionsEnabled.mockResolvedValue(false);
	const call = await request({ method: 'tools/call', params: { name: 'discover_operations' } });

	await expect(catalog.execute(call, 'discover_operations', {})).resolves.toEqual({
		domains: { skill: 1, mcpServer: 1, knowledge: 1 },
	});
	await expect(
		catalog.execute(call, 'read_operation', { name: 'get_knowledge_state', input: {} }),
	).resolves.toBe('get_knowledge_state');
	await expect(
		catalog.execute(call, 'read_operation', { name: 'get_collection', input: {} }),
	).rejects.toThrow('Operation not available.');
});

it('uses live agent and server settings and the caller’s skills rollout for discovery', async () => {
	const { request, flags } = setup();
	agents.getEnabled.mockResolvedValue(false);
	servers.isEnabled.mockResolvedValue(false);
	flags.getFeatureFlags.mockResolvedValue({});
	const call = await request({ method: 'tools/list' });

	expect(catalog.tools(call).map(({ name }) => name)).toEqual([
		'list_workflows',
		'discover_operations',
		'read_operation',
	]);
	await expect(catalog.execute(call, 'discover_operations', {})).resolves.toEqual({
		domains: { knowledge: 3 },
	});
	await expect(catalog.execute(call, 'list_agents', {})).rejects.toThrow(
		'Operation not available.',
	);
	await expect(
		catalog.execute(call, 'read_operation', { name: 'list_servers', input: {} }),
	).rejects.toThrow('Operation not available.');
});
