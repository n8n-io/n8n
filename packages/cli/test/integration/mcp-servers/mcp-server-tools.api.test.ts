import type {
	McpServerToolCandidate,
	McpServerToolDetailResponse,
	McpServerToolResponse,
} from '@n8n/api-types';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	deleteWorkflowAndWebhooks,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
	findMcpServerTools,
	softDeleteMcpServer,
} from '@n8n/backend-module-mcp-servers/testing';
import { EventService, PostHogClient } from '@n8n/backend-services';
import type { Project, User } from '@n8n/db';
import {
	SharedWorkflowRepository,
	WorkflowHistoryRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { stringify } from 'flatted';
import type { INode } from 'n8n-workflow';
import { v7 as uuidv7 } from 'uuid';

import { createExecution } from '../shared/db/executions';
import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { createMember, createOwner } from '../shared/db/users';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({
	endpointGroups: ['mcp-servers'],
	modules: ['mcp-servers'],
});

const TRIGGER: INode = {
	id: 'trigger',
	name: 'Start',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: { values: [{ name: 'email', type: 'string' }] },
	},
};

const MANUAL_TRIGGER: INode = {
	id: 'manual',
	name: 'Manual',
	type: 'n8n-nodes-base.manualTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const FORM: INode = {
	id: 'form',
	name: 'Form',
	type: 'n8n-nodes-base.form',
	typeVersion: 1,
	position: [200, 0],
	parameters: {},
};

let owner: User;
let admin: User;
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

async function createServer(inProject = project) {
	const id = uuidv7();
	await createMcpServer({
		id,
		projectId: inProject.id,
		name: 'Marketing tools',
		slug: `marketing-tools-${id.slice(-8)}`,
		description: 'Campaign numbers for the marketing team.',
	});
	return id;
}

/** A published workflow that starts with "When Executed by Another Workflow". */
async function createToolWorkflow(name: string, attributes: Record<string, unknown> = {}) {
	return await createActiveWorkflow(
		{ name, nodes: [TRIGGER], connections: {}, ...attributes },
		project,
	);
}

const base = (serverId: string) => `/projects/${project.id}/mcp-servers/${serverId}`;

beforeAll(async () => {
	owner = await createOwner();
	admin = await createMember();
	editor = await createMember();
	viewer = await createMember();
	chatUser = await createMember();
	outsider = await createMember();
});

beforeEach(async () => {
	await clearMcpServerTables();
	await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow']);
	project = await createTeamProject('Marketing');
	await linkUserToProject(admin, project, 'project:admin');
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	await linkUserToProject(chatUser, project, 'project:chatUser');
	enableFlag();
});

describe('GET /projects/:projectId/mcp-servers/:serverId/tool-candidates', () => {
	it('lists the workflows of the project, each with the reason why it cannot be a tool', async () => {
		const serverId = await createServer();
		const callable = await createToolWorkflow('Get campaign numbers', {
			description: 'Numbers of a campaign',
		});
		const unpublished = await createWorkflow({ name: 'Draft only', nodes: [TRIGGER] }, project);
		const noTrigger = await createActiveWorkflow(
			{ name: 'Manual start', nodes: [MANUAL_TRIGGER], connections: {} },
			project,
		);
		const withForm = await createToolWorkflow('Ask with a form', {
			nodes: [TRIGGER, FORM],
			connections: { Start: { main: [[{ node: 'Form', type: 'main', index: 0 }]] } },
		});
		const closed = await createToolWorkflow('Closed', { settings: { callerPolicy: 'none' } });
		await createToolWorkflow('Other project', {}).then(async (workflow) => {
			// Moves the workflow out of the project, so that the picker does not show it.
			const other = await createTeamProject('Other');
			await Container.get(SharedWorkflowRepository).update(
				{ workflowId: workflow.id },
				{ projectId: other.id },
			);
		});
		const archived = await createToolWorkflow('Archived');
		await Container.get(WorkflowRepository).update(archived.id, { isArchived: true });

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tool-candidates`)
			.expect(200);

		const candidates: McpServerToolCandidate[] = response.body.data;
		expect(candidates).toHaveLength(5);
		expect(candidates).toEqual(
			expect.arrayContaining([
				{
					workflowId: callable.id,
					name: 'Get campaign numbers',
					description: 'Numbers of a campaign',
					reason: null,
				},
				expect.objectContaining({ workflowId: unpublished.id, reason: 'not_published' }),
				expect.objectContaining({ workflowId: noTrigger.id, reason: 'missing_trigger' }),
				expect.objectContaining({ workflowId: withForm.id, reason: 'incompatible_nodes' }),
				expect.objectContaining({ workflowId: closed.id, reason: 'caller_policy' }),
			]),
		);
	});

	it('marks a workflow that the server already has as "already added"', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tool-candidates`)
			.expect(200);

		expect(response.body.data).toEqual([
			expect.objectContaining({ workflowId: workflow.id, reason: 'already_added' }),
		]);
	});
});

