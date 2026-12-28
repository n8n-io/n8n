import type { McpObservability } from '@n8n/backend-services/observability';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { Transaction, User } from '@n8n/db';
import { BadRequestError, ConflictError, ForbiddenError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerToolsService } from '../services/mcp-server-tools.service';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import { McpServerNodeToolTextFixedError } from '../errors/mcp-server-node-tool-text-fixed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerSkillTakenError } from '../errors/mcp-server-skill-taken.error';
import { McpServerToolNameTakenError } from '../errors/mcp-server-tool-name-taken.error';
import { McpServerToolNotFoundError } from '../errors/mcp-server-tool-not-found.error';
import { McpServerWorkflowToolTakenError } from '../errors/mcp-server-workflow-tool-taken.error';
import type { SkillPort } from '../ports/skill.port';
import type { WorkflowToolListItem } from '../ports/workflow-tool.port';
import type { AgentToolPort } from '../ports/agent-tool.port';
import type { NodeToolPort } from '../ports/node-tool.port';
import { mockMcpServerPorts } from './test-utils/ports';
import { FAKE_DRAFT_VERSION_ID, fakeDraft, fakeMcpServerDrafts } from './test-utils/drafts';

const PROJECT_ID = 'project-1';
const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const USER = mock<User>({ id: 'user-1' });
/** The draft that the server has before a save. A save writes to `FAKE_DRAFT_VERSION_ID`. */
const SERVER_VERSION_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a0d';

function serverRecord() {
	return mock<McpServerRecord>({
		id: SERVER_ID,
		projectId: PROJECT_ID,
		versionId: SERVER_VERSION_ID,
	});
}

function workflow(workflowId: string, name: string, description: string | null = null) {
	return { workflowId, name, description } satisfies WorkflowToolListItem;
}

function setup(workflows: WorkflowToolListItem[], unusable: string[] = [], added: string[] = []) {
	const servers = mock<McpServerRepository>();
	const tools = mock<McpServerToolRepository>();
	const { workflows: ports, textDrafts } = mockMcpServerPorts();
	servers.findInProject.mockResolvedValue(serverRecord());
	tools.listByVersion.mockResolvedValue(
		added.map((targetId) => mock<McpServerTool>({ targetId, kind: 'workflow' })),
	);
	ports.list.mockResolvedValue(workflows);
	ports.check.mockImplementation(async (_projectId, workflowId) =>
		unusable.includes(workflowId)
			? { callable: false, reason: 'not_published' }
			: { callable: true },
	);
	const service = new McpServerToolsService(
		servers,
		tools,
		ports,
		textDrafts,
		mock<EventService>(),
		mock<Logger>(),
		mock<AgentToolPort>(),
		mock<NodeToolPort>(),
		mock<SkillPort>(),
		fakeMcpServerDrafts(),
		mock<McpObservability>(),
	);
	return { service, ports };
}

describe('McpServerToolsService.findCandidates', () => {
	const many = Array.from({ length: 40 }, (_, i) =>
		workflow(`workflow-${i}`, `Workflow ${String(i).padStart(2, '0')}`),
	);

	it('checks only the workflows that it needs to fill the page', async () => {
		const { service, ports } = setup(many);

		const page = await service.findCandidates(USER, PROJECT_ID, SERVER_ID, { limit: 5 });

		expect(page.candidates.map(({ name }) => name)).toEqual([
			'Workflow 00',
			'Workflow 01',
			'Workflow 02',
			'Workflow 03',
			'Workflow 04',
		]);
		expect(page).toMatchObject({ unusable: 0, more: true });
		// One batch of 10 is enough for 5 rows and the proof of a sixth.
		expect(ports.check).toHaveBeenCalledTimes(10);
	});

	it('leaves out the workflows that cannot be a tool or are already tools, and counts only the first', async () => {
		const { service } = setup(
			[workflow('a', 'Alpha'), workflow('b', 'Bravo'), workflow('c', 'Charlie')],
			['b'],
			['c'],
		);

		const page = await service.findCandidates(USER, PROJECT_ID, SERVER_ID, { limit: 10 });

		expect(page.candidates).toEqual([
			{ workflowId: 'a', name: 'Alpha', description: null, reason: null },
		]);
		expect(page).toMatchObject({ unusable: 1, more: false });
	});

	it('leaves out a tool whose workflow the project no longer owns', async () => {
		const { service, ports } = setup([workflow('a', 'Alpha')], [], ['a']);
		ports.check.mockResolvedValue({ callable: false, reason: 'not_found' });

		const page = await service.findCandidates(USER, PROJECT_ID, SERVER_ID, {
			limit: 10,
			includeUnusable: true,
		});

		expect(page.candidates).toEqual([]);
	});

	it('stops after 200 checks and says that more workflows exist', async () => {
		const unpublished = Array.from({ length: 500 }, (_, i) =>
			workflow(`w-${i}`, `Workflow ${String(i).padStart(3, '0')}`),
		);
		const { service, ports } = setup(
			unpublished,
			unpublished.map(({ workflowId }) => workflowId),
		);

		const page = await service.findCandidates(USER, PROJECT_ID, SERVER_ID, { limit: 1 });

		expect(ports.check).toHaveBeenCalledTimes(200);
		expect(page).toMatchObject({ candidates: [], unusable: 200, more: true });
	});

	it('lists the workflows that cannot be a tool, with the reason, on request', async () => {
		const { service } = setup([workflow('a', 'Alpha'), workflow('b', 'Bravo')], ['b']);

		const page = await service.findCandidates(USER, PROJECT_ID, SERVER_ID, {
			limit: 10,
			includeUnusable: true,
		});

		expect(page.candidates).toEqual([
			expect.objectContaining({ workflowId: 'a', reason: null }),
			expect.objectContaining({ workflowId: 'b', reason: 'not_published' }),
		]);
		expect(page.unusable).toBe(0);
	});

	it('matches the query on the name or the description, in any case', async () => {
		const { service, ports } = setup([
			workflow('a', 'Lead score'),
			workflow('b', 'Invoice', 'Scores the LEADS of a campaign'),
			workflow('c', 'Ticket history'),
		]);

		const page = await service.findCandidates(USER, PROJECT_ID, SERVER_ID, {
			query: 'lead',
			limit: 10,
		});

		expect(page.candidates.map(({ workflowId }) => workflowId)).toEqual(['b', 'a']);
		expect(ports.check).toHaveBeenCalledTimes(2);
	});
});

