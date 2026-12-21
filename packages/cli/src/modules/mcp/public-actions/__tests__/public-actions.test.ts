import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';

import { License } from '@/license';
import { userHasScopes } from '@/permissions.ee/check-access';
import { TagsPublicController } from '@/public-api/v1/controllers/tags.public.controller';
import { WorkflowsPublicController } from '@/public-api/v1/controllers/workflows.public.controller';

import { publicActions } from '..';
import { Catalog } from '../../catalog';
import { McpProtectedResource } from '../../mcp-protected-resource';
import { type Call, OperationError } from '../../operation';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

vi.mock('../manifest', () => ({
	manifest: {
		updateWorkflowTags: { risk: 'write' },
		getUsers: { risk: 'read' },
		getVariables: { risk: 'read' },
		getTags: { risk: 'read' },
		getExecution: { risk: 'read' },
		listAgents: { risk: 'read', direct: true },
		listDataTables: { risk: 'read', direct: true },
		activateWorkflow: { risk: 'write' },
		changeLocale: { risk: 'write' },
		listSkills: { risk: 'read' },
		runAgent: { risk: 'write' },
		pullSourceControl: { risk: 'write' },
		importPackage: { risk: 'write' },
		exportPackage: { risk: 'read' },
	},
}));

describe('publicActions', () => {
	const call: Call = {
		user: mock({ id: 'user-1' }),
		ctx: { security: mock() },
		scopes: ['workflowTags:update'],
		signal: new AbortController().signal,
	};
	const input = { params: { workflowId: 'w1' }, body: [{ id: 'tag-1' }] };
	const actions = new Map(publicActions().map((action) => [action.name, action]));
	const updateTags = actions.get('update_workflow_tags')!;

	it('removes inactive modules from tools, consent and calls without rebuilding the catalog', async () => {
		const modules = mockInstance(ModuleRegistry);
		const agents = actions.get('list_agents')!;
		const tables = actions.get('list_data_tables')!;
		const catalog = new Catalog([agents, tables]);
		const resource = new McpProtectedResource(mock(), mock(), mock(), mock(), modules, mock());
		resource.registerOperations([agents, tables]);
		const caller: Call = { ...call, scopes: ['agent:list', 'dataTable:list'] };

		modules.isActive.mockImplementation((name) => name === 'data-table');
		expect(catalog.tools(caller).map(({ name }) => name)).toEqual([
			'list_data_tables',
			'discover_operations',
		]);
		expect(resource.scopes).toEqual(['instance:dataTable:list']);
		await expect(agents.invoke(caller, {})).rejects.toThrow(OperationError);

		modules.isActive.mockImplementation((name) => name === 'agents');
		expect(catalog.tools(caller).map(({ name }) => name)).toEqual([
			'list_agents',
			'discover_operations',
		]);
		expect(resource.scopes).toEqual(['instance:agent:list']);
		await expect(tables.invoke(caller, {})).rejects.toThrow(OperationError);
	});

	it('reports invalid path values without returning their contents', async () => {
		const action = actions.get('get_execution')!;
		const args = { params: { executionId: 'not-an-id' } };
		const result = action.invoke({ ...call, scopes: ['execution:read'] }, args);
		await expect(result).rejects.toThrow(OperationError);
		await expect(result).rejects.toThrow(/^Invalid parameters$/);
	});

	it('requires both the token grant and project permission', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		await expect(updateTags.invoke({ ...call, scopes: [] }, input)).rejects.toThrow(OperationError);
		vi.mocked(userHasScopes).mockResolvedValue(false);
		await expect(updateTags.invoke(call, input)).rejects.toThrow('Forbidden');
	});

	it.each([
		{ ...input, params: { workflowId: 'w1', projectId: 'p1' } },
		{ ...input, params: {} },
		{ ...input, path: '/workflows' },
		{ ...input, body: [{ id: 1 }] },
		{ params: { workflowId: 'w1' } },
	])('rejects invalid arguments %j', async (args) => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		await expect(updateTags.invoke(call, args)).rejects.toThrow(OperationError);
	});

	it('checks the current license and quota for both discovery and execution', async () => {
		const license = mockInstance(License);
		const state = mockInstance(LicenseState);
		const users = actions.get('get_users')!;
		const variables = actions.get('get_variables')!;
		license.isLicensed.mockReturnValue(true);
		state.getMaxUsers.mockReturnValue(-1);
		expect(users.enabled?.()).toBe(true);
		expect(variables.enabled?.()).toBe(true);

		license.isLicensed.mockReturnValue(false);
		state.getMaxUsers.mockReturnValue(5);
		expect(users.enabled?.()).toBe(false);
		expect(variables.enabled?.()).toBe(false);
		await expect(users.invoke({ ...call, scopes: ['user:list'] }, {})).rejects.toThrow(
			OperationError,
		);
		await expect(variables.invoke({ ...call, scopes: ['variable:list'] }, {})).rejects.toThrow(
			OperationError,
		);
	});

	it('applies query DTO transformations before the handler reads the input', async () => {
		const controller = mockInstance(TagsPublicController);
		controller.getTags.mockResolvedValue({ data: [], nextCursor: null });
		const list = actions.get('get_tags')!;
		await list.invoke({ ...call, scopes: ['tag:list'] }, { query: { limit: '5' } });
		expect(controller.getTags).toHaveBeenCalledWith(expect.anything(), undefined, { limit: 5 });
	});

	it('uses the same workflow for the project permission and the update and returns public fields only', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
		const controller = mockInstance(WorkflowsPublicController);
		const tag = {
			id: 'tag-1',
			name: 'Test',
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T00:00:00Z',
		};
		const storedTag = { ...tag, internal: true };
		controller.updateWorkflowTags.mockResolvedValue([storedTag]);

		await expect(updateTags.invoke(call, input)).resolves.toEqual([tag]);
		expect(userHasScopes).toHaveBeenCalledWith(call.user, ['workflow:update'], false, {
			workflowId: 'w1',
		});
		expect(controller.updateWorkflowTags).toHaveBeenCalledWith(
			expect.objectContaining({
				user: call.user,
				ctx: call.ctx,
				tokenGrant: { apiKeyScopes: call.scopes },
			}),
			undefined,
			'w1',
			[{ id: 'tag-1' }],
		);
	});

	it('exposes only reviewed JSON actions that can run without HTTP middleware or a response', () => {
		expect([...actions.keys()].sort()).toEqual([
			'get_execution',
			'get_tags',
			'get_users',
			'get_variables',
			'list_agents',
			'list_data_tables',
			'update_workflow_tags',
		]);
		expect(updateTags).toMatchObject({
			scope: 'workflowTags:update',
			risk: 'write',
			schema: {
				additionalProperties: false,
				properties: {
					params: { required: ['workflowId'] },
					body: { type: 'array', items: { properties: { id: { type: 'string' } } } },
				},
				required: ['params', 'body'],
			},
		});
	});
});