describe('POST /projects/:projectId/mcp-servers/:serverId/tools', () => {
	it('saves each new tool with the default text and the draft source "defaults"', async () => {
		const serverId = await createServer();
		const first = await createToolWorkflow('Get campaign numbers', {
			description: 'Numbers of a campaign',
		});
		const second = await createToolWorkflow('Summarize: ticket history');

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [first.id, second.id] })
			.expect(200);

		const tools: McpServerToolResponse[] = response.body.data;
		expect(tools).toEqual([
			expect.objectContaining({
				serverId,
				kind: 'workflow',
				targetId: first.id,
				toolName: 'get_campaign_numbers',
				description: 'Numbers of a campaign',
				draftSource: 'defaults',
				position: 0,
				brokenReason: null,
			}),
			expect.objectContaining({
				targetId: second.id,
				toolName: 'summarize_ticket_history',
				description: '',
				position: 1,
			}),
		]);
	});

	it('adds _2 when the default name exists in the server', async () => {
		const serverId = await createServer();
		const first = await createToolWorkflow('Report');
		const second = await createToolWorkflow('report!');
		const third = await createToolWorkflow('REPORT');

		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [first.id] })
			.expect(200);
		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [second.id, third.id] })
			.expect(200);

		expect(response.body.data.map((tool: McpServerToolResponse) => tool.toolName)).toEqual([
			'report_2',
			'report_3',
		]);
	});

	it('sends the event "tool added" for each new tool', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);

		expect(emit).toHaveBeenCalledWith('mcp-server-tool-added', {
			serverId,
			userId: editor.id,
			toolId: expect.any(String),
			toolKind: 'workflow',
			draftSource: 'defaults',
			workflowTrigger: 'executeWorkflow',
			source: 'ui',
		});
		emit.mockRestore();
	});

	it('refuses a workflow that cannot be a tool, and saves nothing', async () => {
		const serverId = await createServer();
		const callable = await createToolWorkflow('Get campaign numbers');
		const noTrigger = await createWorkflow(
			{ name: 'Manual draft', nodes: [MANUAL_TRIGGER] },
			project,
		);

		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [callable.id, noTrigger.id] })
			.expect(400);

		const detail = await testServer.authAgentFor(editor).get(base(serverId)).expect(200);
		expect(detail.body.data.tools).toEqual([]);
	});

	it('allows adding an unpublished workflow with the trigger and returns brokenReason not_published', async () => {
		const serverId = await createServer();
		const unpublished = await createWorkflow({ name: 'Draft only', nodes: [TRIGGER] }, project);

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({
				workflowIds: [unpublished.id],
				toolName: 'draft_tool',
				description: 'Runs the draft workflow.',
				draftSource: 'ai',
			})
			.expect(200);

		expect(response.body.data).toEqual([
			expect.objectContaining({
				targetId: unpublished.id,
				toolName: 'draft_tool',
				description: 'Runs the draft workflow.',
				draftSource: 'ai',
				brokenReason: 'not_published',
			}),
		]);
	});

	it('reports an unpublished workflow without the trigger as missing_trigger', async () => {
		const serverId = await createServer();
		const manualDraft = await createWorkflow(
			{ name: 'Manual draft', nodes: [MANUAL_TRIGGER] },
			project,
		);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tool-candidates`)
			.expect(200);

		expect(response.body.data).toEqual([
			expect.objectContaining({ workflowId: manualDraft.id, reason: 'missing_trigger' }),
		]);
	});

	it('refuses custom tool text when adding multiple workflows', async () => {
		const serverId = await createServer();
		const first = await createToolWorkflow('First');
		const second = await createToolWorkflow('Second');

		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [first.id, second.id], toolName: 'one_name' })
			.expect(400);
	});

	it('refuses a custom tool name that another tool of the server already has', async () => {
		const serverId = await createServer();
		const first = await createToolWorkflow('First');
		const second = await createToolWorkflow('Second');
		const agent = testServer.authAgentFor(editor);

		await agent
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [first.id] })
			.expect(200);
		await agent
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [second.id], toolName: 'first' })
			.expect(409);
	});

	it('refuses a workflow that the server already has', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		const agent = testServer.authAgentFor(editor);

		await agent
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		await agent
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(409);
	});

	it('refuses a workflow of another project', async () => {
		const serverId = await createServer();
		const other = await createTeamProject('Other');
		const workflow = await createActiveWorkflow(
			{ name: 'Elsewhere', nodes: [TRIGGER], connections: {} },
			other,
		);

		await testServer
			.authAgentFor(owner)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(400);
	});

	it('refuses an unpublished workflow of another project with custom tool text, and saves nothing', async () => {
		const serverId = await createServer();
		const other = await createTeamProject('Other');
		const elsewhere = await createWorkflow({ name: 'Elsewhere', nodes: [TRIGGER] }, other);

		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [elsewhere.id], toolName: 'elsewhere', draftSource: 'ai' })
			.expect(400);

		expect(await findMcpServerTools(serverId)).toEqual([]);
	});

	it('saves one tool when the same workflow comes twice', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id, workflow.id] })
			.expect(200);

		expect(response.body.data.map((tool: McpServerToolResponse) => tool.toolName)).toEqual([
			'get_campaign_numbers',
		]);
	});

	it('refuses an unknown workflow id, and saves nothing', async () => {
		const serverId = await createServer();
		const callable = await createToolWorkflow('Get campaign numbers');

		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [callable.id, 'does-not-exist'] })
			.expect(400);

		const detail = await testServer.authAgentFor(editor).get(base(serverId)).expect(200);
		expect(detail.body.data.tools).toEqual([]);
	});

	it('cuts a long workflow description to 2000 characters', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers', {
			description: 'a'.repeat(2500),
		});

		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);

		expect(response.body.data[0].description).toBe('a'.repeat(2000));
	});
});

describe('PATCH /projects/:projectId/mcp-servers/:serverId/tools/:toolId', () => {
	async function addTool(serverId: string, name = 'Get campaign numbers') {
		const workflow = await createToolWorkflow(name);
		const response = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		const [tool]: McpServerToolResponse[] = response.body.data;
		return tool;
	}

	it('edits the tool name and the description, and sets the draft source to "edited"', async () => {
		const serverId = await createServer();
		const tool = await addTool(serverId);

		const response = await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ toolName: 'campaign_numbers', description: 'Use it for campaign questions.' })
			.expect(200);

		expect(response.body.data).toMatchObject({
			id: tool.id,
			toolName: 'campaign_numbers',
			description: 'Use it for campaign questions.',
			draftSource: 'edited',
		});
	});

	it.each(['Campaign', 'campaign-numbers', 'a'.repeat(65)])(
		'refuses the tool name %j',
		async (toolName) => {
			const serverId = await createServer();
			const tool = await addTool(serverId);

			await testServer
				.authAgentFor(editor)
				.patch(`${base(serverId)}/tools/${tool.id}`)
				.send({ toolName })
				.expect(400);
		},
	);

	it('refuses a tool name that another tool of the server has', async () => {
		const serverId = await createServer();
		const first = await addTool(serverId, 'First');
		const second = await addTool(serverId, 'Second');

		await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${second.id}`)
			.send({ toolName: first.toolName })
			.expect(409);
	});

	it('accepts a description of 2000 characters and refuses 2001 characters', async () => {
		const serverId = await createServer();
		const tool = await addTool(serverId);
		const agent = testServer.authAgentFor(editor);

		await agent
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ description: 'a'.repeat(2000) })
			.expect(200);
		await agent
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ description: 'b'.repeat(2001) })
			.expect(400);

		const detail = await agent.get(base(serverId)).expect(200);
		expect(detail.body.data.tools[0].description).toBe('a'.repeat(2000));
	});

	it('answers 404 for a tool of another server', async () => {
		const serverId = await createServer();
		const otherServerId = await createServer();
		const tool = await addTool(otherServerId);

		await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ description: 'x' })
			.expect(404);
	});
	it('stores the settings of trigger inputs, and GET of the tool returns them', async () => {
		const serverId = await createServer();
		const tool = await addTool(serverId);
		const agent = testServer.authAgentFor(editor);

		const patched = await agent
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({
				inputs: { email: { description: 'The email of the contact.', required: true } },
			})
			.expect(200);

		// Input settings are not the tool text, so the draft source stays.
		expect(patched.body.data).toMatchObject({ draftSource: 'defaults' });
		const detail = await agent.get(`${base(serverId)}/tools/${tool.id}`).expect(200);
		expect(detail.body.data.inputs).toEqual([
			{
				name: 'email',
				type: 'string',
				mode: 'ai',
				description: 'The email of the contact.',
				required: true,
			},
		]);
	});

	it('stores fixed input values and switches an input between AI and Fixed mode', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers', {
			nodes: [
				{
					...TRIGGER,
					parameters: {
						inputSource: 'workflowInputs',
						workflowInputs: {
							values: [
								{ name: 'email', type: 'string' },
								{ name: 'days', type: 'number' },
								{ name: 'active', type: 'boolean' },
							],
						},
					},
				},
			],
		});
		const agent = testServer.authAgentFor(editor);
		const added = await agent
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		const toolId: string = added.body.data[0].id;

		await agent
			.patch(`${base(serverId)}/tools/${toolId}`)
			.send({
				inputs: {
					email: { mode: 'ai', description: 'Contact email.', required: true },
					days: { mode: 'fixed', value: 30 },
					active: { mode: 'fixed', value: true },
				},
			})
			.expect(200);

		const fixedDetail = await agent.get(`${base(serverId)}/tools/${toolId}`).expect(200);
		expect(fixedDetail.body.data.inputs).toEqual([
			{ name: 'email', type: 'string', mode: 'ai', description: 'Contact email.', required: true },
			{ name: 'days', type: 'number', mode: 'fixed', value: 30 },
			{ name: 'active', type: 'boolean', mode: 'fixed', value: true },
		]);

		// Switch `days` back to AI mode.
		await agent
			.patch(`${base(serverId)}/tools/${toolId}`)
			.send({
				inputs: {
					days: { mode: 'ai', description: 'Number of days.', required: false },
				},
			})
			.expect(200);

		const aiDetail = await agent.get(`${base(serverId)}/tools/${toolId}`).expect(200);
		expect(aiDetail.body.data.inputs).toEqual([
			{ name: 'email', type: 'string', mode: 'ai', description: 'Contact email.', required: true },
			{ name: 'days', type: 'number', mode: 'ai', description: 'Number of days.', required: false },
			{ name: 'active', type: 'boolean', mode: 'fixed', value: true },
		]);
	});

	it('refuses a fixed value that does not match the trigger input type, or Expression mode', async () => {
		const serverId = await createServer();
		const tool = await addTool(serverId);
		const agent = testServer.authAgentFor(editor);

		await agent
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ inputs: { email: { mode: 'fixed', value: 123 } } })
			.expect(400);

		await agent
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ inputs: { email: { mode: 'expression', value: '={{ $json.email }}' } } })
			.expect(400);
	});

	it('ignores the settings of inputs that the trigger does not declare', async () => {
		const serverId = await createServer();
		const tool = await addTool(serverId);
		const agent = testServer.authAgentFor(editor);

		await agent
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ inputs: { unknown_input: { description: 'Not an input.', required: true } } })
			.expect(200);

		const [stored] = await findMcpServerTools(serverId);
		expect(stored.toolData).toBeNull();
		const detail = await agent.get(`${base(serverId)}/tools/${tool.id}`).expect(200);
		expect(detail.body.data.inputs).toEqual([
			{ name: 'email', type: 'string', mode: 'ai', description: '', required: false },
		]);
	});

	it('refuses input settings without the "required" setting', async () => {
		const serverId = await createServer();
		const tool = await addTool(serverId);

		await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${tool.id}`)
			.send({ inputs: { email: { description: 'The email.' } } })
			.expect(400);
	});
});

describe('DELETE /projects/:projectId/mcp-servers/:serverId/tools/:toolId', () => {
	it('removes the tool', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		const agent = testServer.authAgentFor(editor);
		const added = await agent
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);

		await agent.delete(`${base(serverId)}/tools/${added.body.data[0].id}`).expect(200);

		const detail = await agent.get(base(serverId)).expect(200);
		expect(detail.body.data.tools).toEqual([]);
	});
});

describe('GET /projects/:projectId/mcp-servers/:serverId', () => {
	it('returns the server with its tools', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);

		const response = await testServer.authAgentFor(viewer).get(base(serverId)).expect(200);

		expect(response.body.data).toMatchObject({
			id: serverId,
			projectId: project.id,
			name: 'Marketing tools',
			description: 'Campaign numbers for the marketing team.',
			tools: [{ toolName: 'get_campaign_numbers', brokenReason: null }],
		});
	});

	it('keeps a broken tool in the list, with the reason', async () => {
		const serverId = await createServer();
		const unpublish = await createToolWorkflow('Unpublish me');
		const remove = await createToolWorkflow('Delete me');
		const retrigger = await createToolWorkflow('Change my trigger');
		const move = await createToolWorkflow('Move me');
		await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [unpublish.id, remove.id, retrigger.id, move.id] })
			.expect(200);

		const workflows = Container.get(WorkflowRepository);
		await workflows.update(unpublish.id, { activeVersionId: null, active: false });
		await Container.get(WorkflowPublishedVersionRepository).removePublishedVersion(unpublish.id);
		await deleteWorkflowAndWebhooks(remove.id);
		await Container.get(WorkflowHistoryRepository).update(
			{ workflowId: retrigger.id },
			{ nodes: [MANUAL_TRIGGER] },
		);
		const other = await createTeamProject('Other', owner);
		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: move.id, role: 'workflow:owner' },
			{ projectId: other.id },
		);

		const response = await testServer.authAgentFor(editor).get(base(serverId)).expect(200);

		expect(
			response.body.data.tools.map((tool: McpServerToolResponse) => [
				tool.toolName,
				tool.brokenReason,
			]),
		).toEqual([
			['unpublish_me', 'not_published'],
			['delete_me', 'deleted'],
			['change_my_trigger', 'missing_trigger'],
			['move_me', 'moved'],
		]);
	});

	it('answers 404 for a server of another project', async () => {
		const other = await createTeamProject('Other', owner);
		const serverId = await createServer(other);

		await testServer.authAgentFor(owner).get(base(serverId)).expect(404);
	});
});

describe('GET /projects/:projectId/mcp-servers/:serverId/tools/:toolId', () => {
	it('returns source name, trigger inputs, and output fields from the last successful execution', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		const added = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		const toolId = added.body.data[0].id as string;

		await createExecution(
			{
				status: 'success',
				finished: true,
				data: stringify({
					resultData: {
						lastNodeExecuted: 'Format',
						runData: {
							Start: [
								{
									startTime: 0,
									executionTime: 1,
									data: { main: [[{ json: { email: 'a@example.com' } }]] },
								},
							],
							Format: [
								{
									startTime: 1,
									executionTime: 2,
									data: {
										main: [
											[
												{
													json: {
														campaign: 'Spring launch',
														clicks: 142,
														active: true,
													},
												},
											],
										],
									},
								},
							],
						},
					},
				}),
			},
			workflow,
		);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(200);

		const detail: McpServerToolDetailResponse = response.body.data;
		expect(detail).toMatchObject({
			id: toolId,
			toolName: 'get_campaign_numbers',
			brokenReason: null,
			sourceName: 'Get campaign numbers',
			inputs: [{ name: 'email', type: 'string' }],
			outputs: [
				{ name: 'campaign', type: 'string' },
				{ name: 'clicks', type: 'number' },
				{ name: 'active', type: 'boolean' },
			],
		});
	});

	it('returns null outputs when the workflow has no successful execution', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		const added = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		const toolId = added.body.data[0].id as string;

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(200);

		expect(response.body.data).toMatchObject({
			id: toolId,
			sourceName: 'Get campaign numbers',
			inputs: [{ name: 'email', type: 'string' }],
			outputs: null,
		});
	});

	it('still returns source name and trigger inputs when the workflow is unpublished', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Draft later');
		const added = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		const toolId = added.body.data[0].id as string;

		await Container.get(WorkflowRepository).update(workflow.id, {
			activeVersionId: null,
			active: false,
		});
		await Container.get(WorkflowPublishedVersionRepository).removePublishedVersion(workflow.id);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(200);

		expect(response.body.data).toMatchObject({
			id: toolId,
			brokenReason: 'not_published',
			sourceName: 'Draft later',
			inputs: [{ name: 'email', type: 'string' }],
			outputs: null,
		});
	});

	it('answers 404 for an unknown tool id', async () => {
		const serverId = await createServer();
		await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tools/${uuidv7()}`)
			.expect(404);
	});
});