describe('McpServerToolsService reads for an approval card', () => {
	it('reads the names of the given workflows, with no check', async () => {
		const { service, ports } = setup([workflow('a', 'Alpha')]);

		await expect(service.workflowNames(USER, PROJECT_ID, ['a'])).resolves.toEqual([
			{ workflowId: 'a', name: 'Alpha' },
		]);
		expect(ports.list).toHaveBeenCalledWith(PROJECT_ID, ['a']);
		expect(ports.check).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService.listTools', () => {
	it('reports a moved workflow tool as broken with reason moved', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const now = new Date();
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.listByVersion.mockResolvedValue([
			mock<McpServerTool>({
				id: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a04',
				key: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a04',
				serverId: SERVER_ID,
				kind: 'workflow',
				targetId: 'workflow-moved',
				toolName: 'moved_tool',
				description: 'Moved workflow',
				draftSource: 'edited',
				position: 0,
				createdAt: now,
				updatedAt: now,
			}),
		]);
		workflows.check.mockResolvedValue({ callable: false, reason: 'moved' });
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const result = await service.listTools(PROJECT_ID, SERVER_ID);

		expect(result).toEqual([
			expect.objectContaining({ toolName: 'moved_tool', brokenReason: 'moved' }),
		]);
	});

	describe('a tool with a fixed input', () => {
		function setupFixed(regionType: string) {
			const servers = mock<McpServerRepository>();
			const tools = mock<McpServerToolRepository>();
			const { workflows, textDrafts } = mockMcpServerPorts();
			const now = new Date();
			servers.findInProject.mockResolvedValue(serverRecord());
			tools.listByVersion.mockResolvedValue([
				mock<McpServerTool>({
					id: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a05',
					key: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a05',
					serverId: SERVER_ID,
					kind: 'workflow',
					targetId: 'workflow-fixed',
					toolName: 'regional_report',
					description: 'Regional report',
					draftSource: 'edited',
					position: 0,
					toolData: { inputs: { region: { mode: 'fixed', value: 'eu' } } },
					createdAt: now,
					updatedAt: now,
				}),
			]);
			workflows.describe.mockResolvedValue({
				callable: true,
				name: 'Regional report',
				description: null,
				inputSchema: {
					type: 'object',
					properties: { region: { type: [regionType, 'null'] } },
					additionalProperties: false,
				},
				nodeNames: [],
			});
			const service = new McpServerToolsService(
				servers,
				tools,
				workflows,
				textDrafts,
				mock<EventService>(),
				mock<Logger>(),
				mock<AgentToolPort>(),
				mock<NodeToolPort>(),
				mock<SkillPort>(),
				fakeMcpServerDrafts(),
				mock<McpObservability>(),
			);
			return { service, workflows };
		}

		it('reports the tool as broken when the fixed value no longer matches the trigger input type', async () => {
			const { service, workflows } = setupFixed('number');

			const result = await service.listTools(PROJECT_ID, SERVER_ID);

			expect(result).toEqual([
				expect.objectContaining({
					toolName: 'regional_report',
					brokenReason: 'invalid_fixed_value',
				}),
			]);
			expect(workflows.check).not.toHaveBeenCalled();
		});

		it('reports the tool as not broken when the fixed value matches the trigger input type', async () => {
			const { service } = setupFixed('string');

			const result = await service.listTools(PROJECT_ID, SERVER_ID);

			expect(result).toEqual([
				expect.objectContaining({ toolName: 'regional_report', brokenReason: null }),
			]);
		});

		it('reports the refusal of the workflow before the fixed value check', async () => {
			const { service, workflows } = setupFixed('number');
			workflows.describe.mockResolvedValue({ callable: false, reason: 'not_published' });

			const result = await service.listTools(PROJECT_ID, SERVER_ID);

			expect(result).toEqual([expect.objectContaining({ brokenReason: 'not_published' })]);
		});
	});
});

describe('McpServerToolsService.updateTool', () => {
	const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';
	const ACTOR = { userId: 'user-1', source: 'ui' as const };

	function setupTool() {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const tool = mock<McpServerTool>({
			id: TOOL_ID,
			key: TOOL_ID,
			serverId: SERVER_ID,
			kind: 'workflow',
			targetId: 'workflow-1',
			draftSource: 'defaults',
			toolData: { inputs: { days: { description: 'How many days.', required: false } } },
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(tool);
		tools.updateInVersion.mockImplementation(
			async (_serverId, _toolId, changes) => ({ ...tool, ...changes }) as McpServerTool,
		);
		tools.deleteInVersion.mockResolvedValue(true);
		const events = mock<EventService>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		workflows.check.mockResolvedValue({ callable: true });
		workflows.listInputs.mockResolvedValue([
			{ name: 'campaign_id', type: 'string' },
			{ name: 'days', type: 'number' },
		]);
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			events,
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);
		return { service, tools, workflows, events, tool };
	}

	it('marks an edit of the builder as edited and emits mcp-server-tool-updated', async () => {
		const { service, tools, events } = setupTool();

		await service.updateTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, { description: 'New' }, ACTOR);

		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				description: 'New',
				draftSource: 'edited',
			},
			{},
		);
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			toolKind: 'workflow',
			fields: ['description'],
			draftSource: 'edited',
		});
	});

	it('keeps the draft source that the caller gives, such as ai for the Assistant', async () => {
		const { service, tools, events } = setupTool();
		const assistantActor = { userId: 'user-1', source: 'assistant' as const, threadId: 'thread-1' };

		await service.updateTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{ description: 'New' },
			assistantActor,
			'ai',
		);

		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				description: 'New',
				draftSource: 'ai',
			},
			{},
		);
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-updated', {
			...assistantActor,
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			toolKind: 'workflow',
			fields: ['description'],
			draftSource: 'ai',
		});
	});

	it('stores the settings of trigger inputs, keeps the other inputs, and ignores unknown names', async () => {
		const { service, tools, workflows, events } = setupTool();

		await service.updateTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{
				inputs: {
					campaign_id: { mode: 'ai', description: 'The ID of the campaign.', required: true },
					unknown_input: { mode: 'ai', description: 'Not in the trigger.', required: true },
				},
			},
			ACTOR,
		);

		expect(workflows.listInputs).toHaveBeenCalledWith(PROJECT_ID, 'workflow-1');
		// A change of only the input settings is not a change of the tool text.
		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				toolData: {
					inputs: {
						days: { mode: 'ai', description: 'How many days.', required: false },
						campaign_id: { mode: 'ai', description: 'The ID of the campaign.', required: true },
					},
				},
			},
			{},
		);
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			toolKind: 'workflow',
			fields: ['inputs'],
			draftSource: 'defaults',
		});
	});

	it('saves nothing and emits no event when every input name is unknown', async () => {
		const { service, tools, events } = setupTool();

		await service.updateTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{
				inputs: {
					unknown_input: { mode: 'ai', description: 'Not in the trigger.', required: true },
				},
			},
			ACTOR,
		);

		expect(tools.updateInVersion).not.toHaveBeenCalled();
		expect(events.emit).not.toHaveBeenCalled();
	});

	it('saves the text and the input settings in one update', async () => {
		const { service, tools, events } = setupTool();

		await service.updateTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{
				description: 'New',
				inputs: { days: { mode: 'ai', description: 'The number of days.', required: true } },
			},
			ACTOR,
		);

		expect(tools.updateInVersion).toHaveBeenCalledTimes(1);
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			toolKind: 'workflow',
			fields: ['description', 'inputs'],
			draftSource: 'edited',
		});
		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				description: 'New',
				draftSource: 'edited',
				toolData: {
					inputs: { days: { mode: 'ai', description: 'The number of days.', required: true } },
				},
			},
			{},
		);
	});
});

