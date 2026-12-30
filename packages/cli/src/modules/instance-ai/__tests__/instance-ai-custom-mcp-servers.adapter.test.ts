import type { McpServerListItem, McpServerResponse, McpServerToolResponse } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import {
	CustomMcpServersGate,
	McpServersService,
	McpServerToolsService,
} from '@n8n/backend-module-mcp-servers';
import { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import {
	InstanceAiCustomMcpServersAdapterService,
	type CustomMcpServerProjectAccess,
} from '../instance-ai-custom-mcp-servers.adapter';

vi.mock('@n8n/backend-module-mcp-servers', () => ({
	CustomMcpServersGate: class CustomMcpServersGate {},
	McpServersService: class McpServersService {},
	McpServerToolsService: class McpServerToolsService {},
}));

const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';

const server = mock<McpServerResponse>({ id: SERVER_ID, projectId: 'project-1' });
const listItem = mock<McpServerListItem>({
	id: SERVER_ID,
	projectId: 'project-1',
	toolCount: 2,
	connectionCount: 1,
});
const tool = mock<McpServerToolResponse>({ id: TOOL_ID });

describe('InstanceAiCustomMcpServersAdapterService', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	const servers = mock<McpServersService>();
	const tools = mock<McpServerToolsService>();
	const flagGate = mock<CustomMcpServersGate>();
	const moduleRegistry = mock<ModuleRegistry>();
	const access = mock<CustomMcpServerProjectAccess>();
	const adapter = new InstanceAiCustomMcpServersAdapterService(moduleRegistry);
	const actor = { userId: 'user-1', source: 'assistant', threadId: 'thread-1' };

	function createService() {
		const service = adapter.createService(user, { threadId: 'thread-1', access });
		if (!service) throw new Error('The adapter must give a service while the module is on.');
		return service;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		Container.set(McpServersService, servers);
		Container.set(McpServerToolsService, tools);
		Container.set(CustomMcpServersGate, flagGate);
		flagGate.assertEnabled.mockReset().mockResolvedValue(undefined);
		moduleRegistry.isActive.mockReturnValue(true);
		access.assertInBoundProject.mockReset();
		// The resolved project is the given one, or the project of the conversation.
		access.resolveProjectId.mockImplementation(async (_scopes, projectId) => projectId ?? 'bound');
	});

	it('gives no service while the module is off', () => {
		moduleRegistry.isActive.mockReturnValue(false);

		expect(adapter.createService(user, { access })).toBeUndefined();
		expect(moduleRegistry.isActive).toHaveBeenCalledWith('mcp-servers');
	});

	describe('list', () => {
		it('lists the servers of every project that the user can see, without a project', async () => {
			servers.listForUser.mockResolvedValue([listItem]);

			await expect(createService().list()).resolves.toEqual([listItem]);

			expect(servers.listForUser).toHaveBeenCalledWith(user);
			expect(access.resolveProjectId).not.toHaveBeenCalled();
		});

		it('checks the list scope in the given project', async () => {
			servers.list.mockResolvedValue([listItem]);

			await createService().list('project-2');

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:list'], 'project-2');
			expect(servers.list).toHaveBeenCalledWith('project-2', user);
		});
	});

	it('reads a server with its tools and whether drafts work, with the read scope', async () => {
		const details = mock<Awaited<ReturnType<McpServersService['getWithChangeset']>>>({
			...server,
			previewUrl: 'https://n8n.test/mcp-servers/tools/preview',
		});
		servers.getWithChangeset.mockResolvedValue(details);
		tools.listTools.mockResolvedValue([tool]);
		tools.draftsAvailable.mockResolvedValue(true);

		const detail = await createService().get({ serverId: SERVER_ID });

		expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:read'], undefined);
		expect(servers.getWithChangeset).toHaveBeenCalledWith('bound', SERVER_ID);
		expect(tools.listTools).toHaveBeenCalledWith('bound', SERVER_ID);
		expect(detail).toEqual({ ...details, tools: [tool], toolDraftsAvailable: true });
	});

	describe('reads for an approval card', () => {
		it('reads one tool and its server, without the other tools', async () => {
			servers.get.mockResolvedValue(server);
			tools.getTool.mockResolvedValue(tool);
			tools.draftsAvailable.mockResolvedValue(false);

			const result = await createService().getTool({ serverId: SERVER_ID }, TOOL_ID);

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:read'], undefined);
			expect(tools.getTool).toHaveBeenCalledWith('bound', SERVER_ID, TOOL_ID);
			expect(tools.listTools).not.toHaveBeenCalled();
			expect(result).toEqual({ server, tool, toolDraftsAvailable: false });
		});

		it('reads only the names of the given workflows', async () => {
			tools.workflowNames.mockResolvedValue([{ workflowId: 'workflow-1', name: 'Lead score' }]);

			await createService().workflowNames({ serverId: SERVER_ID, projectId: 'project-1' }, [
				'workflow-1',
			]);

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:update'], 'project-1');
			expect(tools.workflowNames).toHaveBeenCalledWith(user, 'project-1', ['workflow-1']);
			expect(tools.findCandidates).not.toHaveBeenCalled();
		});
	});

	describe('assertCanWrite', () => {
		it.each(['create', 'update', 'delete', 'publish'] as const)(
			'checks the %s scope and the bound project',
			async (change) => {
				await createService().assertCanWrite('project-1', change);

				expect(access.resolveProjectId).toHaveBeenCalledWith([`mcpServer:${change}`], 'project-1');
				expect(access.assertInBoundProject).toHaveBeenCalledWith('project-1');
			},
		);

		it('throws with the flag off, before the scope check, so no card shows', async () => {
			flagGate.assertEnabled.mockRejectedValue(new Error('Not found'));

			await expect(createService().assertCanWrite('project-1', 'create')).rejects.toThrow(
				'Not found',
			);
			expect(access.resolveProjectId).not.toHaveBeenCalled();
		});

		it('throws when the user has no scope in the project', async () => {
			access.resolveProjectId.mockRejectedValue(
				new Error('User does not have the required permissions in this project'),
			);

			await expect(createService().assertCanWrite('project-2', 'delete')).rejects.toThrow(
				'User does not have the required permissions in this project',
			);
		});
	});

	it.each(['publish', 'unpublish', 'revert'] as const)(
		'rechecks publish access in the bound project before %s',
		async (action) => {
			const ref = { serverId: SERVER_ID, projectId: 'project-2' };
			const service = createService();
			access.assertInBoundProject.mockImplementation(() => {
				throw new Error('Wrong project');
			});
			const call =
				action === 'publish'
					? service.publish(ref, { draftVersionId: TOOL_ID, versionName: 'Release' })
					: action === 'revert'
						? service.revert(ref, TOOL_ID)
						: service.unpublish(ref);
			await expect(call).rejects.toThrow('Wrong project');
			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:publish'], 'project-2');
			expect(servers[action]).not.toHaveBeenCalled();
		},
	);

	describe('input checks of the REST DTOs', () => {
		const ref = { serverId: SERVER_ID, projectId: 'project-1' };
		const ids = (count: number) => Array.from({ length: count }, (_, i) => `workflow-${i}`);

		it.each([0, 101])('refuses to add %i workflows', async (count) => {
			await expect(createService().addTools(ref, ids(count))).rejects.toThrow();
			expect(tools.addWorkflowTools).not.toHaveBeenCalled();
		});

		it('adds 100 workflows', async () => {
			tools.addWorkflowTools.mockResolvedValue([tool]);

			await createService().addTools(ref, ids(100));

			expect(tools.addWorkflowTools).toHaveBeenCalledWith(
				user,
				'project-1',
				SERVER_ID,
				ids(100),
				actor,
				{ allowDraft: true },
			);
		});

		it('refuses a server description over the limit', async () => {
			await expect(
				createService().update(ref, { description: 'x'.repeat(2001) }),
			).rejects.toThrow();
			expect(servers.update).not.toHaveBeenCalled();
		});

		it('refuses a tool name that AI clients cannot call', async () => {
			await expect(
				createService().updateTool(ref, TOOL_ID, { toolName: 'Not a tool name' }),
			).rejects.toThrow();
			expect(tools.updateTool).not.toHaveBeenCalled();
		});
	});

	describe('create', () => {
		it('makes the slug from the name, and marks the event with the Assistant source', async () => {
			servers.create.mockResolvedValue(server);

			await createService().create({ projectId: 'project-1', name: 'Marketing Tools' });

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:create'], 'project-1');
			expect(access.assertInBoundProject).toHaveBeenCalledWith('project-1');
			expect(servers.create).toHaveBeenCalledWith(
				'project-1',
				{ name: 'Marketing Tools', slug: 'marketing-tools', description: '' },
				actor,
			);
		});

		it('keeps the slug that the model sent', async () => {
			servers.create.mockResolvedValue(server);

			await createService().create({ name: 'Marketing Tools', slug: 'campaigns' });

			expect(servers.create).toHaveBeenCalledWith(
				'bound',
				expect.objectContaining({ slug: 'campaigns' }),
				actor,
			);
		});

		it('asks for a slug when the name has no letter or digit', async () => {
			await expect(createService().create({ name: '???' })).rejects.toThrow(
				'The name has no letters or digits, so pass a slug.',
			);
			expect(servers.create).not.toHaveBeenCalled();
		});
	});

	it('checks the flag on each call, so a turn that started before the flag went off writes nothing', async () => {
		flagGate.assertEnabled.mockRejectedValue(new Error('Not found'));

		await expect(createService().delete({ serverId: SERVER_ID })).rejects.toThrow('Not found');

		expect(flagGate.assertEnabled).toHaveBeenCalledWith();
		expect(servers.delete).not.toHaveBeenCalled();
	});

	it('does not write outside the project of the conversation', async () => {
		access.assertInBoundProject.mockImplementation(() => {
			throw new Error('outside the thread project');
		});

		await expect(
			createService().delete({ serverId: SERVER_ID, projectId: 'other' }),
		).rejects.toThrow('outside the thread project');
		expect(servers.delete).not.toHaveBeenCalled();
	});

	it('updates and deletes with their own scopes', async () => {
		servers.update.mockResolvedValue(server);
		const service = createService();

		await service.update({ serverId: SERVER_ID }, { name: 'Campaign Tools' });
		await service.delete({ serverId: SERVER_ID });

		expect(access.resolveProjectId).toHaveBeenNthCalledWith(1, ['mcpServer:update'], undefined);
		expect(servers.update).toHaveBeenCalledWith(
			'bound',
			SERVER_ID,
			{ name: 'Campaign Tools' },
			actor,
		);
		expect(access.resolveProjectId).toHaveBeenNthCalledWith(2, ['mcpServer:delete'], undefined);
		expect(servers.delete).toHaveBeenCalledWith('bound', SERVER_ID, actor);
	});

	it('runs the tool actions with the update scope, as the REST routes do', async () => {
		tools.findCandidates.mockResolvedValue({ candidates: [], unusable: 0, more: false });
		tools.addWorkflowTools.mockResolvedValue([tool]);
		tools.updateTool.mockResolvedValue(tool);
		tools.draftTool.mockResolvedValue({ status: 'drafted', tool });
		const service = createService();
		const ref = { serverId: SERVER_ID, projectId: 'project-1' };

		await service.listToolCandidates(ref, { query: 'lead', limit: 20 });
		await service.addTools(ref, ['workflow-1']);
		await service.updateTool(ref, TOOL_ID, { toolName: 'campaign_stats' });
		await service.generateTool(ref, TOOL_ID, 'description');
		await service.removeTool(ref, TOOL_ID);

		expect(access.resolveProjectId).toHaveBeenCalledTimes(5);
		for (const call of access.resolveProjectId.mock.calls) {
			expect(call).toEqual([['mcpServer:update'], 'project-1']);
		}
		expect(tools.findCandidates).toHaveBeenCalledWith(user, 'project-1', SERVER_ID, {
			query: 'lead',
			limit: 20,
		});
		expect(tools.addWorkflowTools).toHaveBeenCalledWith(
			user,
			'project-1',
			SERVER_ID,
			['workflow-1'],
			actor,
			{ allowDraft: true },
		);
		// The Assistant wrote the text, so the tool keeps the draft source of an AI draft.
		expect(tools.updateTool).toHaveBeenCalledWith(
			user,
			'project-1',
			SERVER_ID,
			TOOL_ID,
			{ toolName: 'campaign_stats' },
			actor,
			'ai',
		);
		expect(tools.draftTool).toHaveBeenCalledWith(
			user,
			'project-1',
			SERVER_ID,
			TOOL_ID,
			actor,
			'description',
		);
		expect(tools.removeTool).toHaveBeenCalledWith('project-1', SERVER_ID, TOOL_ID, actor);
		// Reading the candidates writes nothing, so it may look at another project.
		expect(access.assertInBoundProject).toHaveBeenCalledTimes(4);
	});

	describe('agent and node tools', () => {
		const ref = { serverId: SERVER_ID, projectId: 'project-1' };
		const node = {
			name: 'Get weather',
			nodeType: 'n8n-nodes-base.httpRequestTool',
			nodeTypeVersion: 4.2,
			nodeParameters: { url: 'https://api.example.com/weather' },
		};

		it('lists the agent candidates with the scope of the workflow picker', async () => {
			tools.listAgentCandidates.mockResolvedValue([]);

			await createService().listAgentCandidates(ref);

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:update'], 'project-1');
			expect(tools.listAgentCandidates).toHaveBeenCalledWith(user, 'project-1', SERVER_ID);
			expect(access.assertInBoundProject).not.toHaveBeenCalled();
		});

		it('adds an agent tool in the project of the conversation, with the Assistant source', async () => {
			tools.addAgentTool.mockResolvedValue(tool);

			await createService().addAgentTool(ref, 'agent-1');

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:update'], 'project-1');
			expect(access.assertInBoundProject).toHaveBeenCalledWith('project-1');
			expect(tools.addAgentTool).toHaveBeenCalledWith(
				user,
				'project-1',
				SERVER_ID,
				'agent-1',
				actor,
			);
		});

		it('checks and adds a node tool with the update scope', async () => {
			tools.addNodeTool.mockResolvedValue(tool);
			const service = createService();

			await service.checkNodeTool(ref, node);
			await service.addNodeTool(ref, node);

			expect(access.resolveProjectId.mock.calls).toEqual([
				[['mcpServer:update'], 'project-1'],
				[['mcpServer:update'], 'project-1'],
			]);
			expect(tools.checkNodeTool).toHaveBeenCalledWith(user, 'project-1', node);
			expect(tools.addNodeTool).toHaveBeenCalledWith(user, 'project-1', SERVER_ID, node, actor);
			expect(access.assertInBoundProject).toHaveBeenCalledTimes(2);
		});

		it('reads the node of a tool with the read scope, and writes nothing', async () => {
			await createService().getToolDetail(ref, TOOL_ID);

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:read'], 'project-1');
			expect(tools.getToolDetail).toHaveBeenCalledWith(user, 'project-1', SERVER_ID, TOOL_ID);
			expect(access.assertInBoundProject).not.toHaveBeenCalled();
		});

		it('updates the node of a node tool with the update scope', async () => {
			tools.updateNodeTool.mockResolvedValue(tool);

			await createService().updateNodeTool(ref, TOOL_ID, node);

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:update'], 'project-1');
			expect(access.assertInBoundProject).toHaveBeenCalledWith('project-1');
			expect(tools.updateNodeTool).toHaveBeenCalledWith(
				user,
				'project-1',
				SERVER_ID,
				TOOL_ID,
				node,
				actor,
			);
		});

		it('refuses a node with unknown fields, as the REST route does', async () => {
			await expect(
				createService().addNodeTool(ref, { ...node, toolDescription: 'x' } as never),
			).rejects.toThrow();

			expect(tools.addNodeTool).not.toHaveBeenCalled();
		});
	});

	describe('skills', () => {
		const ref = { serverId: SERVER_ID, projectId: 'project-1' };

		it('reads the candidates and the names with the update scope, and writes nothing', async () => {
			tools.findSkillCandidates.mockResolvedValue({ candidates: [], more: false });
			tools.skillNames.mockResolvedValue([{ skillId: 'skill-1', name: 'Brand voice' }]);
			const service = createService();

			await service.listSkillCandidates(ref, { query: 'brand' });
			const names = await service.skillNames(ref, ['skill-1']);

			expect(access.resolveProjectId.mock.calls).toEqual([
				[['mcpServer:update'], 'project-1'],
				[['mcpServer:update'], 'project-1'],
			]);
			expect(tools.findSkillCandidates).toHaveBeenCalledWith(user, 'project-1', SERVER_ID, {
				query: 'brand',
			});
			expect(tools.skillNames).toHaveBeenCalledWith(user, 'project-1', ['skill-1']);
			expect(names).toEqual([{ skillId: 'skill-1', name: 'Brand voice' }]);
			expect(access.assertInBoundProject).not.toHaveBeenCalled();
		});

		it('refuses a search over the limit of the REST query', async () => {
			await expect(
				createService().listSkillCandidates(ref, { query: 'x'.repeat(129) }),
			).rejects.toThrow();
			expect(tools.findSkillCandidates).not.toHaveBeenCalled();
		});

		it('adds skills in the project of the conversation, with the Assistant source', async () => {
			tools.addSkills.mockResolvedValue([tool]);

			await createService().addSkills(ref, ['skill-1', 'skill-2']);

			expect(access.resolveProjectId).toHaveBeenCalledWith(['mcpServer:update'], 'project-1');
			expect(access.assertInBoundProject).toHaveBeenCalledWith('project-1');
			expect(tools.addSkills).toHaveBeenCalledWith(
				user,
				'project-1',
				SERVER_ID,
				['skill-1', 'skill-2'],
				actor,
			);
		});

		it('refuses an empty list of skills', async () => {
			await expect(createService().addSkills(ref, [])).rejects.toThrow();
			expect(tools.addSkills).not.toHaveBeenCalled();
		});
	});
});
