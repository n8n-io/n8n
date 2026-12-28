import type { McpObservability } from '@n8n/backend-services/observability';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerAgentToolTakenError } from '../errors/mcp-server-agent-tool-taken.error';
import { McpServerToolNameTakenError } from '../errors/mcp-server-tool-name-taken.error';
import { McpServerToolsService } from '../services/mcp-server-tools.service';
import { mockMcpServerPorts } from './test-utils/ports';
import { fakeDraft, fakeMcpServerDrafts } from './test-utils/drafts';

const PROJECT_ID = 'project-1';
const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const TOOL_ID = '0193f6a0-0000-7000-8000-000000000001';
const ACTOR = { userId: 'user-1', source: 'ui' } as const;
const USER = mock<User>({ id: 'user-1' });

function toolRow(overrides: Partial<McpServerTool> = {}): McpServerTool {
	return mock<McpServerTool>({
		id: TOOL_ID,
		serverId: SERVER_ID,
		kind: 'agent',
		targetId: 'agent-1',
		toolName: 'write_copy',
		description: 'Writes copy.',
		draftSource: 'defaults',
		toolData: null,
		position: 0,
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
		key: overrides.key ?? overrides.id ?? TOOL_ID,
	});
}

function setup(existing: McpServerTool[] = []) {
	const servers = mock<McpServerRepository>();
	const tools = mock<McpServerToolRepository>();
	const { workflows, textDrafts, agents, skills } = mockMcpServerPorts();
	const events = mock<EventService>();
	servers.findInProject.mockResolvedValue(mock<McpServerRecord>({ id: SERVER_ID }));
	tools.listByVersion.mockResolvedValue(existing);
	agents.canAddAgents.mockResolvedValue(true);
	tools.addAgentTool.mockImplementation(async ({ serverId }, tool) =>
		toolRow({ serverId, targetId: tool.agentId, ...tool }),
	);
	const service = new McpServerToolsService(
		servers,
		tools,
		workflows,
		textDrafts,
		events,
		mock<Logger>(),
		agents,
		mockMcpServerPorts().nodes,
		skills,
		fakeMcpServerDrafts(),
		mock<McpObservability>(),
	);
	return { service, tools, agents, textDrafts, events };
}

describe('McpServerToolsService agent candidates', () => {
	it('lists the agents by name, and marks the agents of the server as already added', async () => {
		const { service, agents } = setup([
			toolRow({ targetId: 'agent-2' }),
			toolRow({ kind: 'workflow', targetId: 'agent-3' }),
		]);
		agents.list.mockResolvedValue([
			{
				agentId: 'agent-3',
				name: 'Copywriter',
				description: null,
				personalisation: null,
				reason: null,
			},
			{
				agentId: 'agent-2',
				name: 'Analyst',
				description: 'Reads numbers.',
				personalisation: null,
				reason: null,
			},
			{
				agentId: 'agent-1',
				name: 'Bot',
				description: null,
				personalisation: null,
				reason: 'not_published',
			},
		]);

		const candidates = await service.listAgentCandidates(USER, PROJECT_ID, SERVER_ID);

		expect(candidates).toEqual([
			{
				agentId: 'agent-2',
				name: 'Analyst',
				description: 'Reads numbers.',
				personalisation: null,
				reason: 'already_added',
			},
			{
				agentId: 'agent-1',
				name: 'Bot',
				description: null,
				personalisation: null,
				reason: 'not_published',
			},
			{
				agentId: 'agent-3',
				name: 'Copywriter',
				description: null,
				personalisation: null,
				reason: null,
			},
		]);
	});
});