describe('McpServerToolsService.draftTool saves a drafted name', () => {
	const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a03';
	const ACTOR = { userId: 'user-1', source: 'ui' } as const;

	function setupDraft(toolData: McpServerTool['toolData'] = null) {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const tool = mock<McpServerTool>({
			id: TOOL_ID,
			key: TOOL_ID,
			serverId: SERVER_ID,
			kind: 'workflow',
			targetId: 'workflow-1',
			toolName: 'old_name',
			description: 'Old text.',
			toolData,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(tool);
		tools.listByVersion.mockResolvedValue([]);
		// The write reads the row again. By default the row did not change since the draft started.
		tools.updateInVersionFromCurrent.mockImplementation(
			async (versionId, key, build, ctx) =>
				await tools.updateInVersion(versionId, key, build(tool), ctx),
		);
		textDrafts.isAvailable.mockResolvedValue(true);
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({ toolName: 'get_campaign', description: 'Returns one campaign.' }),
		});
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Campaign',
			description: null,
			inputSchema: { type: 'object', additionalProperties: true },
			nodeNames: [],
		});
		const events = mock<EventService>();
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			events,
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);
		const draft = async () =>
			await service.draftTool(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR);
		return { draft, tools, tool, service, textDrafts, workflows, events };
	}

	it('refuses to draft a node tool, and sends no draft event', async () => {
		const { draft, tool, textDrafts, events } = setupDraft();
		tool.kind = 'node';

		await expect(draft()).rejects.toBeInstanceOf(BadRequestError);
		expect(textDrafts.draft).not.toHaveBeenCalled();
		expect(events.emit).not.toHaveBeenCalled();
	});

	it('reads the tool from the current draft and writes the draft text to the new draft', async () => {
		const { draft, tools, tool } = setupDraft();
		tools.updateInVersion.mockResolvedValue(tool);

		await draft();

		expect(tools.findInVersion).toHaveBeenCalledWith(SERVER_VERSION_ID, TOOL_ID);
		expect(tools.updateInVersionFromCurrent).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			expect.any(Function),
			{},
		);
	});

	it('sends the draft event with the stage "tool"', async () => {
		const { draft, tools, tool, events } = setupDraft();
		tools.updateInVersion.mockResolvedValue(tool);

		await draft();

		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-drafted', {
			...ACTOR,
			serverId: SERVER_ID,
			field: 'both',
			stage: 'tool',
			status: 'drafted',
			durationMs: expect.any(Number),
		});
	});

	const INPUT_SCHEMA = {
		type: 'object' as const,
		properties: {
			campaign_id: { type: ['string', 'null'] },
			days: { type: ['number', 'null'] },
		},
		additionalProperties: false,
	};

	it('saves the drafted input descriptions, without overwriting a description of the builder', async () => {
		const { draft, tools, tool, textDrafts, workflows } = setupDraft({
			inputs: { days: { description: 'Days of the builder.', required: true } },
		});
		tools.updateInVersion.mockResolvedValue(tool);
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Campaign',
			description: null,
			inputSchema: INPUT_SCHEMA,
			nodeNames: [],
		});
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				inputDescriptions: { campaign_id: 'The ID of the campaign.', days: 'The days.' },
			}),
		});

		const result = await draft();

		expect(result).toMatchObject({
			status: 'drafted',
			inputDescriptions: { campaign_id: 'The ID of the campaign.', days: 'The days.' },
		});
		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				draftSource: 'ai',
				toolData: {
					inputs: {
						days: { mode: 'ai', description: 'Days of the builder.', required: true },
						campaign_id: { mode: 'ai', description: 'The ID of the campaign.', required: false },
					},
				},
			},
			{},
		);
	});

	it('keeps fixed inputs unchanged when drafting a tool', async () => {
		const { draft, tools, tool, textDrafts, workflows } = setupDraft({
			inputs: { days: { mode: 'fixed', value: 30 } },
		});
		tools.updateInVersion.mockResolvedValue(tool);
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Campaign',
			description: null,
			inputSchema: INPUT_SCHEMA,
			nodeNames: [],
		});
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				inputDescriptions: { campaign_id: 'The ID of the campaign.', days: 'The days.' },
			}),
		});

		const result = await draft();

		expect(result.status).toBe('drafted');
		expect(result.inputDescriptions).toEqual({ campaign_id: 'The ID of the campaign.' });
		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				draftSource: 'ai',
				toolData: {
					inputs: {
						days: { mode: 'fixed', value: 30 },
						campaign_id: { mode: 'ai', description: 'The ID of the campaign.', required: false },
					},
				},
			},
			{},
		);
	});

	it('keeps a fixed value that the builder saved while the model wrote the draft', async () => {
		const { draft, tools, tool, textDrafts, workflows } = setupDraft();
		const savedMeanwhile = mock<McpServerTool>({
			...tool,
			toolData: { inputs: { days: { mode: 'fixed', value: 30 } } },
		});
		tools.updateInVersionFromCurrent.mockImplementation(
			async (versionId, key, build, ctx) =>
				await tools.updateInVersion(versionId, key, build(savedMeanwhile), ctx),
		);
		tools.updateInVersion.mockResolvedValue(tool);
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Campaign',
			description: null,
			inputSchema: INPUT_SCHEMA,
			nodeNames: [],
		});
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				inputDescriptions: { campaign_id: 'The ID of the campaign.', days: 'The days.' },
			}),
		});

		await draft();

		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				draftSource: 'ai',
				toolData: {
					inputs: {
						days: { mode: 'fixed', value: 30 },
						campaign_id: { mode: 'ai', description: 'The ID of the campaign.', required: false },
					},
				},
			},
			{},
		);
	});

	it.each([undefined, 'description' as const])(
		'leaves fixed inputs out of the prompt of the model (field %s)',
		async (field) => {
			const { service, tools, tool, textDrafts, workflows } = setupDraft({
				inputs: { days: { mode: 'fixed', value: 30 } },
			});
			tools.updateInVersion.mockResolvedValue(tool);
			workflows.describe.mockResolvedValue({
				callable: true,
				name: 'Campaign',
				description: null,
				inputSchema: INPUT_SCHEMA,
				nodeNames: [],
			});
			textDrafts.draft.mockResolvedValue({
				status: 'drafted',
				text: JSON.stringify({ toolName: 'get_campaign', description: 'Returns one campaign.' }),
			});

			await service.draftTool(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR, field);

			const prompt = textDrafts.draft.mock.calls[0][1];
			expect(prompt).toContain('campaign_id');
			expect(prompt).not.toContain('days');
		},
	);

	it('saves the name and the description when the input descriptions are broken', async () => {
		const { draft, tools, tool, textDrafts, workflows } = setupDraft();
		tools.updateInVersion.mockResolvedValue(tool);
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Campaign',
			description: null,
			inputSchema: INPUT_SCHEMA,
			nodeNames: [],
		});
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				inputDescriptions: 'broken',
			}),
		});

		await expect(draft()).resolves.toMatchObject({ status: 'drafted', inputDescriptions: {} });
		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				draftSource: 'ai',
			},
			{},
		);
	});

	it('drafts the description of one input without saving it when persist is false', async () => {
		const { service, tools, textDrafts, workflows } = setupDraft({
			inputs: { days: { description: 'Old days.', required: true } },
		});
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Campaign',
			description: null,
			inputSchema: INPUT_SCHEMA,
			nodeNames: [],
		});
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({ inputDescription: 'The number of days, from 1 to 90.' }),
		});

		const result = await service.draftTool(
			mock<User>(),
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			ACTOR,
			'inputDescription',
			{ persist: false, inputName: 'days' },
		);

		expect(textDrafts.draft.mock.calls[0][1]).toContain(
			'The current description of the input "days": Old days.',
		);
		expect(result).toMatchObject({
			status: 'drafted',
			tool: { toolName: 'old_name', description: 'Old text.' },
			inputDescriptions: { days: 'The number of days, from 1 to 90.' },
		});
		expect(tools.updateInVersion).not.toHaveBeenCalled();
	});

	it.each([['unknown_input'], [undefined]])(
		'refuses to draft the description of the input %s that the trigger does not declare',
		async (inputName) => {
			const { service, textDrafts, workflows } = setupDraft();
			workflows.describe.mockResolvedValue({
				callable: true,
				name: 'Campaign',
				description: null,
				inputSchema: INPUT_SCHEMA,
				nodeNames: [],
			});

			await expect(
				service.draftTool(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR, 'inputDescription', {
					persist: false,
					inputName,
				}),
			).rejects.toBeInstanceOf(BadRequestError);
			expect(textDrafts.draft).not.toHaveBeenCalled();
		},
	);

	it('tries again when another draft took the name first', async () => {
		const { draft, tools, tool } = setupDraft();
		const competing = mock<McpServerTool>({
			id: 'other-tool',
			key: 'other-tool',
			toolName: 'get_campaign',
		});
		tools.listByVersion.mockResolvedValueOnce([]).mockResolvedValueOnce([tool, competing]);
		tools.updateInVersion
			.mockRejectedValueOnce(new McpServerToolNameTakenError())
			.mockResolvedValueOnce(tool);

		await expect(draft()).resolves.toMatchObject({ status: 'drafted' });
		expect(tools.updateInVersion).toHaveBeenCalledTimes(2);
		expect(tools.updateInVersion).toHaveBeenNthCalledWith(
			1,
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			expect.objectContaining({ toolName: 'get_campaign' }),
			{},
		);
		expect(tools.updateInVersion).toHaveBeenNthCalledWith(
			2,
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			expect.objectContaining({ toolName: 'get_campaign_2' }),
			{},
		);
	});

	it('does not try again on another conflict', async () => {
		const { draft, tools } = setupDraft();
		const conflict = new ConflictError('Another conflict');
		tools.updateInVersion.mockRejectedValue(conflict);

		await expect(draft()).rejects.toBe(conflict);
		expect(tools.updateInVersion).toHaveBeenCalledTimes(1);
	});

	it('stops after 10 tries when the name is taken each time', async () => {
		const { draft, tools } = setupDraft();
		tools.updateInVersion.mockRejectedValue(new McpServerToolNameTakenError());

		await expect(draft()).rejects.toBeInstanceOf(McpServerToolNameTakenError);
		expect(tools.updateInVersion).toHaveBeenCalledTimes(10);
	});

	it('gives a 404 when the tool is gone at save time', async () => {
		const { draft, tools } = setupDraft();
		tools.updateInVersion.mockResolvedValue(null);

		await expect(draft()).rejects.toBeInstanceOf(McpServerToolNotFoundError);
		expect(tools.updateInVersion).toHaveBeenCalledTimes(1);
	});

	it('returns a collision-free draft without saving when persist is false', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const tool = mock<McpServerTool>({
			id: TOOL_ID,
			key: TOOL_ID,
			serverId: SERVER_ID,
			kind: 'workflow',
			targetId: 'workflow-1',
			toolName: 'old_name',
			description: 'Old text.',
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		const competing = mock<McpServerTool>({
			id: 'other-tool',
			key: 'other-tool',
			toolName: 'get_campaign',
		});
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(tool);
		tools.listByVersion.mockResolvedValue([tool, competing]);
		textDrafts.isAvailable.mockResolvedValue(true);
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({ toolName: 'get_campaign' }),
		});
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Campaign',
			description: null,
			inputSchema: { type: 'object', additionalProperties: true },
			nodeNames: [],
		});
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const result = await service.draftTool(
			mock<User>(),
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			ACTOR,
			'toolName',
			{ persist: false },
		);

		expect(result).toMatchObject({
			status: 'drafted',
			tool: { toolName: 'get_campaign_2', description: 'Old text.' },
		});
		expect(tools.updateInVersion).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService.getToolDetail', () => {
	const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a05';

	it('returns source name, inputs, outputs, and broken reason for a workflow tool', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const user = mock<User>();
		const now = new Date();
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(
			mock<McpServerTool>({
				id: TOOL_ID,
				key: TOOL_ID,
				serverId: SERVER_ID,
				kind: 'workflow',
				targetId: 'workflow-1',
				toolName: 'get_campaign_numbers',
				description: 'Campaign numbers.',
				draftSource: 'edited',
				toolData: {
					inputs: {
						campaign_id: { description: 'The ID of the campaign.', required: true },
						removed_input: { description: 'Gone.', required: true },
					},
				},
				position: 0,
				createdAt: now,
				updatedAt: now,
			}),
		);
		workflows.check.mockResolvedValue({ callable: true });
		workflows.inspect.mockResolvedValue({
			sourceName: 'Get campaign numbers',
			inputs: [{ name: 'campaign_id', type: 'string' }],
			outputs: [
				{ name: 'clicks', type: 'number' },
				{ name: 'active', type: 'boolean' },
			],
		});
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const detail = await service.getToolDetail(user, PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(workflows.inspect).toHaveBeenCalledWith(PROJECT_ID, 'workflow-1', user);
		expect(detail).toMatchObject({
			id: TOOL_ID,
			toolName: 'get_campaign_numbers',
			brokenReason: null,
			sourceName: 'Get campaign numbers',
			outputs: [
				{ name: 'clicks', type: 'number' },
				{ name: 'active', type: 'boolean' },
			],
		});
		// The settings of an input that the trigger lost are not in the answer.
		expect(detail.inputs).toEqual([
			{
				name: 'campaign_id',
				type: 'string',
				mode: 'ai',
				description: 'The ID of the campaign.',
				required: true,
			},
		]);
	});

	it('returns fixed input settings in tool detail', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const now = new Date();
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(
			mock<McpServerTool>({
				id: TOOL_ID,
				key: TOOL_ID,
				serverId: SERVER_ID,
				kind: 'workflow',
				targetId: 'workflow-1',
				toolName: 'get_campaign_numbers',
				description: 'Campaign numbers.',
				draftSource: 'edited',
				toolData: {
					inputs: {
						days: { mode: 'fixed', value: 14 },
					},
				},
				position: 0,
				createdAt: now,
				updatedAt: now,
			}),
		);
		workflows.check.mockResolvedValue({ callable: true });
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Get campaign numbers',
			description: null,
			inputSchema: {
				type: 'object',
				properties: {
					campaign_id: { type: ['string', 'null'] },
					days: { type: ['number', 'null'] },
				},
				additionalProperties: false,
			},
			nodeNames: [],
		});
		workflows.inspect.mockResolvedValue({
			sourceName: 'Get campaign numbers',
			inputs: [
				{ name: 'campaign_id', type: 'string' },
				{ name: 'days', type: 'number' },
			],
			outputs: null,
		});
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const detail = await service.getToolDetail(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(detail.inputs).toEqual([
			{ name: 'campaign_id', type: 'string', mode: 'ai', description: '', required: false },
			{ name: 'days', type: 'number', mode: 'fixed', value: 14 },
		]);
	});

	it('returns empty inputs and null outputs for a non-workflow tool without calling workflows.inspect', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const now = new Date();
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(
			mock<McpServerTool>({
				id: TOOL_ID,
				key: TOOL_ID,
				serverId: SERVER_ID,
				kind: 'node',
				targetId: null,
				toolName: 'slack_send',
				description: 'Send a Slack message.',
				draftSource: 'defaults',
				position: 0,
				createdAt: now,
				updatedAt: now,
			}),
		);
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const detail = await service.getToolDetail(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID);

		expect(workflows.inspect).not.toHaveBeenCalled();
		expect(detail).toMatchObject({
			id: TOOL_ID,
			kind: 'node',
			brokenReason: 'node_unavailable',
			sourceName: null,
			inputs: [],
			outputs: null,
		});
	});
});