describe('access', () => {
	type Call = [string, (serverId: string, toolId: string) => [string, string, object?]];
	const calls: Call[] = [
		['candidates', (s) => ['get', `${base(s)}/tool-candidates`]],
		['add', (s) => ['post', `${base(s)}/tools`, { workflowIds: ['x'] }]],
		['edit', (s, t) => ['patch', `${base(s)}/tools/${t}`, { description: 'x' }]],
		['draft', (s, t) => ['post', `${base(s)}/tools/${t}/draft`, {}]],
		['tool-draft', (s) => ['post', `${base(s)}/tool-draft`, { workflowId: 'x' }]],
		['remove', (s, t) => ['delete', `${base(s)}/tools/${t}`]],
	];

	async function setup() {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Get campaign numbers');
		const added = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		return { serverId, toolId: added.body.data[0].id as string };
	}

	async function send(user: User, [method, url, body]: [string, string, object?]) {
		const agent = testServer.authAgentFor(user);
		const request =
			method === 'get'
				? agent.get(url)
				: method === 'post'
					? agent.post(url)
					: method === 'patch'
						? agent.patch(url)
						: agent.delete(url);
		return await (body ? request.send(body) : request);
	}

	it.each(calls)('a project viewer cannot call "%s"', async (_name, call) => {
		const { serverId, toolId } = await setup();
		expect((await send(viewer, call(serverId, toolId))).status).toBe(403);
	});

	it.each(calls)('a chat user cannot call "%s"', async (_name, call) => {
		const { serverId, toolId } = await setup();
		expect((await send(chatUser, call(serverId, toolId))).status).toBe(403);
	});

	it.each(calls)('a person outside the project cannot call "%s"', async (_name, call) => {
		const { serverId, toolId } = await setup();
		expect((await send(outsider, call(serverId, toolId))).status).toBe(403);
	});

	it.each(calls)(
		'an editor cannot call "%s" on a server of another project through this project',
		async (_name, call) => {
			const other = await createTeamProject('Other', owner);
			const otherServerId = await createServer(other);
			const otherToolId = uuidv7();
			await createMcpServerTool({
				id: otherToolId,
				serverId: otherServerId,
				kind: 'workflow',
				targetId: null,
				toolName: 'other_tool',
				description: 'A tool of another project.',
				draftSource: 'defaults',
				position: 0,
			});

			expect((await send(editor, call(otherServerId, otherToolId))).status).toBe(404);
			expect(await findMcpServerTools(otherServerId)).toEqual([
				expect.objectContaining({
					id: otherToolId,
					toolName: 'other_tool',
					description: 'A tool of another project.',
				}),
			]);
		},
	);

	it('a project viewer reads the server and its tools, a chat user and an outsider cannot', async () => {
		const { serverId, toolId } = await setup();

		await testServer.authAgentFor(viewer).get(base(serverId)).expect(200);
		await testServer
			.authAgentFor(viewer)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(200);
		await testServer.authAgentFor(chatUser).get(base(serverId)).expect(403);
		await testServer
			.authAgentFor(chatUser)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(403);
		await testServer.authAgentFor(outsider).get(base(serverId)).expect(403);
		await testServer
			.authAgentFor(outsider)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(403);
	});

	it.each([
		['project admin', () => admin],
		['project editor', () => editor],
		['instance owner', () => owner],
	])(
		'a %s reads the server, lists the candidates, and adds, edits, and removes a tool',
		async (_role, user) => {
			const serverId = await createServer();
			const workflow = await createToolWorkflow('Get campaign numbers');
			const agent = testServer.authAgentFor(user());

			await agent.get(base(serverId)).expect(200);
			await agent.get(`${base(serverId)}/tool-candidates`).expect(200);
			const added = await agent
				.post(`${base(serverId)}/tools`)
				.send({ workflowIds: [workflow.id] })
				.expect(200);
			const toolId = added.body.data[0].id as string;
			await agent.get(`${base(serverId)}/tools/${toolId}`).expect(200);
			await agent
				.patch(`${base(serverId)}/tools/${toolId}`)
				.send({ description: 'Campaign numbers.' })
				.expect(200);
			await agent.delete(`${base(serverId)}/tools/${toolId}`).expect(200);
		},
	);

	it('answers 404 on every route when the flag is off', async () => {
		const { serverId, toolId } = await setup();
		enableFlag(false);

		await testServer.authAgentFor(editor).get(base(serverId)).expect(404);
		await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tools/${toolId}`)
			.expect(404);
		for (const [, call] of calls) {
			expect((await send(editor, call(serverId, toolId))).status).toBe(404);
		}
	});

	it('keeps the tools of a deleted server out of reach', async () => {
		const { serverId, toolId } = await setup();
		await softDeleteMcpServer({ id: serverId });

		await testServer.authAgentFor(editor).get(base(serverId)).expect(404);
		await testServer
			.authAgentFor(editor)
			.delete(`${base(serverId)}/tools/${toolId}`)
			.expect(404);
		expect((await findMcpServerTools(serverId)).length).toBe(1);
	});
});

describe('Workflows with other supported triggers', () => {
	const WEBHOOK_TRIGGER: INode = {
		id: 'webhook',
		name: 'Webhook',
		type: 'n8n-nodes-base.webhook',
		typeVersion: 2,
		position: [0, 0],
		parameters: { path: 'leads', httpMethod: 'POST' },
	};
	const FORM_TRIGGER: INode = {
		id: 'form-trigger',
		name: 'On form submission',
		type: 'n8n-nodes-base.formTrigger',
		typeVersion: 2.5,
		position: [0, 0],
		parameters: {
			formFields: {
				values: [
					{ fieldLabel: 'Lead name', fieldName: 'lead_name', fieldType: 'text' },
					{ fieldLabel: 'Budget', fieldType: 'number' },
				],
			},
		},
	};
	const CHAT_TRIGGER: INode = {
		id: 'chat-trigger',
		name: 'Chat Trigger',
		type: '@n8n/n8n-nodes-langchain.chatTrigger',
		typeVersion: 1.4,
		position: [0, 0],
		parameters: {},
	};
	const SCHEDULE_TRIGGER: INode = {
		id: 'schedule-trigger',
		name: 'Schedule Trigger',
		type: 'n8n-nodes-base.scheduleTrigger',
		typeVersion: 1.3,
		position: [0, 0],
		parameters: {},
	};

	it('lists Webhook, Form Trigger, Chat Trigger, and Schedule Trigger workflows as available candidates', async () => {
		const serverId = await createServer();
		const webhookWf = await createActiveWorkflow(
			{ name: 'Webhook ingest', nodes: [WEBHOOK_TRIGGER], connections: {} },
			project,
		);
		const formWf = await createActiveWorkflow(
			{ name: 'Lead form', nodes: [FORM_TRIGGER], connections: {} },
			project,
		);
		const chatWf = await createActiveWorkflow(
			{ name: 'Support chat', nodes: [CHAT_TRIGGER], connections: {} },
			project,
		);
		const scheduleWf = await createActiveWorkflow(
			{ name: 'Daily digest', nodes: [SCHEDULE_TRIGGER], connections: {} },
			project,
		);
		const multiPageFormWf = await createActiveWorkflow(
			{
				name: 'Multi-page form',
				nodes: [FORM_TRIGGER, FORM],
				connections: {
					'On form submission': { main: [[{ node: 'Form', type: 'main', index: 0 }]] },
				},
			},
			project,
		);
		const respondToChatWf = await createActiveWorkflow(
			{
				name: 'Interactive chat',
				nodes: [
					{ ...CHAT_TRIGGER, parameters: { options: { responseMode: 'responseNodes' } } },
					{
						id: 'respond-chat',
						name: 'Respond to Chat',
						type: '@n8n/n8n-nodes-langchain.chat',
						typeVersion: 1.3,
						position: [200, 0],
						parameters: {},
					},
				],
				connections: {
					'Chat Trigger': { main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]] },
				},
			},
			project,
		);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base(serverId)}/tool-candidates`)
			.expect(200);

		const candidates: McpServerToolCandidate[] = response.body.data;
		expect(candidates).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ workflowId: webhookWf.id, reason: null }),
				expect.objectContaining({ workflowId: formWf.id, reason: null }),
				expect.objectContaining({ workflowId: chatWf.id, reason: null }),
				expect.objectContaining({ workflowId: scheduleWf.id, reason: null }),
				expect.objectContaining({ workflowId: multiPageFormWf.id, reason: 'incompatible_nodes' }),
				expect.objectContaining({ workflowId: respondToChatWf.id, reason: 'incompatible_nodes' }),
			]),
		);
	});

	it('adds workflows with other triggers, inspects their inputs, and saves input settings', async () => {
		const serverId = await createServer();
		const webhookWf = await createActiveWorkflow(
			{ name: 'Webhook ingest', nodes: [WEBHOOK_TRIGGER], connections: {} },
			project,
		);
		const formWf = await createActiveWorkflow(
			{ name: 'Lead form', nodes: [FORM_TRIGGER], connections: {} },
			project,
		);
		const chatWf = await createActiveWorkflow(
			{ name: 'Support chat', nodes: [CHAT_TRIGGER], connections: {} },
			project,
		);
		const scheduleWf = await createActiveWorkflow(
			{ name: 'Daily digest', nodes: [SCHEDULE_TRIGGER], connections: {} },
			project,
		);

		const added = await testServer
			.authAgentFor(editor)
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [webhookWf.id, formWf.id, chatWf.id, scheduleWf.id] })
			.expect(200);

		const tools: McpServerToolResponse[] = added.body.data;
		expect(tools.map((t) => [t.toolName, t.brokenReason])).toEqual([
			['webhook_ingest', null],
			['lead_form', null],
			['support_chat', null],
			['daily_digest', null],
		]);

		const [webhookTool, formTool, chatTool, scheduleTool] = tools;

		const webhookDetail: McpServerToolDetailResponse = (
			await testServer
				.authAgentFor(editor)
				.get(`${base(serverId)}/tools/${webhookTool.id}`)
				.expect(200)
		).body.data;
		expect(webhookDetail.inputs.map((f) => [f.name, f.type])).toEqual([
			['body', 'any'],
			['query', 'object'],
			['headers', 'object'],
		]);

		// Pin headers to a fixed object and mark body as required on the webhook tool.
		await testServer
			.authAgentFor(editor)
			.patch(`${base(serverId)}/tools/${webhookTool.id}`)
			.send({
				inputs: {
					body: { mode: 'ai', description: 'Lead payload.', required: true },
					headers: { mode: 'fixed', value: { 'x-source': 'mcp' } },
				},
			})
			.expect(200);

		const formDetail: McpServerToolDetailResponse = (
			await testServer
				.authAgentFor(editor)
				.get(`${base(serverId)}/tools/${formTool.id}`)
				.expect(200)
		).body.data;
		expect(formDetail.inputs.map((f) => [f.name, f.type])).toEqual([
			['lead_name', 'string'],
			['Budget', 'number'],
		]);

		const chatDetail: McpServerToolDetailResponse = (
			await testServer
				.authAgentFor(editor)
				.get(`${base(serverId)}/tools/${chatTool.id}`)
				.expect(200)
		).body.data;
		expect(chatDetail.inputs.map((f) => [f.name, f.type])).toEqual([
			['chatInput', 'string'],
			['sessionId', 'string'],
		]);

		const scheduleDetail: McpServerToolDetailResponse = (
			await testServer
				.authAgentFor(editor)
				.get(`${base(serverId)}/tools/${scheduleTool.id}`)
				.expect(200)
		).body.data;
		expect(scheduleDetail.inputs).toEqual([]);
	});
});

