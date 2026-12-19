import type { McpServerToolDetailResponse } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import {
	CustomMcpServersGate,
	McpServersService,
	McpServerToolsService,
} from '@n8n/backend-module-mcp-servers';
import { ProjectScopeService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { Catalog } from '../../../catalog';
import { type Call, OperationError } from '../../../operation';
import { serverActions } from '../index';

const user = Object.assign(new User(), { id: 'builder' });
const call: Call = { user, ctx: {}, scopes: [], signal: new AbortController().signal };
const projectId = 'team';
const serverId = '60000000-0000-4000-8000-000000000001';
const draftVersionId = '60000000-0000-4000-8000-000000000002';
const toolId = '60000000-0000-4000-8000-000000000003';
const target = { projectId, serverId };
const actor = { userId: 'builder', source: 'mcp' };

function action(name: string) {
	return serverActions().find((item) => item.name === name)!;
}

describe('Custom MCP server operations', () => {
	const modules = mockInstance(ModuleRegistry);
	const gate = mockInstance(CustomMcpServersGate);
	const access = mockInstance(ProjectScopeService);
	const servers = mockInstance(McpServersService);
	const tools = mockInstance(McpServerToolsService);

	beforeEach(() => {
		vi.clearAllMocks();
		modules.isActive.mockImplementation((name) => name === 'mcp-servers');
		gate.isEnabled.mockResolvedValue(true);
		access.hasScopes.mockResolvedValue(true);
	});

	it('applies user filtering only to the overview and checks each explicit project', async () => {
		const list = action('list_custom_mcp_servers');
		access.hasScopes.mockResolvedValue(false);
		await list.invoke(call, {});
		expect(servers.listForUser).toHaveBeenCalledExactlyOnceWith(user);
		await expect(list.invoke(call, { projectId })).rejects.toThrow('Project not available');
		expect(servers.list).not.toHaveBeenCalled();
	});

	it('rejects a name with no slug unless the caller sets a valid slug', async () => {
		const create = action('create_custom_mcp_server');
		await expect(create.invoke(call, { projectId, name: '!' })).rejects.toThrow('URL slug');
		await expect(create.invoke(call, { projectId, name: '!', slug: '!' })).rejects.toThrow(
			'Invalid input',
		);
		expect(servers.create).not.toHaveBeenCalled();
	});

	it('creates a draft with the editor slug and identifies the caller', async () => {
		await action('create_custom_mcp_server').invoke(call, { projectId, name: ' Sales Desk ' });

		expect(servers.create).toHaveBeenCalledWith(
			'team',
			{ name: 'Sales Desk', slug: 'sales-desk', description: '' },
			actor,
		);
	});

	it('stops writes when the instance switch changes or the module is inactive', async () => {
		const create = action('create_custom_mcp_server');
		const input = { projectId, name: 'Sales' };
		gate.isEnabled.mockResolvedValueOnce(false);
		await expect(create.invoke(call, input)).rejects.toThrow('disabled');
		modules.isActive.mockReturnValue(false);
		expect(create.enabled?.()).toBe(false);
		await expect(create.invoke(call, input)).rejects.toThrow('unavailable');
		expect(servers.create).not.toHaveBeenCalled();
	});

	it('requires both a publish grant and current publish access in the target project', async () => {
		const catalog = new Catalog(serverActions());
		const publish = {
			name: 'publish_custom_mcp_server',
			input: { ...target, draftVersionId, versionName: ' First ' },
		};
		await expect(
			catalog.execute({ ...call, editorScopes: ['mcpServer:update'] }, 'write_operation', publish),
		).rejects.toThrow('Operation not available');
		const publisher: Call = { ...call, editorScopes: ['mcpServer:publish'] };
		access.hasScopes.mockResolvedValueOnce(false);
		await expect(catalog.execute(publisher, 'write_operation', publish)).rejects.toThrow(
			'Project not available',
		);
		expect(servers.publish).not.toHaveBeenCalled();
		await catalog.execute(publisher, 'write_operation', publish);
		expect(access.hasScopes).toHaveBeenCalledWith(user, 'team', ['mcpServer:publish']);
		expect(servers.publish).toHaveBeenCalledWith(
			'team',
			serverId,
			{ draftVersionId, versionName: 'First' },
			actor,
		);
	});

	it('checks update access to the project before returning workflow candidates', async () => {
		access.hasScopes.mockImplementation(
			async (_user, project, scopes) => project === 'team' && scopes.includes('mcpServer:read'),
		);
		await expect(
			action('list_custom_mcp_server_workflow_candidates').invoke(call, target),
		).rejects.toThrow('Project not available');
		expect(tools.findCandidates).not.toHaveBeenCalled();
	});

	it('adds published workflows to the reviewed draft and does not accept a caller-selected actor', async () => {
		const add = action('add_custom_mcp_server_workflow_tools');
		const input = { ...target, draftVersionId, workflowIds: ['orders', 'returns'] };
		await expect(add.invoke(call, { ...input, actor })).rejects.toThrow('Invalid input');
		await add.invoke(call, input);
		expect(tools.addWorkflowTools).toHaveBeenCalledExactlyOnceWith(
			'team',
			serverId,
			['orders', 'returns'],
			actor,
			{ draftVersionId, allowDraft: false },
		);
	});

	it('checks the caller for a published agent and marks custom text as an AI draft', async () => {
		await action('add_custom_mcp_server_agent_tool').invoke(call, {
			...target,
			draftVersionId,
			agentId: 'sales',
			description: 'Review sales',
		});
		expect(tools.addAgentTool).toHaveBeenCalledWith(user, 'team', serverId, 'sales', actor, {
			draftVersionId,
			allowDraft: false,
			description: 'Review sales',
			draftSource: 'ai',
		});
	});

	describe('node tool validation', () => {
		const check = action('check_custom_mcp_server_node_tool');
		const node = { name: 'Private name', nodeType: 'privateNode', nodeTypeVersion: 1 };

		it('directs the user to an administrator when custom servers are disabled', async () => {
			gate.isEnabled.mockResolvedValueOnce(false);
			await expect(check.invoke(call, { projectId, node })).rejects.toStrictEqual(
				new OperationError(
					'Custom MCP servers are disabled on this instance. Ask an administrator to check the custom MCP server settings.',
				),
			);
			expect(tools.checkNodeTool).not.toHaveBeenCalled();
		});

		it.each([
			[
				'n8n-nodes-base.httpRequestTool',
				'Set a fixed URL in nodeParameters.url for the HTTP Request tool.',
			],
			[
				'privateNode',
				'Invalid node tool configuration. Use get_node_types to check the node type, version and required parameters. Check credential access in this project.',
			],
		])('gives safe configuration guidance for %s', async (nodeType, message) => {
			tools.checkNodeTool.mockRejectedValueOnce(new BadRequestError('Private service detail'));
			await expect(
				check.invoke(call, { projectId, node: { ...node, nodeType } }),
			).rejects.toStrictEqual(new OperationError(message));
		});

		it.each([new NotFoundError('Private detail'), new ForbiddenError('Private detail')])(
			'gives the same access guidance for a missing or inaccessible node tool',
			async (error) => {
				tools.updateNodeTool.mockRejectedValueOnce(error);
				const update = action('update_custom_mcp_server_node_tool');
				await expect(
					update.invoke(call, { ...target, node, toolId, draftVersionId }),
				).rejects.toStrictEqual(
					new OperationError('Check the server and tool IDs and your access to this project.'),
				);
			},
		);

		it('asks for a fresh draft when a node tool change conflicts', async () => {
			tools.addNodeTool.mockRejectedValueOnce(new ConflictError('Private detail'));
			const add = action('add_custom_mcp_server_node_tool');
			await expect(add.invoke(call, { ...target, node, draftVersionId })).rejects.toStrictEqual(
				new OperationError(
					'Call get_custom_mcp_server and review the current draft before retrying.',
				),
			);
		});

		it('leaves unexpected errors for the transport to redact', async () => {
			const failure = new Error('Private detail');
			tools.checkNodeTool.mockRejectedValueOnce(failure);
			await expect(check.invoke(call, { projectId, node })).rejects.toBe(failure);
		});
	});

	it('uses the caller and current draft for node tool changes', async () => {
		const node = { name: 'Lookup', nodeType: 'example', nodeTypeVersion: 1 };
		const update = action('update_custom_mcp_server_node_tool');
		await expect(update.invoke(call, { ...target, node, toolId })).rejects.toThrow(
			'draftVersionId',
		);
		await update.invoke(call, { ...target, node, toolId, draftVersionId });
		expect(tools.updateNodeTool).toHaveBeenCalledExactlyOnceWith(
			user,
			'team',
			serverId,
			toolId,
			{ ...node, nodeParameters: {} },
			actor,
			draftVersionId,
		);
	});

	it('shows field settings without disclosing fixed values or stored node configuration', async () => {
		tools.getToolDetail.mockResolvedValue(
			mock<McpServerToolDetailResponse>({
				id: toolId,
				inputs: [{ name: 'region', type: 'string', mode: 'fixed', value: 'private' }],
				node: {
					name: 'Lookup',
					nodeType: 'example',
					nodeTypeVersion: 1,
					nodeParameters: { value: 'private' },
				},
			}),
		);
		const detail = await action('get_custom_mcp_server_tool').invoke(call, { ...target, toolId });
		expect(detail).toMatchObject({
			id: toolId,
			inputs: [{ name: 'region', type: 'string', mode: 'fixed' }],
		});
		expect(detail).not.toHaveProperty('inputs.0.value');
		expect(detail).not.toHaveProperty('node');
	});
});