describe('McpServerToolsService.addWorkflowTools with unpublished workflows and custom text', () => {
	const ACTOR = { userId: 'user-1', source: 'ui' } as const;

	function setupAdd() {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const now = new Date();
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.listByVersion.mockResolvedValue([]);
		tools.addWorkflowTools.mockImplementation(async ({ serverId }, items) =>
			items.map((item, position) =>
				mock<McpServerTool>({
					id: `7b0c2a52-3c1f-4f53-9a51-0c0d8c3a000${position}`,
					key: `7b0c2a52-3c1f-4f53-9a51-0c0d8c3a000${position}`,
					serverId,
					kind: 'workflow',
					targetId: item.workflowId,
					toolName: item.toolName,
					description: item.description,
					draftSource: item.draftSource ?? 'defaults',
					position,
					createdAt: now,
					updatedAt: now,
				}),
			),
		);
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);
		return { service, tools, workflows };
	}

	it('allows adding an unpublished workflow when allowDraft is set and returns brokenReason not_published', async () => {
		const { service, workflows } = setupAdd();
		workflows.describe.mockResolvedValue({
			callable: true,
			published: false,
			name: 'My workflow 1',
			description: null,
			inputSchema: { type: 'object', additionalProperties: true },
			nodeNames: ['When Executed by Another Workflow'],
		});

		const added = await service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-draft'], ACTOR, {
			allowDraft: true,
			toolName: 'my_custom_tool',
			description: 'Runs my draft.',
			draftSource: 'ai',
		});

		expect(workflows.describe).toHaveBeenCalledWith(PROJECT_ID, 'wf-draft', { allowDraft: true });
		expect(added).toEqual([
			expect.objectContaining({
				targetId: 'wf-draft',
				toolName: 'my_custom_tool',
				description: 'Runs my draft.',
				draftSource: 'ai',
				brokenReason: 'not_published',
			}),
		]);
	});

	it('rejects an unpublished workflow when allowDraft is omitted (Assistant contract)', async () => {
		const { service, workflows } = setupAdd();
		workflows.describe.mockResolvedValue({ callable: false, reason: 'not_published' });

		await expect(
			service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-draft'], {
				userId: 'user-1',
				source: 'assistant',
			}),
		).rejects.toThrow('The workflow "wf-draft" cannot be a tool: not_published.');
		expect(workflows.describe).toHaveBeenCalledWith(PROJECT_ID, 'wf-draft', undefined);
	});

	it('rejects custom fields when adding more than one workflow', async () => {
		const { service } = setupAdd();

		await expect(
			service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-1', 'wf-2'], ACTOR, {
				toolName: 'shared_name',
			}),
		).rejects.toBeInstanceOf(BadRequestError);
	});

	it('rejects a duplicate custom tool name', async () => {
		const { service, tools, workflows } = setupAdd();
		tools.listByVersion.mockResolvedValue([
			mock<McpServerTool>({ targetId: 'wf-other', toolName: 'taken_name' }),
		]);
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Other',
			description: null,
			inputSchema: { type: 'object', additionalProperties: true },
			nodeNames: [],
		});

		await expect(
			service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-1'], ACTOR, {
				toolName: 'taken_name',
			}),
		).rejects.toBeInstanceOf(McpServerToolNameTakenError);
	});

	it('saves the input descriptions of the add step for the declared inputs only', async () => {
		const { service, tools, workflows } = setupAdd();
		workflows.describe.mockResolvedValue({
			callable: true,
			published: false,
			name: 'Campaign',
			description: null,
			inputSchema: {
				type: 'object',
				properties: { campaignId: { type: 'string' }, region: { type: 'string' } },
				additionalProperties: false,
			},
			nodeNames: [],
		});

		await service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-1'], ACTOR, {
			allowDraft: true,
			draftSource: 'ai',
			inputDescriptions: {
				campaignId: ' The ID of the campaign. ',
				region: '',
				unknown: 'Not in the trigger.',
			},
		});

		expect(tools.addWorkflowTools).toHaveBeenCalledWith(
			fakeDraft(SERVER_ID),
			[
				expect.objectContaining({
					workflowId: 'wf-1',
					toolData: {
						inputs: {
							campaignId: { mode: 'ai', description: 'The ID of the campaign.', required: false },
						},
					},
				}),
			],
			{},
		);
	});

	it('rejects input descriptions when adding more than one workflow', async () => {
		const { service } = setupAdd();

		await expect(
			service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-1', 'wf-2'], ACTOR, {
				inputDescriptions: { campaignId: 'The ID of the campaign.' },
			}),
		).rejects.toBeInstanceOf(BadRequestError);
	});
});

