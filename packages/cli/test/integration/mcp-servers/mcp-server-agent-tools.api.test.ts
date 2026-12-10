import type { McpServerAgentToolCandidate, McpServerToolResponse } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { createTeamProject, linkUserToProject, testModules } from '@n8n/backend-test-utils';
import { TextDraftPort } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	findMcpServerTools,
} from '@n8n/backend-module-mcp-servers/testing';
import { EventService, PostHogClient } from '@n8n/backend-services';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import { createAgent } from '../shared/db/agents';
import { createMember, createOwner } from '../shared/db/users';
import * as utils from '../shared/utils/';
import { mcpServersEndpoints } from '@test-integration/endpoint-groups/mcp-servers';

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

const testServer = utils.setupTestServer({
	endpointGroups: [mcpServersEndpoints],
	modules: ['mcp-servers'],
});

const PUBLISHED_SCHEMA = {
	name: 'Copywriter',
	description: 'Writes on-brand posts.',
	model: '',
	instructions: 'You write posts for the marketing team.',
};

let owner: User;
let editor: User;
let viewer: User;
let chatUser: User;
let outsider: User;
let project: Project;

function enableFlag(on = true) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) => (on && flag === '155_custom_mcp_servers' ? 'test' : undefined),
	);
}

async function createServer() {
	const id = uuidv7();
	await createMcpServer({
		id,
		projectId: project.id,
		name: 'Marketing tools',
		slug: `marketing-tools-${id.slice(-8)}`,
		description: '',
	});
	return id;
}

async function createPublishedAgent(
	name: string,
	schema: Record<string, unknown> = PUBLISHED_SCHEMA,
	inProject = project,
) {
	const agent = await createAgent({ name, projectId: inProject.id, integrations: [] });
	const versionId = uuidv7();
	await Container.get(AgentHistoryRepository).saveVersion(
		{ agentId: agent.id, versionId, schema: schema as never, tools: {}, savedBy: 'Test' },
		{},
	);
	await Container.get(AgentRepository).update({ id: agent.id }, { activeVersionId: versionId });
	return agent;
}

const base = (serverId: string) => `/projects/${project.id}/mcp-servers/${serverId}`;

beforeAll(async () => {
	owner = await createOwner();
	editor = await createMember();
	viewer = await createMember();
	chatUser = await createMember();
	outsider = await createMember();
});

beforeEach(async () => {
	await clearMcpServerTables();
	await Container.get(DataSource).getRepository(AgentHistory).delete({});
	await Container.get(AgentRepository).delete({});
	project = await createTeamProject('Marketing', owner);
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	await linkUserToProject(chatUser, project, 'project:chatUser');
	enableFlag();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('GET /projects/:projectId/mcp-servers/:serverId/agent-candidates', () => {
	it('lists the agents of the project, each with the reason why it cannot be a tool', async () => {
		const serverId = await createServer();
		const published = await createPublishedAgent('Copywriter');
		const draft = await createAgent({
			name: 'Draft agent',
			projectId: project.id,
			integrations: [],
		});
		const approval = await createPublishedAgent('Approver', {
			...PUBLISHED_SCHEMA,
			tools: [{ type: 'workflow', workflow: 'wf', requireApproval: true }],
		});
		const archived = await createPublishedAgent('Archived');
		await Container.get(AgentRepository).update({ id: archived.id }, { isArchived: true });
		const otherProject = await createTeamProject('Other', owner);
		await createPublishedAgent('Elsewhere', PUBLISHED_SCHEMA, otherProject);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/agent-candidates`)
			.expect(200);

		const candidates: McpServerAgentToolCandidate[] = response.body.data;
		expect(candidates).toEqual([
			{
				agentId: approval.id,
				name: 'Approver',
				description: expect.any(String),
				personalisation: null,
				reason: 'needs_approval',
			},
			{
				agentId: published.id,
				name: 'Copywriter',
				description: 'Writes on-brand posts.',
				personalisation: null,
				reason: null,
			},
			{
				agentId: draft.id,
				name: 'Draft agent',
				description: null,
				personalisation: null,
				reason: 'not_published',
			},
		]);
	});

	it('marks an agent that the server already has as "already added"', async () => {
		const serverId = await createServer();
		const agent = await createPublishedAgent('Copywriter');
		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/agent-tools`)
			.send({ agentId: agent.id })
			.expect(200);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/agent-candidates`)
			.expect(200);

		expect(response.body.data).toEqual([
			expect.objectContaining({ agentId: agent.id, reason: 'already_added' }),
		]);
	});

	it('lists no agent when agents are off on the instance', async () => {
		const modules = Container.get(ModuleRegistry);
		const isActive = modules.isActive.bind(modules);
		vi.spyOn(modules, 'isActive').mockImplementation((name) => name !== 'agents' && isActive(name));
		const serverId = await createServer();
		await createPublishedAgent('Copywriter');

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/agent-candidates`)
			.expect(200);

		expect(response.body.data).toEqual([]);
	});
});