describe('workflow tool route permissions', () => {
	it.each([
		['without workflow scopes', ['mcpServer:read', 'mcpServer:update'] as const],
		[
			'without workflow:execute',
			['mcpServer:read', 'mcpServer:update', 'workflow:list', 'workflow:read'] as const,
		],
		[
			'without workflow:read',
			['mcpServer:read', 'mcpServer:update', 'workflow:list', 'workflow:execute'] as const,
		],
		[
			'without workflow:list',
			['mcpServer:read', 'mcpServer:update', 'workflow:read', 'workflow:execute'] as const,
		],
	])(
		'returns 403 for workflow tool endpoints when a custom role has mcpServer:update %s',
		async (_label, scopeSlugs) => {
			const serverId = await createServer();
			const workflow = await createToolWorkflow('Project workflow');
			const existingTool = await createMcpServerTool({
				serverId,
				targetId: workflow.id,
				toolName: 'existing_tool',
				description: 'Initial description',
			});
			const otherWorkflow = await createToolWorkflow('Another workflow');

			const role = await createCustomRoleWithScopeSlugs([...scopeSlugs], { roleType: 'project' });
			const customUser = await createMember();
			await linkUserToProject(customUser, project, role.slug);

			const agent = testServer.authAgentFor(customUser);

			await agent.get(`${base(serverId)}/tool-candidates`).expect(403);
			await agent
				.post(`${base(serverId)}/tools`)
				.send({ workflowIds: [otherWorkflow.id] })
				.expect(403);
			await agent
				.post(`${base(serverId)}/tool-draft`)
				.send({ workflowId: otherWorkflow.id })
				.expect(403);
			await agent
				.post(`${base(serverId)}/tools/${existingTool.id}/draft`)
				.send({})
				.expect(403);
			await agent
				.patch(`${base(serverId)}/tools/${existingTool.id}`)
				.send({ inputs: { email: { mode: 'fixed', value: 'user@example.com' } } })
				.expect(403);

			// Text edits on existing tools remain governed by mcpServer:update.
			await agent
				.patch(`${base(serverId)}/tools/${existingTool.id}`)
				.send({ description: 'Updated description' })
				.expect(200);

			const tools = await findMcpServerTools(serverId);
			expect(tools.map((t) => t.targetId)).toEqual([workflow.id]);
		},
	);

	it('allows workflow tool endpoints when a custom role has mcpServer:update and workflow list, read, and execute', async () => {
		const serverId = await createServer();
		const workflow = await createToolWorkflow('Project workflow');
		const role = await createCustomRoleWithScopeSlugs(
			['mcpServer:read', 'mcpServer:update', 'workflow:list', 'workflow:read', 'workflow:execute'],
			{ roleType: 'project' },
		);
		const customUser = await createMember();
		await linkUserToProject(customUser, project, role.slug);

		const agent = testServer.authAgentFor(customUser);

		const candidates = await agent.get(`${base(serverId)}/tool-candidates`).expect(200);
		expect(candidates.body.data).toEqual(
			expect.arrayContaining([expect.objectContaining({ workflowId: workflow.id, reason: null })]),
		);

		const added = await agent
			.post(`${base(serverId)}/tools`)
			.send({ workflowIds: [workflow.id] })
			.expect(200);
		expect(added.body.data).toHaveLength(1);
	});
});