describe('McpServerToolsService.draftWorkflowTool', () => {
	const ACTOR = { userId: 'user-1', source: 'ui' } as const;

	it('drafts a unique name and description from an unpublished workflow without saving a tool', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.listByVersion.mockResolvedValue([mock<McpServerTool>({ toolName: 'get_campaign' })]);
		textDrafts.isAvailable.mockResolvedValue(true);
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({ toolName: 'get_campaign', description: 'Returns one campaign.' }),
		});
		workflows.describe.mockResolvedValue({
			callable: true,
			published: false,
			name: 'Campaign',
			description: null,
			inputSchema: { type: 'object', additionalProperties: true },
			nodeNames: [],
		});
		const events = mock<EventService>();
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			events,
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const result = await service.draftWorkflowTool(
			mock<User>(),
			PROJECT_ID,
			SERVER_ID,
			{ workflowId: 'wf-draft' },
			ACTOR,
		);

		expect(workflows.describe).toHaveBeenCalledWith(PROJECT_ID, 'wf-draft', { allowDraft: true });
		expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-drafted', {
			...ACTOR,
			serverId: SERVER_ID,
			field: 'both',
			stage: 'add_step',
			status: 'drafted',
			durationMs: expect.any(Number),
		});
		expect(result).toEqual({
			status: 'drafted',
			toolName: 'get_campaign_2',
			description: 'Returns one campaign.',
		});
		expect(tools.addWorkflowTools).not.toHaveBeenCalled();
	});

	it('drafts the input descriptions in the first draft, and not for one field', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.listByVersion.mockResolvedValue([]);
		textDrafts.isAvailable.mockResolvedValue(true);
		textDrafts.draft.mockResolvedValue({
			status: 'drafted',
			text: JSON.stringify({
				toolName: 'get_campaign',
				description: 'Returns one campaign.',
				inputDescriptions: { campaignId: 'The ID of the campaign.' },
			}),
		});
		workflows.describe.mockResolvedValue({
			callable: true,
			published: false,
			name: 'Campaign',
			description: null,
			inputSchema: {
				type: 'object',
				properties: { campaignId: { type: 'string' } },
				additionalProperties: false,
			},
			nodeNames: [],
		});
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const first = await service.draftWorkflowTool(
			mock<User>(),
			PROJECT_ID,
			SERVER_ID,
			{ workflowId: 'wf-1' },
			ACTOR,
		);
		const nameOnly = await service.draftWorkflowTool(
			mock<User>(),
			PROJECT_ID,
			SERVER_ID,
			{ workflowId: 'wf-1', field: 'toolName' },
			ACTOR,
		);

		expect(first).toEqual({
			status: 'drafted',
			toolName: 'get_campaign',
			description: 'Returns one campaign.',
			inputDescriptions: { campaignId: 'The ID of the campaign.' },
		});
		expect(nameOnly).toEqual({ status: 'drafted', toolName: 'get_campaign' });
	});
});