describe('McpServerToolsService.addAgentTool', () => {
	it('saves the agent name in tool form and the agent description, and sends "tool added"', async () => {
		const { service, tools, agents, events } = setup([toolRow({ toolName: 'copywriter_agent' })]);
		agents.describe.mockResolvedValue({
			callable: true,
			name: 'Copywriter agent',
			description: '  Writes posts.  ',
		});

		await service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR);

		expect(tools.addAgentTool).toHaveBeenCalledWith(
			fakeDraft(SERVER_ID),
			{
				agentId: 'agent-9',
				toolName: 'copywriter_agent_2',
				description: 'Writes posts.',
			},
			{},
		);
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-added', {
			...ACTOR,
			serverId: SERVER_ID,
			toolId: expect.any(String),
			toolKind: 'agent',
			draftSource: 'defaults',
		});
	});

	it.each(['not_published', 'needs_approval'] as const)(
		'adds an agent with the reason %s and reports it as broken',
		async (reason) => {
			const { service, tools, agents } = setup();
			agents.describe.mockResolvedValue({
				callable: true,
				reason,
				name: 'Draft',
				description: null,
			});

			const added = await service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR);

			expect(agents.describe).toHaveBeenCalledWith(PROJECT_ID, 'agent-9', { allowDraft: true });
			expect(tools.addAgentTool).toHaveBeenCalled();
			expect(added.brokenReason).toBe(reason);
		},
	);

	it('refuses an unpublished agent when allowDraft is false', async () => {
		const { service, tools, agents } = setup();
		agents.describe.mockResolvedValue({ callable: false, reason: 'not_published' });

		await expect(
			service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR, { allowDraft: false }),
		).rejects.toThrow(BadRequestError);
		expect(agents.describe).toHaveBeenCalledWith(PROJECT_ID, 'agent-9', { allowDraft: false });
		expect(tools.addAgentTool).not.toHaveBeenCalled();
	});

	it('keeps the text of the add step', async () => {
		const { service, tools, agents } = setup();
		agents.describe.mockResolvedValue({ callable: true, name: 'Copywriter', description: null });

		await service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR, {
			toolName: 'write_post',
			description: 'Drafted text.',
			draftSource: 'ai',
		});

		expect(tools.addAgentTool).toHaveBeenCalledWith(
			fakeDraft(SERVER_ID),
			{
				agentId: 'agent-9',
				toolName: 'write_post',
				description: 'Drafted text.',
				draftSource: 'ai',
			},
			{},
		);
	});

	it('refuses an agent that the server already has', async () => {
		const { service, tools } = setup([toolRow({ targetId: 'agent-9' })]);

		await expect(
			service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR),
		).rejects.toThrow(McpServerAgentToolTakenError);
		expect(tools.addAgentTool).not.toHaveBeenCalled();
	});

	it('refuses a tool name that the server already has', async () => {
		const { service, agents } = setup([toolRow({ toolName: 'write_post' })]);
		agents.describe.mockResolvedValue({ callable: true, name: 'Copywriter', description: null });

		await expect(
			service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR, {
				toolName: 'write_post',
			}),
		).rejects.toThrow(McpServerToolNameTakenError);
	});

	it.each([
		['not_published', 'cannot be a tool: not_published'],
		['not_found', 'cannot be a tool: deleted'],
		['moved', 'cannot be a tool: deleted'],
		['agents_disabled', 'cannot be a tool: agents_disabled'],
	] as const)('refuses an agent with the reason %s', async (reason, message) => {
		const { service, agents, tools } = setup();
		agents.describe.mockResolvedValue({ callable: false, reason });

		const added = service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR);

		await expect(added).rejects.toThrow(BadRequestError);
		await expect(added).rejects.toThrow(message);
		expect(tools.addAgentTool).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService permission to add agents', () => {
	it('refuses the agent routes to a user who cannot list and run the agents of the project', async () => {
		const { service, agents, tools, textDrafts } = setup();
		agents.canAddAgents.mockResolvedValue(false);

		await expect(service.listAgentCandidates(USER, PROJECT_ID, SERVER_ID)).rejects.toThrow(
			ForbiddenError,
		);
		await expect(
			service.addAgentTool(USER, PROJECT_ID, SERVER_ID, 'agent-9', ACTOR),
		).rejects.toThrow(ForbiddenError);
		await expect(
			service.draftAgentTool(USER, PROJECT_ID, SERVER_ID, { agentId: 'agent-9' }, ACTOR),
		).rejects.toThrow(ForbiddenError);
		expect(agents.canAddAgents).toHaveBeenCalledWith(USER, PROJECT_ID);
		expect(agents.list).not.toHaveBeenCalled();
		expect(tools.addAgentTool).not.toHaveBeenCalled();
		expect(textDrafts.draft).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService with an agent tool', () => {
	it('refuses Generate on an agent tool to a user who cannot list and run the agents of the project', async () => {
		const { service, tools, agents, textDrafts } = setup();
		tools.findInVersion.mockResolvedValue(toolRow());
		agents.canAddAgents.mockResolvedValue(false);

		await expect(
			service.draftTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR, 'description'),
		).rejects.toThrow(ForbiddenError);
		expect(textDrafts.draft).not.toHaveBeenCalled();
	});

	it.each([
		['not_found', 'deleted'],
		['agents_disabled', 'agents_disabled'],
		['moved', 'moved'],
		['not_published', 'not_published'],
	] as const)('reports the refusal %s as the broken reason %s', async (refusal, broken) => {
		const { service, tools, agents } = setup();
		tools.findInVersion.mockResolvedValue(toolRow());
		agents.describe.mockResolvedValue({ callable: false, reason: refusal });

		const tool = await service.getTool(PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(tool.brokenReason).toBe(broken);
	});

	it('reports an agent that is callable with a tool that needs an approval as broken', async () => {
		const { service, tools, agents } = setup();
		tools.findInVersion.mockResolvedValue(toolRow());
		agents.describe.mockResolvedValue({
			callable: true,
			reason: 'needs_approval',
			name: 'Approver',
			description: null,
		});

		const tool = await service.getTool(PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(tool.brokenReason).toBe('needs_approval');
	});

	it('gives the agent name in the tool detail', async () => {
		const { service, tools, agents } = setup();
		tools.findInVersion.mockResolvedValue(toolRow());
		agents.describe.mockResolvedValue({ callable: true, name: 'Copywriter', description: null });
		agents.inspect.mockResolvedValue({ sourceName: 'Copywriter' });
		const user = mock<User>();

		const detail = await service.getToolDetail(user, PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(agents.inspect).toHaveBeenCalledWith(PROJECT_ID, 'agent-1', user);
		expect(detail).toMatchObject({
			kind: 'agent',
			brokenReason: null,
			sourceName: 'Copywriter',
			inputs: [],
			outputs: null,
		});
	});

	it('drafts from the agent name and description only', async () => {
		const { service, tools, agents, textDrafts } = setup();
		tools.findInVersion.mockResolvedValue(toolRow());
		tools.updateInVersionFromCurrent.mockImplementation(async (_s, _t, build) =>
			toolRow(build(toolRow())),
		);
		agents.describe.mockResolvedValue({
			callable: true,
			name: 'Copywriter',
			description: 'Writes posts.',
		});
		textDrafts.isAvailable.mockResolvedValue(true);
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: '{"toolName": "write_post", "description": "Writes a post."}',
		});

		const result = await service.draftTool(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR);

		const prompt = textDrafts.draft.mock.calls[0][1];
		expect(prompt).toContain('Agent name: Copywriter');
		expect(prompt).toContain('Agent description: Writes posts.');
		expect(prompt).not.toContain('Input descriptions');
		expect(result.tool).toMatchObject({ toolName: 'write_post', description: 'Writes a post.' });
	});

	it('refuses a draft of an input description', async () => {
		const { service, tools, textDrafts } = setup();
		tools.findInVersion.mockResolvedValue(toolRow());
		textDrafts.isAvailable.mockResolvedValue(true);

		await expect(
			service.draftTool(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR, 'inputDescription', {
				inputName: 'message',
			}),
		).rejects.toThrow(BadRequestError);
		expect(textDrafts.draft).not.toHaveBeenCalled();
	});

	it('drafts a new agent tool in the add step with a free tool name', async () => {
		const { service, agents, textDrafts } = setup([toolRow({ toolName: 'write_post' })]);
		agents.describe.mockResolvedValue({ callable: true, name: 'Copywriter', description: null });
		textDrafts.isAvailable.mockResolvedValue(true);
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: '{"toolName": "write_post", "description": "Writes a post."}',
		});

		const result = await service.draftAgentTool(
			mock<User>(),
			PROJECT_ID,
			SERVER_ID,
			{ agentId: 'agent-9' },
			ACTOR,
		);

		expect(result).toEqual({
			status: 'drafted',
			toolName: 'write_post_2',
			description: 'Writes a post.',
		});
	});
});