describe('POST /projects/:projectId/mcp-servers/:serverId/agent-tools', () => {
	it('saves the agent tool with the agent name and description, and sends "tool added"', async () => {
		const serverId = await createServer();
		const agent = await createPublishedAgent('Copywriter agent');
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/agent-tools`)
			.send({ agentId: agent.id })
			.expect(200);

		const tool: McpServerToolResponse = response.body.data;
		expect(tool).toMatchObject({
			kind: 'agent',
			targetId: agent.id,
			toolName: 'copywriter_agent',
			description: 'Writes on-brand posts.',
			draftSource: 'defaults',
			brokenReason: null,
		});
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-tool-added',
			expect.objectContaining({ serverId, userId: editor.id, toolKind: 'agent', source: 'ui' }),
		);
	});

	it('adds an agent that is not published as a broken tool', async () => {
		const serverId = await createServer();
		const draft = await createAgent({ name: 'Draft', projectId: project.id, integrations: [] });

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/agent-tools`)
			.send({ agentId: draft.id })
			.expect(200);

		expect(response.body.data).toMatchObject({
			kind: 'agent',
			targetId: draft.id,
			brokenReason: 'not_published',
		});
		expect(await findMcpServerTools(serverId)).toHaveLength(1);
	});

	it('adds an agent with a tool that needs an approval as a broken tool', async () => {
		const serverId = await createServer();
		const approval = await createPublishedAgent('Approver', {
			...PUBLISHED_SCHEMA,
			tools: [{ type: 'workflow', workflow: 'wf', requireApproval: true }],
		});

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/agent-tools`)
			.send({ agentId: approval.id })
			.expect(200);

		expect(response.body.data).toMatchObject({
			kind: 'agent',
			targetId: approval.id,
			brokenReason: 'needs_approval',
		});
	});

	it.each(['agent-tools', 'agent-tool-draft'])(
		'answers %s for an agent of another project as for an unknown agent',
		async (route) => {
			const serverId = await createServer();
			const otherProject = await createTeamProject('Other', owner);
			const other = await createPublishedAgent('Elsewhere', PUBLISHED_SCHEMA, otherProject);
			vi.spyOn(Container.get(TextDraftPort), 'isAvailable').mockResolvedValue(true);
			const send = async (agentId: string) =>
				await testServer
					.authAgentFor(editor)
					.post(`${base(serverId)}/${route}`)
					.send({ agentId });

			const otherProjectAnswer = await send(other.id);
			const unknownAnswer = await send('AbCdEfGhIjKlMnOp');

			expect(otherProjectAnswer.status).toBe(400);
			expect(otherProjectAnswer.status).toBe(unknownAnswer.status);
			expect(otherProjectAnswer.body.message.replace(other.id, '<id>')).toBe(
				unknownAnswer.body.message.replace('AbCdEfGhIjKlMnOp', '<id>'),
			);
			expect(await findMcpServerTools(serverId)).toEqual([]);
		},
	);

	it('refuses an agent that the server already has', async () => {
		const serverId = await createServer();
		const agent = await createPublishedAgent('Copywriter');
		const add = async () =>
			await testServer
				.authAgentFor(editor)
				.post(`${base(serverId)}/agent-tools`)
				.send({ agentId: agent.id });

		expect((await add()).status).toBe(200);
		expect((await add()).status).toBe(409);
	});
});

describe('POST /projects/:projectId/mcp-servers/:serverId/agent-tool-draft', () => {
	it('drafts the text of an agent from its name and description, and saves no tool', async () => {
		const serverId = await createServer();
		const agent = await createPublishedAgent('Copywriter');
		const drafts = Container.get(TextDraftPort);
		vi.spyOn(drafts, 'isAvailable').mockResolvedValue(true);
		const draft = vi.spyOn(drafts, 'draft').mockResolvedValue({
			status: 'drafted',
			text: '{"toolName": "write_post", "description": "Writes a marketing post."}',
		});

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/agent-tool-draft`)
			.send({ agentId: agent.id })
			.expect(200);

		expect(response.body.data).toEqual({
			status: 'drafted',
			toolName: 'write_post',
			description: 'Writes a marketing post.',
		});
		expect(draft.mock.calls[0][1]).toContain('Agent description: Writes on-brand posts.');
		expect(draft.mock.calls[0][1]).not.toContain(PUBLISHED_SCHEMA.instructions);
		expect(await findMcpServerTools(serverId)).toEqual([]);
	});
});