describe('McpServerToolsService.updateTool fixed inputs', () => {
	const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a05';
	const ACTOR = { userId: 'user-1', source: 'ui' as const };

	function setupUpdate(toolData: Record<string, unknown> | null = null) {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts } = mockMcpServerPorts();
		const now = new Date();
		const tool = mock<McpServerTool>({
			id: TOOL_ID,
			key: TOOL_ID,
			serverId: SERVER_ID,
			kind: 'workflow',
			targetId: 'workflow-1',
			toolName: 'get_campaign_numbers',
			description: 'Campaign numbers.',
			draftSource: 'defaults',
			toolData,
			position: 0,
			createdAt: now,
			updatedAt: now,
		});
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(tool);
		tools.updateInVersion.mockImplementation(async (_serverId, _toolId, changes) => ({
			...tool,
			...changes,
		}));
		workflows.check.mockResolvedValue({ callable: true });
		workflows.describe.mockResolvedValue({
			callable: true,
			name: 'Get campaign numbers',
			description: null,
			inputSchema: {
				type: 'object',
				properties: {
					campaign_id: { type: ['string', 'null'] },
					days: { type: ['number', 'null'] },
					active: { type: ['boolean', 'null'] },
					tags: { anyOf: [{ type: 'array', items: {} }, { type: 'null' }] },
					filters: { anyOf: [{ type: 'object', additionalProperties: {} }, { type: 'null' }] },
					extra: { anyOf: [{ description: 'extra' }, { type: 'null' }] },
				},
				additionalProperties: false,
			},
			nodeNames: [],
		});
		workflows.listInputs.mockResolvedValue([
			{ name: 'campaign_id', type: 'string' },
			{ name: 'days', type: 'number' },
			{ name: 'active', type: 'boolean' },
			{ name: 'tags', type: 'array' },
			{ name: 'filters', type: 'object' },
			{ name: 'extra', type: 'any' },
		]);
		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			mock<SkillPort>(),
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);
		return { service, tools };
	}

	it('saves valid fixed values alongside AI settings without changing draftSource', async () => {
		const { service, tools } = setupUpdate();

		await service.updateTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{
				inputs: {
					campaign_id: { mode: 'ai', description: 'The ID.', required: true },
					days: { mode: 'fixed', value: 30 },
					active: { mode: 'fixed', value: false },
					tags: { mode: 'fixed', value: ['q4'] },
					filters: { mode: 'fixed', value: { tier: 1 } },
					extra: { mode: 'fixed', value: 'anything' },
				},
			},
			ACTOR,
		);

		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{
				toolData: {
					inputs: {
						campaign_id: { mode: 'ai', description: 'The ID.', required: true },
						days: { mode: 'fixed', value: 30 },
						active: { mode: 'fixed', value: false },
						tags: { mode: 'fixed', value: ['q4'] },
						filters: { mode: 'fixed', value: { tier: 1 } },
						extra: { mode: 'fixed', value: 'anything' },
					},
				},
			},
			{},
		);
	});

	it.each([
		['campaign_id', 123],
		['days', 'thirty'],
		['active', 'true'],
		['tags', { not: 'array' }],
		['filters', ['not', 'object']],
	])('rejects a fixed value for %s that does not match its declared type', async (name, value) => {
		const { service, tools } = setupUpdate();

		await expect(
			service.updateTool(
				USER,
				PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				{
					inputs: { [name]: { mode: 'fixed', value } },
				},
				ACTOR,
			),
		).rejects.toBeInstanceOf(BadRequestError);
		expect(tools.updateInVersion).not.toHaveBeenCalled();
	});
});

