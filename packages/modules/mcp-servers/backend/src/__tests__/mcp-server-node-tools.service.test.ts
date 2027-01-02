import type { McpObservability } from '@n8n/backend-services/observability';
import type { McpServerNodeTool } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerToolsService } from '../services/mcp-server-tools.service';
import { mockMcpServerPorts } from './test-utils/ports';
import { FAKE_DRAFT_VERSION_ID, fakeDraft, fakeMcpServerDrafts } from './test-utils/drafts';

const PROJECT_ID = 'project-1';
const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const TOOL_ID = '0193f6a0-0000-7000-8000-000000000001';
const OTHER_TOOL_ID = '0193f6a0-0000-7000-8000-000000000002';
const ACTOR = { userId: 'user-1', source: 'ui' } as const;
const USER = mock<User>({ id: 'user-1' });

function slackNode(): McpServerNodeTool {
	return {
		name: 'Send a message in Slack',
		nodeType: 'n8n-nodes-base.slackTool',
		nodeTypeVersion: 2.3,
		nodeParameters: { resource: 'message', operation: 'post' },
		credentials: { slackApi: { id: 'cred-1', name: 'Marketing Slack' } },
	};
}

function toolRow(overrides: Partial<McpServerTool> = {}): McpServerTool {
	return Object.assign(mock<McpServerTool>(), {
		id: TOOL_ID,
		serverId: SERVER_ID,
		kind: 'node',
		targetId: null,
		toolName: 'send_a_message_in_slack',
		description: 'Post a message in Slack',
		draftSource: 'defaults',
		toolData: { node: slackNode() },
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
	const ports = mockMcpServerPorts();
	const events = mock<EventService>();
	servers.findInProject.mockResolvedValue(mock<McpServerRecord>({ id: SERVER_ID }));
	tools.listByVersion.mockResolvedValue(existing);
	tools.findInVersion.mockImplementation(
		async (_versionId, key) => existing.find((tool) => tool.key === key) ?? null,
	);
	tools.addNodeTool.mockImplementation(async ({ serverId }, { node, ...tool }) =>
		toolRow({ serverId, ...tool, toolData: { node } }),
	);
	tools.updateInVersion.mockImplementation(async (_versionId, key, changes) =>
		toolRow({ serverId: SERVER_ID, id: key, key, ...changes }),
	);
	ports.nodes.check.mockResolvedValue({ ok: true, description: 'Post a message in Slack' });
	ports.nodes.unavailableReason.mockResolvedValue(null);
	const service = new McpServerToolsService(
		servers,
		tools,
		ports.workflows,
		ports.textDrafts,
		events,
		mock<Logger>(),
		ports.agents,
		ports.nodes,
		ports.skills,
		fakeMcpServerDrafts(),
		mock<McpObservability>(),
	);
	return { service, tools, nodes: ports.nodes, events };
}

describe('McpServerToolsService.addNodeTool', () => {
	it('names the tool after the node in tool form, with the description of the check', async () => {
		const { service, tools, nodes, events } = setup([
			toolRow({ id: OTHER_TOOL_ID, kind: 'workflow', toolName: 'send_a_message_in_slack' }),
		]);

		await service.addNodeTool(USER, PROJECT_ID, SERVER_ID, slackNode(), ACTOR);

		expect(nodes.check).toHaveBeenCalledWith(USER, PROJECT_ID, slackNode());
		expect(tools.addNodeTool).toHaveBeenCalledWith(
			fakeDraft(SERVER_ID),
			{
				toolName: 'send_a_message_in_slack_2',
				description: 'Post a message in Slack',
				node: slackNode(),
			},
			{},
		);
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-added', {
			...ACTOR,
			serverId: SERVER_ID,
			toolId: expect.any(String),
			toolKind: 'node',
			draftSource: 'defaults',
		});
	});

	it('saves nothing when the check refuses the node', async () => {
		const { service, tools, nodes } = setup();
		nodes.check.mockResolvedValue({ ok: false, message: 'Credential "cred-1" is missing.' });

		await expect(
			service.addNodeTool(USER, PROJECT_ID, SERVER_ID, slackNode(), ACTOR),
		).rejects.toThrow('Credential "cred-1" is missing.');
		expect(tools.addNodeTool).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService.checkNodeTool', () => {
	it('runs the check of addNodeTool and saves nothing', async () => {
		const { service, tools, nodes } = setup();

		await service.checkNodeTool(USER, PROJECT_ID, slackNode());

		expect(nodes.check).toHaveBeenCalledWith(USER, PROJECT_ID, slackNode());
		expect(tools.addNodeTool).not.toHaveBeenCalled();
	});

	it('throws the message of the check', async () => {
		const { service, nodes } = setup();
		nodes.check.mockResolvedValue({ ok: false, message: 'The node "x" cannot be a tool.' });

		await expect(service.checkNodeTool(USER, PROJECT_ID, slackNode())).rejects.toThrow(
			'The node "x" cannot be a tool.',
		);
	});
});

describe('McpServerToolsService.updateNodeTool', () => {
	it('keeps the tool name when the node name stays, takes the new description, and emits tool updated', async () => {
		const { service, tools, nodes, events } = setup([toolRow({ toolName: 'post_message' })]);
		nodes.check.mockResolvedValue({ ok: true, description: 'Update a message in Slack' });
		const node = { ...slackNode(), nodeParameters: { resource: 'message', operation: 'update' } };

		await service.updateNodeTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, node, ACTOR);

		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				toolName: 'post_message',
				description: 'Update a message in Slack',
				toolData: { node },
			},
			{},
		);
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			toolKind: 'node',
			fields: ['description', 'inputs'],
			draftSource: 'defaults',
		});
	});

	it('names the tool again after a new node name, and ignores its own old name', async () => {
		const { service, tools } = setup([
			toolRow({ toolName: 'notify_team' }),
			toolRow({ id: OTHER_TOOL_ID, toolName: 'post_update' }),
		]);
		const renamed = { ...slackNode(), name: 'Notify team' };

		await service.updateNodeTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, renamed, ACTOR);
		expect(tools.updateInVersion).toHaveBeenLastCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			expect.objectContaining({ toolName: 'notify_team' }),
			{},
		);

		await service.updateNodeTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{
				...slackNode(),
				name: 'Post update',
			},
			ACTOR,
		);
		expect(tools.updateInVersion).toHaveBeenLastCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			expect.objectContaining({ toolName: 'post_update_2' }),
			{},
		);
	});

	it('refuses a tool that is not a node tool', async () => {
		const { service, tools } = setup([toolRow({ kind: 'workflow', targetId: 'wf-1' })]);

		await expect(
			service.updateNodeTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, slackNode(), ACTOR),
		).rejects.toThrow(BadRequestError);
		expect(tools.updateInVersion).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService node tool reads and edits', () => {
	it('gives the node in the detail, and the reason when the node cannot run', async () => {
		const { service, nodes } = setup([toolRow()]);
		nodes.unavailableReason.mockResolvedValue('credential_unavailable');

		const detail = await service.getToolDetail(USER, PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(nodes.unavailableReason).toHaveBeenCalledWith(PROJECT_ID, slackNode());
		expect(detail).toMatchObject({
			kind: 'node',
			brokenReason: 'credential_unavailable',
			sourceName: null,
			inputs: [],
			outputs: null,
			node: slackNode(),
		});
	});

	it('reads a stored node with a field of a later version', async () => {
		const { service } = setup([
			toolRow({ toolData: { node: { ...slackNode(), laterField: true } } }),
		]);

		const detail = await service.getToolDetail(USER, PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(detail.node).toEqual(slackNode());
		expect(detail.brokenReason).toBeNull();
	});

	it('marks a node tool with unreadable data as broken', async () => {
		const { service, nodes } = setup([toolRow({ toolData: { node: { name: '' } } })]);

		const [tool] = await service.listTools(PROJECT_ID, SERVER_ID);

		expect(tool.brokenReason).toBe('node_unavailable');
		expect(nodes.unavailableReason).not.toHaveBeenCalled();
	});

	it('refuses a text edit of a node tool, because the text comes from the node', async () => {
		const { service, tools } = setup([toolRow()]);

		await expect(
			service.updateTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, { toolName: 'other_name' }, ACTOR),
		).rejects.toThrow(BadRequestError);
		expect(tools.updateInVersion).not.toHaveBeenCalled();
	});
});