describe('agent tool of a server', () => {
	async function addAgentTool() {
		const serverId = await createServer();
		const agent = await createPublishedAgent('Copywriter');
		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/agent-tools`)
			.send({ agentId: agent.id })
			.expect(200);
		return { serverId, agent, toolId: response.body.data.id as string };
	}

	it('gives the agent name in the tool detail', async () => {
		const { serverId, toolId } = await addAgentTool();

		const response = await testServer
			.authAgentFor(viewer)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(200);

		expect(response.body.data).toMatchObject({
			kind: 'agent',
			sourceName: 'Copywriter',
			inputs: [],
			outputs: null,
		});
	});

	it('keeps the tool in the list with the reason when the agent is unpublished or deleted', async () => {
		const { serverId, agent } = await addAgentTool();
		const agents = Container.get(AgentRepository);

		await agents.update({ id: agent.id }, { activeVersionId: null });
		const unpublished = await testServer.authAgentFor(editor).get(base(serverId)).expect(200);
		await agents.delete({ id: agent.id });
		const deleted = await testServer.authAgentFor(editor).get(base(serverId)).expect(200);

		expect(unpublished.body.data.tools).toEqual([
			expect.objectContaining({ kind: 'agent', brokenReason: 'not_published' }),
		]);
		expect(deleted.body.data.tools).toEqual([
			expect.objectContaining({ kind: 'agent', brokenReason: 'deleted' }),
		]);
	});

	it('edits the text of an agent tool and refuses input settings', async () => {
		const { serverId, toolId } = await addAgentTool();

		await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${toolId}`)
			.send({ toolName: 'write_post' })
			.expect(200);
		await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${toolId}`)
			.send({ inputs: { message: { mode: 'ai', description: 'x', required: true } } })
			.expect(400);
	});
});

describe('access to the agent routes', () => {
	const calls: Array<[string, (serverId: string) => [string, string, object?]]> = [
		['agent-candidates', (s) => ['get', `${base(s)}/agent-candidates`]],
		['agent-tools', (s) => ['post', `${base(s)}/agent-tools`, { agentId: 'x' }]],
		['agent-tool-draft', (s) => ['post', `${base(s)}/agent-tool-draft`, { agentId: 'x' }]],
	];

	async function send(user: User, [method, url, body]: [string, string, object?]) {
		const agent = testServer.authAgentFor(user);
		return await (method === 'get' ? agent.get(url) : agent.post(url).send(body));
	}

	it.each(calls)('a viewer, a chat user, and an outsider cannot call "%s"', async (_name, call) => {
		const serverId = await createServer();

		for (const user of [viewer, chatUser, outsider]) {
			expect((await send(user, call(serverId))).status).toBe(403);
		}
	});

	it.each(calls)('answers 404 for "%s" when the flag is off', async (_name, call) => {
		const serverId = await createServer();
		enableFlag(false);

		expect((await send(editor, call(serverId))).status).toBe(404);
	});
});