describe('McpServerToolsService.removeTool', () => {
	const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';
	const ACTOR = { userId: 'user-1', source: 'ui' as const };
	it('deletes the tool and emits mcp-server-tool-removed with tool age in seconds', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-04T12:00:00.000Z') });
		try {
			const servers = mock<McpServerRepository>();
			const tools = mock<McpServerToolRepository>();
			const events = mock<EventService>();
			const { workflows, textDrafts } = mockMcpServerPorts();
			servers.findInProject.mockResolvedValue(serverRecord());
			tools.findInVersion.mockResolvedValue(
				mock<McpServerTool>({
					id: TOOL_ID,
					key: TOOL_ID,
					serverId: SERVER_ID,
					kind: 'workflow',
					createdAt: new Date('2026-12-04T11:50:00.000Z'),
				}),
			);
			tools.deleteInVersion.mockResolvedValue(true);
			const service = new McpServerToolsService(
				servers,
				tools,
				workflows,
				textDrafts,
				events,
				mock<Logger>(),
				mock<AgentToolPort>(),
				mock<NodeToolPort>(),
				mock<SkillPort>(),
				fakeMcpServerDrafts(),
				mock<McpObservability>(),
			);

			await service.removeTool(PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR);

			expect(tools.deleteInVersion).toHaveBeenCalledWith(FAKE_DRAFT_VERSION_ID, TOOL_ID, {});
			expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-removed', {
				...ACTOR,
				serverId: SERVER_ID,
				toolId: TOOL_ID,
				toolKind: 'workflow',
				toolAgeSeconds: 600,
			});
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('McpServerToolsService builder action failure events', () => {
	const TOOL_ID = '8a4e32f0-2f89-4c8d-90a2-000000000001';
	const UI_ACTOR = { userId: 'user-1', source: 'ui' as const };
	const ASSISTANT_ACTOR = { userId: 'user-1', source: 'assistant' as const, threadId: 'thread-1' };
	const MCP_ACTOR = { userId: 'user-1', source: 'mcp' as const };

	function setupFailureTest() {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const { workflows, textDrafts, agents, nodes, skills } = mockMcpServerPorts();
		const events = mock<EventService>();

		servers.findInProject.mockResolvedValue(serverRecord());
		tools.listByVersion.mockResolvedValue([]);
		tools.listByVersionAndKind.mockResolvedValue([]);
		agents.canAddAgents.mockResolvedValue(true);

		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			events,
			mock<Logger>(),
			agents,
			nodes,
			skills,
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);
		return { service, servers, tools, workflows, agents, nodes, skills, events };
	}

	it('emits add_tool failure with toolKind "workflow" and rethrows exact error', async () => {
		const { service, tools, events } = setupFailureTest();
		tools.listByVersion.mockResolvedValue([
			mock<McpServerTool>({ kind: 'workflow', targetId: 'wf-1', toolName: 'my_tool' }),
		]);

		await expect(
			service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-1'], UI_ACTOR),
		).rejects.toBeInstanceOf(McpServerWorkflowToolTakenError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...UI_ACTOR,
			action: 'add_tool',
			errorReason: 'conflict',
			errorName: 'McpServerWorkflowToolTakenError',
			serverId: SERVER_ID,
			toolKind: 'workflow',
		});
	});

	it('emits add_tool permission failure with toolKind "agent" when user lacks agent permission', async () => {
		const { service, agents, events } = setupFailureTest();
		agents.canAddAgents.mockResolvedValue(false);

		await expect(
			service.addAgentTool(mock<User>(), PROJECT_ID, SERVER_ID, 'agent-1', ASSISTANT_ACTOR),
		).rejects.toBeInstanceOf(ForbiddenError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...ASSISTANT_ACTOR,
			action: 'add_tool',
			errorReason: 'permission',
			errorName: 'ForbiddenError',
			serverId: SERVER_ID,
			toolKind: 'agent',
		});
	});

	it('emits add_tool validation failure with toolKind "node" when node check fails', async () => {
		const { service, nodes, events } = setupFailureTest();
		nodes.check.mockResolvedValue({ ok: false, message: 'Bad node configuration' });
		const node = {
			name: 'Slack',
			nodeType: 'n8n-nodes-base.slack',
			nodeTypeVersion: 1,
			nodeParameters: {},
			credentials: {},
		};

		await expect(
			service.addNodeTool(mock<User>(), PROJECT_ID, SERVER_ID, node, MCP_ACTOR),
		).rejects.toBeInstanceOf(BadRequestError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...MCP_ACTOR,
			action: 'add_tool',
			errorReason: 'validation',
			errorName: 'BadRequestError',
			serverId: SERVER_ID,
			toolKind: 'node',
		});
	});

	it('emits add_tool conflict failure with toolKind "skill" when skill is already added', async () => {
		const { service, tools, events } = setupFailureTest();
		tools.listByVersionAndKind.mockResolvedValue([
			mock<McpServerTool>({ kind: 'skill', targetId: 'skill-1' }),
		]);

		await expect(
			service.addSkills(mock<User>(), PROJECT_ID, SERVER_ID, ['skill-1'], UI_ACTOR),
		).rejects.toBeInstanceOf(McpServerSkillTakenError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...UI_ACTOR,
			action: 'add_tool',
			errorReason: 'conflict',
			errorName: 'McpServerSkillTakenError',
			serverId: SERVER_ID,
			toolKind: 'skill',
		});
	});

	it('emits update_tool failure without toolKind on updateNodeTool when tool cannot be found', async () => {
		const { service, tools, events } = setupFailureTest();
		tools.findInVersion.mockResolvedValue(null);
		const node = {
			name: 'Slack',
			nodeType: 'n8n-nodes-base.slack',
			nodeTypeVersion: 1,
			nodeParameters: {},
			credentials: {},
		};

		await expect(
			service.updateNodeTool(mock<User>(), PROJECT_ID, SERVER_ID, TOOL_ID, node, UI_ACTOR),
		).rejects.toBeInstanceOf(McpServerToolNotFoundError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...UI_ACTOR,
			action: 'update_tool',
			errorReason: 'not_found',
			errorName: 'McpServerToolNotFoundError',
			serverId: SERVER_ID,
		});
	});

	it('sends no failure event when updateTool saved the change and the response read throws', async () => {
		const { service, tools, agents, events } = setupFailureTest();
		const tool = mock<McpServerTool>({
			id: TOOL_ID,
			key: TOOL_ID,
			serverId: SERVER_ID,
			kind: 'agent',
			targetId: 'agent-1',
			toolName: 'old_name',
		});
		tools.findInVersion.mockResolvedValue(tool);
		tools.updateInVersion.mockResolvedValue(tool);
		const readError = new Error('read failed');
		agents.describe.mockRejectedValue(readError);

		await expect(
			service.updateTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, { toolName: 'renamed' }, UI_ACTOR),
		).rejects.toBe(readError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith(
			'mcp-server-tool-updated',
			expect.objectContaining({ serverId: SERVER_ID, toolId: TOOL_ID }),
		);
	});

	it('emits remove_tool failure without serverId when the id is not a valid id', async () => {
		const { service, events } = setupFailureTest();

		await expect(
			service.removeTool(PROJECT_ID, 'not a valid id', TOOL_ID, UI_ACTOR),
		).rejects.toBeInstanceOf(McpServerNotFoundError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...UI_ACTOR,
			action: 'remove_tool',
			errorReason: 'not_found',
			errorName: 'McpServerNotFoundError',
		});
	});

	it('emits update_tool failure without toolKind when tool cannot be found', async () => {
		const { service, tools, events } = setupFailureTest();
		tools.findInVersion.mockResolvedValue(null);

		await expect(
			service.updateTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, { toolName: 'renamed' }, UI_ACTOR),
		).rejects.toBeInstanceOf(McpServerToolNotFoundError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...UI_ACTOR,
			action: 'update_tool',
			errorReason: 'not_found',
			errorName: 'McpServerToolNotFoundError',
			serverId: SERVER_ID,
		});
	});

	it('emits update_tool failure with toolKind once the tool is loaded', async () => {
		const { service, tools, events } = setupFailureTest();
		tools.findInVersion.mockResolvedValue(
			mock<McpServerTool>({ id: TOOL_ID, serverId: SERVER_ID, kind: 'node' }),
		);

		await expect(
			service.updateTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, { toolName: 'renamed' }, UI_ACTOR),
		).rejects.toBeInstanceOf(McpServerNodeToolTextFixedError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...UI_ACTOR,
			action: 'update_tool',
			errorReason: 'validation',
			errorName: 'McpServerNodeToolTextFixedError',
			serverId: SERVER_ID,
			toolKind: 'node',
		});
	});

	it('emits update_tool conflict failure with toolKind and rethrows the exact error', async () => {
		const { service, tools, events } = setupFailureTest();
		const nameTaken = new McpServerToolNameTakenError();
		tools.findInVersion.mockResolvedValue(
			mock<McpServerTool>({ id: TOOL_ID, serverId: SERVER_ID, kind: 'workflow' }),
		);
		tools.updateInVersion.mockRejectedValue(nameTaken);

		await expect(
			service.updateTool(
				USER,
				PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				{ toolName: 'taken_name' },
				MCP_ACTOR,
			),
		).rejects.toBe(nameTaken);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...MCP_ACTOR,
			action: 'update_tool',
			errorReason: 'conflict',
			errorName: 'McpServerToolNameTakenError',
			serverId: SERVER_ID,
			toolKind: 'workflow',
		});
	});

	it('emits remove_tool failure without toolKind when tool is missing, and with toolKind on later failure', async () => {
		const { service, tools, events } = setupFailureTest();
		tools.findInVersion.mockResolvedValue(null);

		await expect(
			service.removeTool(PROJECT_ID, SERVER_ID, TOOL_ID, UI_ACTOR),
		).rejects.toBeInstanceOf(McpServerToolNotFoundError);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...UI_ACTOR,
			action: 'remove_tool',
			errorReason: 'not_found',
			errorName: 'McpServerToolNotFoundError',
			serverId: SERVER_ID,
		});

		events.emit.mockClear();
		const unexpected = new Error('db timeout');
		tools.findInVersion.mockResolvedValue(
			mock<McpServerTool>({ id: TOOL_ID, serverId: SERVER_ID, kind: 'skill' }),
		);
		tools.deleteInVersion.mockRejectedValue(unexpected);

		await expect(service.removeTool(PROJECT_ID, SERVER_ID, TOOL_ID, ASSISTANT_ACTOR)).rejects.toBe(
			unexpected,
		);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...ASSISTANT_ACTOR,
			action: 'remove_tool',
			errorReason: 'unexpected',
			errorName: 'Error',
			serverId: SERVER_ID,
			toolKind: 'skill',
		});
	});
});

describe('McpServerToolsService workflow tool permissions', () => {
	const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';
	const ACTOR = { userId: 'user-1', source: 'ui' as const };

	function setupForbidden() {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const events = mock<EventService>();
		const { workflows, textDrafts, agents, nodes, skills } = mockMcpServerPorts();
		const tool = mock<McpServerTool>({
			id: TOOL_ID,
			key: TOOL_ID,
			serverId: SERVER_ID,
			kind: 'workflow',
			targetId: 'wf-1',
			toolName: 'my_tool',
			description: 'Old',
			draftSource: 'edited',
			toolData: null,
			position: 0,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		servers.findInProject.mockResolvedValue(serverRecord());
		tools.findInVersion.mockResolvedValue(tool);
		tools.updateInVersion.mockResolvedValue(tool);
		workflows.canAddWorkflows.mockResolvedValue(false);
		workflows.check.mockResolvedValue({ callable: true });
		textDrafts.isAvailable.mockResolvedValue(true);

		const service = new McpServerToolsService(
			servers,
			tools,
			workflows,
			textDrafts,
			events,
			mock<Logger>(),
			agents,
			nodes,
			skills,
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);
		return { service, tools, tool, workflows, textDrafts, events };
	}

	it('rejects listCandidates and findCandidates without workflow permissions', async () => {
		const { service, workflows } = setupForbidden();

		await expect(service.listCandidates(USER, PROJECT_ID, SERVER_ID)).rejects.toBeInstanceOf(
			ForbiddenError,
		);
		await expect(
			service.findCandidates(USER, PROJECT_ID, SERVER_ID, { limit: 10 }),
		).rejects.toBeInstanceOf(ForbiddenError);
		expect(workflows.list).not.toHaveBeenCalled();
	});

	it('rejects workflowNames without workflow permissions', async () => {
		const { service, workflows } = setupForbidden();

		await expect(service.workflowNames(USER, PROJECT_ID, ['wf-1'])).rejects.toBeInstanceOf(
			ForbiddenError,
		);
		expect(workflows.list).not.toHaveBeenCalled();
	});

	it('rejects addWorkflowTools without workflow permissions and emits a failure event', async () => {
		const { service, tools, workflows, events } = setupForbidden();

		await expect(
			service.addWorkflowTools(USER, PROJECT_ID, SERVER_ID, ['wf-1'], ACTOR),
		).rejects.toBeInstanceOf(ForbiddenError);

		expect(workflows.describe).not.toHaveBeenCalled();
		expect(tools.addWorkflowTools).not.toHaveBeenCalled();
		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
			...ACTOR,
			action: 'add_tool',
			errorReason: 'permission',
			errorName: 'ForbiddenError',
			serverId: SERVER_ID,
			toolKind: 'workflow',
		});
	});

	it('rejects draftWorkflowTool and workflow draftTool without workflow permissions', async () => {
		const { service, workflows, textDrafts } = setupForbidden();

		await expect(
			service.draftWorkflowTool(USER, PROJECT_ID, SERVER_ID, { workflowId: 'wf-1' }, ACTOR),
		).rejects.toBeInstanceOf(ForbiddenError);
		await expect(
			service.draftTool(USER, PROJECT_ID, SERVER_ID, TOOL_ID, ACTOR),
		).rejects.toBeInstanceOf(ForbiddenError);

		expect(workflows.describe).not.toHaveBeenCalled();
		expect(textDrafts.draft).not.toHaveBeenCalled();
	});

	it('rejects input changes on updateTool without workflow permissions while keeping text edits', async () => {
		const { service, tools, workflows } = setupForbidden();

		await expect(
			service.updateTool(
				USER,
				PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				{ inputs: { days: { mode: 'fixed', value: 7 } } },
				ACTOR,
			),
		).rejects.toBeInstanceOf(ForbiddenError);
		expect(workflows.listInputs).not.toHaveBeenCalled();
		expect(tools.updateInVersion).not.toHaveBeenCalled();

		await service.updateTool(
			USER,
			PROJECT_ID,
			SERVER_ID,
			TOOL_ID,
			{ description: 'Updated' },
			ACTOR,
		);
		expect(tools.updateInVersion).toHaveBeenCalledWith(
			FAKE_DRAFT_VERSION_ID,
			TOOL_ID,
			{ description: 'Updated', draftSource: 'edited' },
			{},
		);
	});

	it.each([
		['add', false],
		['inputs', false],
		['text', true],
		['remove', true],
	] as const)('checks a restore with a workflow %s change', async (change, allowed) => {
		const { service, tools, tool } = setupForbidden();
		const restored = mock<McpServerTool>({
			...tool,
			id: 'earlier-row',
			description: 'Earlier description',
			toolData: change === 'inputs' ? { inputs: { days: { mode: 'fixed', value: 7 } } } : null,
		});
		tools.listByVersion.mockImplementation(async (versionId) => {
			if (versionId === SERVER_VERSION_ID) return change === 'add' ? [] : [tool];
			return change === 'remove' ? [] : [restored];
		});

		const result = service.assertCanRestoreAgents(USER, {
			projectId: PROJECT_ID,
			serverId: SERVER_ID,
			versionId: 'earlier-version',
			draftVersionId: SERVER_VERSION_ID,
		});
		if (allowed) await expect(result).resolves.toBeUndefined();
		else await expect(result).rejects.toBeInstanceOf(ForbiddenError);
	});
});

describe('McpServerToolsService.liveDependencies', () => {
	it('records the latest version of each skill, and null for a deleted skill', async () => {
		const tools = mock<McpServerToolRepository>();
		const skills = mock<SkillPort>();
		const { workflows: ports, textDrafts } = mockMcpServerPorts();
		tools.listByVersion.mockResolvedValue([
			mock<McpServerTool>({ kind: 'skill', targetId: 'skill-1' }),
			mock<McpServerTool>({ kind: 'skill', targetId: 'skill-gone' }),
		]);
		skills.liveVersionIds.mockResolvedValue(new Map([['skill-1', 'skill-version-3']]));
		const service = new McpServerToolsService(
			mock<McpServerRepository>(),
			tools,
			ports,
			textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			mock<AgentToolPort>(),
			mock<NodeToolPort>(),
			skills,
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		const ctx = { trx: mock<Transaction>() };
		await expect(service.liveDependencies(PROJECT_ID, 'version-1', ctx)).resolves.toEqual([
			{ kind: 'skill', id: 'skill-1', versionId: 'skill-version-3' },
			{ kind: 'skill', id: 'skill-gone', versionId: null },
		]);
		expect(skills.liveVersionIds).toHaveBeenCalledWith(['skill-1', 'skill-gone'], ctx);
	});
});

describe('McpServerToolsService.canDeleteTarget', () => {
	it.each([
		['workflow', 'workflows'],
		['agent', 'agents'],
		['skill', 'skills'],
	] as const)('asks the port of a %s', async (kind, portName) => {
		const ports = mockMcpServerPorts();
		const user = mock<User>();
		ports[portName].canDelete.mockResolvedValue(true);
		const service = new McpServerToolsService(
			mock<McpServerRepository>(),
			mock<McpServerToolRepository>(),
			ports.workflows,
			ports.textDrafts,
			mock<EventService>(),
			mock<Logger>(),
			ports.agents,
			ports.nodes,
			ports.skills,
			fakeMcpServerDrafts(),
			mock<McpObservability>(),
		);

		await expect(service.canDeleteTarget(user, kind, 'target-1')).resolves.toBe(true);
		expect(ports[portName].canDelete).toHaveBeenCalledWith(user, 'target-1');
	});
});
