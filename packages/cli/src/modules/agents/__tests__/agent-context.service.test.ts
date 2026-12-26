import type { User, WorkflowEntity, WorkflowRepository } from '@n8n/db';
import { SKILL_READ_MAX_BYTES, type AgentTaskDto } from '@n8n/api-types';
import { estimateObservationTokens } from '@n8n/agents';
import { beforeEach, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { GatewayActionsFlagGate } from '@/services/gateway-actions-flag-gate';
import type { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { ForbiddenError, NotFoundError, UserError } from '@n8n/errors';

import type { AgentConfigService } from '../agent-config.service';
import type {
	AgentExecutionService,
	ThreadDetail,
	ThreadListItem,
} from '../agent-execution.service';
import type { AgentIntegrationPersistenceService } from '../agent-integration-persistence.service';
import type { AgentSkillsService } from '../agent-skills.service';
import type { AgentTaskService } from '../agent-task.service';
import type { AgentsSettingsService } from '../agents-settings.service';
import type { AgentsToolsService } from '../agents-tools.service';
import type { AgentsService } from '../agents.service';
import type { AttachableWorkflowsService } from '../attachable-workflows.service';
import type { ProjectAgent } from '../entities/agent.entity';
import { AgentContextService } from '../agent-context.service';
import { createAgentSkillRefsService, storedAgentConfig } from './test-utils/stored-agent-config';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

function makeService() {
	const agentsService = mock<AgentsService>();
	const agentSkillsService = mock<AgentSkillsService>();
	const agentTaskService = mock<AgentTaskService>();
	const agentExecutionService = mock<AgentExecutionService>();
	const agentIntegrationService = mock<AgentIntegrationPersistenceService>();
	const attachableWorkflowsService = mock<AttachableWorkflowsService>();
	const mcpRegistryService = mock<McpRegistryService>();
	const agentsToolsService = mock<AgentsToolsService>();
	const agentSkillRefs = createAgentSkillRefsService();
	const agentsSettingsService = mock<AgentsSettingsService>();
	const agentConfigService = mock<AgentConfigService>();
	const workflowRepository = mock<WorkflowRepository>();
	const workflowFinderService = mock<WorkflowFinderService>();
	const gatewayActionsFlagGate = mock<GatewayActionsFlagGate>();
	gatewayActionsFlagGate.isEnabled.mockResolvedValue(false);
	agentsSettingsService.assertEnabled.mockResolvedValue(undefined);
	workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
	workflowRepository.findIdsWithAnyCallerPolicy.mockResolvedValue([]);
	workflowRepository.findByIds.mockResolvedValue([]);
	workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
	const service = new AgentContextService(
		agentsService,
		agentSkillsService,
		agentTaskService,
		agentExecutionService,
		agentIntegrationService,
		attachableWorkflowsService,
		mcpRegistryService,
		agentsToolsService,
		agentSkillRefs,
		agentsSettingsService,
		agentConfigService,
		workflowRepository,
		workflowFinderService,
		gatewayActionsFlagGate,
	);
	return {
		service,
		agentsService,
		agentSkillsService,
		agentTaskService,
		agentExecutionService,
		agentIntegrationService,
		attachableWorkflowsService,
		mcpRegistryService,
		agentsToolsService,
		agentSkillRefs,
		agentsSettingsService,
		agentConfigService,
		workflowRepository,
		workflowFinderService,
		gatewayActionsFlagGate,
	};
}

const user = mock<User>({ id: 'user-1' });
const agent = {
	id: 'agent-1',
	projectId: 'project-1',
	name: 'Support Agent',
	schema: { name: 'Support Agent', model: '', instructions: 'Help users.' },
	integrations: [],
	tools: {},
	skills: {},
	versionId: 'draft-1',
	activeVersionId: 'published-1',
	updatedAt: new Date('2026-09-17T10:00:00.000Z'),
} as unknown as ProjectAgent;

describe('AgentContextService', () => {
	beforeEach(() => {
		vi.mocked(userHasScopes).mockReset();
		vi.mocked(userHasScopes).mockResolvedValue(true);
	});

	it('rejects lookups when Agents are turned off', async () => {
		const { service, agentsService, agentsSettingsService } = makeService();
		agentsSettingsService.assertEnabled.mockRejectedValue(
			new ForbiddenError(
				'Agents are disabled. Ask an instance admin to enable them in Settings > Agents.',
			),
		);

		await expect(
			service.createReader(user, 'project-1').lookup({ type: 'config', agentId: 'agent-1' }),
		).rejects.toThrow(UserError);
		expect(agentsService.findById).not.toHaveBeenCalled();
	});

	it('labels config as the current draft and includes publication state', async () => {
		const { service, agentsService, agentSkillRefs } = makeService();
		agentsService.findById.mockResolvedValue(agent);

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'config',
			agentId: 'agent-1',
		});

		expect(agentsService.findById).toHaveBeenCalledWith('agent-1', 'project-1');
		// The config needs the skill refs, not the skill bodies.
		expect(agentSkillRefs.skillsForRefs).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			configState: 'current-draft',
			config: { name: 'Support Agent', model: '', instructions: 'Help users.' },
			configHash: expect.stringMatching(/^[a-f0-9]{64}$/),
			agent: {
				id: 'agent-1',
				published: true,
				draftVersionId: 'draft-1',
				activeVersionId: 'published-1',
				hasUnpublishedChanges: true,
			},
		});
	});

	it('includes live publish state for attached workflow tools and skill-version drift in config lookup', async () => {
		const { service, agentsService, agentSkillRefs, workflowRepository, workflowFinderService } =
			makeService();
		agentsService.findById.mockResolvedValue({
			...agent,
			versionId: 'v-1',
			activeVersionId: 'v-1',
			schema: storedAgentConfig({
				name: 'Support Agent',
				model: '',
				instructions: 'Help users.',
				tools: [
					{ type: 'workflow', workflowId: 'wf-pub', workflow: 'Published helper' },
					{ type: 'workflow', workflowId: 'wf-draft', workflow: 'Draft helper' },
					{ type: 'workflow', workflowId: 'wf-hidden', workflow: 'Unreadable helper' },
				],
				skills: [{ type: 'skill', id: 'skill-1' }],
			}),
		} as ProjectAgent);
		agentSkillRefs.findSkillVersions.mockResolvedValue({
			'skill-1': { draft: 2, published: 1, latest: 2, pinned: false },
		});
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([
			mock<WorkflowEntity>({ id: 'wf-pub', name: 'Published helper', activeVersionId: 'wf-v2' }),
			mock<WorkflowEntity>({ id: 'wf-draft', name: 'Draft helper', activeVersionId: null }),
			mock<WorkflowEntity>({
				id: 'wf-hidden',
				name: 'Unreadable helper',
				activeVersionId: 'wf-v9',
			}),
		]);
		workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
			new Set(['wf-pub', 'wf-draft']),
		);
		workflowRepository.findByIds.mockResolvedValue([
			mock<WorkflowEntity>({
				id: 'wf-pub',
				name: 'Published helper',
				activeVersionId: 'wf-v2',
				versionId: 'wf-v2',
				isArchived: false,
			}),
			mock<WorkflowEntity>({
				id: 'wf-draft',
				name: 'Draft helper',
				activeVersionId: null,
				versionId: 'wf-v1',
				isArchived: false,
			}),
		]);

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'config',
			agentId: 'agent-1',
		});

		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(
			['wf-pub', 'wf-draft', 'wf-hidden'],
			user,
			['workflow:read'],
		);
		expect(result).toMatchObject({
			agent: {
				id: 'agent-1',
				published: true,
				draftVersionId: 'v-1',
				activeVersionId: 'v-1',
				hasUnpublishedChanges: true,
			},
			workflowTools: [
				{
					workflowId: 'wf-pub',
					name: 'Published helper',
					published: true,
					activeVersionId: 'wf-v2',
					draftVersionId: 'wf-v2',
					archived: false,
				},
				{
					workflowId: 'wf-draft',
					name: 'Draft helper',
					published: false,
					activeVersionId: null,
					draftVersionId: 'wf-v1',
					archived: false,
				},
			],
		});
	});

	it('lists agents in the bound project', async () => {
		const { service, agentsService } = makeService();
		agentsService.findByProjectId.mockResolvedValue([
			agent,
			{ ...agent, id: 'agent-2', name: 'Research Agent', activeVersionId: null },
			{ ...agent, id: 'agent-3', name: 'Archived Agent', isArchived: true },
		]);

		const result = await service.createReader(user, 'project-1').lookup({ type: 'agents' });

		expect(agentsService.findByProjectId).toHaveBeenCalledWith('project-1');
		expect(result).toEqual({
			agents: [
				{
					agentId: 'agent-1',
					name: 'Support Agent',
					published: true,
					updatedAt: '2026-09-17T10:00:00.000Z',
				},
				{
					agentId: 'agent-2',
					name: 'Research Agent',
					published: false,
					updatedAt: '2026-09-17T10:00:00.000Z',
				},
			],
		});
	});

	it('lists chat channels and searches callable integrations', async () => {
		const { service, agentIntegrationService, mcpRegistryService, agentsToolsService } =
			makeService();
		const channels = [
			{
				type: 'linear',
				label: 'Linear',
				icon: 'linear',
				credentialTypes: ['linearOAuth2Api'],
				capabilities: ['Receive Linear issue/comment events'],
				useIntegrationWhen: ['The agent receives Linear issue comments'],
				useNodeToolWhen: ['The agent creates Linear tickets'],
			},
		];
		agentIntegrationService.listBuilderChatIntegrations.mockResolvedValue(channels);
		mcpRegistryService.search.mockResolvedValue([]);
		agentsToolsService.searchAgentToolNodes.mockResolvedValue({
			results: '',
			queriesWithNoResults: ['linear'],
		});
		const reader = service.createReader(user, 'project-1');

		expect(await reader.lookup({ type: 'integrations' })).toEqual({ channels });
		expect(agentIntegrationService.listBuilderChatIntegrations).toHaveBeenCalledWith(user);
		expect(await reader.lookup({ type: 'integrations', queries: ['linear'] })).toEqual({
			kind: 'node',
			results: '',
			queriesWithNoResults: ['linear'],
		});
		expect(mcpRegistryService.search).toHaveBeenCalledWith(['linear'], {
			includeGatewayActions: false,
		});
	});

	// Gateway credits actions are part of an experiment, so only its variant group finds them.
	it('searches Gateway credits actions only for the experiment variant', async () => {
		const { service, mcpRegistryService, agentsToolsService, gatewayActionsFlagGate } =
			makeService();
		gatewayActionsFlagGate.isEnabled.mockResolvedValue(true);
		mcpRegistryService.search.mockResolvedValue([]);
		agentsToolsService.searchAgentToolNodes.mockResolvedValue({
			results: '',
			queriesWithNoResults: [],
		});

		await service.createReader(user, 'project-1').lookup({
			type: 'integrations',
			queries: ['read web page'],
		});

		expect(gatewayActionsFlagGate.isEnabled).toHaveBeenCalledWith(user);
		expect(mcpRegistryService.search).toHaveBeenCalledWith(['read web page'], {
			includeGatewayActions: true,
		});
	});

	it('lists attachable workflows using the search term', async () => {
		const { service, attachableWorkflowsService } = makeService();
		const workflows = [
			{ id: 'wf-1', name: 'Billing follow-up', published: true, triggerType: 'executeWorkflow' },
		];
		attachableWorkflowsService.list.mockResolvedValue(workflows);

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'attachable-workflows',
			searchTerm: 'billing',
		});

		expect(attachableWorkflowsService.list).toHaveBeenCalledWith(user, 'project-1', 'billing');
		expect(result).toEqual({ workflows });
	});

	it('lists configurable fields without an Agent id', async () => {
		const { service, agentsService } = makeService();

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'config-schema',
		});

		expect(result.configurableProperties).toContain('maxIterations?: integer [1..200]');
		expect(result.configurableProperties).toContain('skills?:');
		expect(result.configurableProperties).toContain('tools?:');
		expect(agentsService.findById).not.toHaveBeenCalled();
	});

	it('reads skill references through the shared projection', async () => {
		const { service, agentsService, agentSkillsService } = makeService();
		agentsService.findById.mockResolvedValue(agent);
		agentSkillsService.getSkill.mockResolvedValue({
			name: 'Support',
			description: 'Handle support requests',
			instructions: 'Read the support guide.',
			references: [
				{ path: 'guide.md', content: 'Guide' },
				{ path: 'notes.md', content: 'Notes' },
			],
		});

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'skill',
			agentId: 'agent-1',
			skillId: 'support',
			referencePaths: ['guide.md'],
		});

		expect(result).toMatchObject({
			id: 'support',
			skill: {
				references: [
					{ path: 'guide.md', characterCount: 5, content: 'Guide' },
					{ path: 'notes.md', characterCount: 5 },
				],
			},
		});
	});

	it('lists a binary reference without its content', async () => {
		const { service, agentsService, agentSkillsService } = makeService();
		agentsService.findById.mockResolvedValue(agent);
		agentSkillsService.getSkill.mockResolvedValue({
			name: 'Support',
			description: 'Handle support requests',
			instructions: 'Read the support guide.',
			references: [{ path: 'assets/logo.png', content: 'AP8=', isBinary: true }],
		});

		const result = (await service.createReader(user, 'project-1').lookup({
			type: 'skill',
			agentId: 'agent-1',
			skillId: 'support',
			referencePaths: ['assets/logo.png'],
		})) as { skill: { references: unknown[] } };

		expect(result.skill.references).toEqual([
			{ path: 'assets/logo.png', characterCount: 4, isBinary: true },
		]);
	});

	it('keeps one skill read within the content budget and names the omitted paths', async () => {
		const { service, agentsService, agentSkillsService } = makeService();
		agentsService.findById.mockResolvedValue(agent);
		const large = 'x'.repeat(SKILL_READ_MAX_BYTES - 1024);
		agentSkillsService.getSkill.mockResolvedValue({
			name: 'Support',
			description: 'Handle support requests',
			instructions: 'Read the support guide.',
			references: [
				{ path: 'a.md', content: large },
				{ path: 'b.md', content: 'y'.repeat(2048) },
				{ path: 'c.md', content: 'Fits!' },
			],
		});
		const reader = service.createReader(user, 'project-1');
		const read = async (referencePaths: string[]) =>
			await reader.lookup({
				type: 'skill',
				agentId: 'agent-1',
				skillId: 'support',
				referencePaths,
			});

		expect(await read(['a.md', 'b.md', 'c.md'])).toMatchObject({
			truncated: true,
			omittedReferencePaths: ['b.md'],
			skill: {
				references: [
					{ path: 'a.md', content: large },
					{ path: 'b.md', characterCount: 2048 },
					{ path: 'c.md', content: 'Fits!' },
				],
			},
		});
		const second = await read(['b.md']);
		expect(second).toMatchObject({
			skill: { references: [{}, { content: 'y'.repeat(2048) }, {}] },
		});
		expect(second).not.toHaveProperty('truncated');
	});

	it('reads a reference that is larger than the whole budget without splitting a character', async () => {
		const { service, agentsService, agentSkillsService } = makeService();
		agentsService.findById.mockResolvedValue(agent);
		const content = `${'x'.repeat(SKILL_READ_MAX_BYTES)}😀 end`;
		agentSkillsService.getSkill.mockResolvedValue({
			name: 'Support',
			description: 'Handle support requests',
			instructions: 'Read the support guide.',
			references: [{ path: 'a.md', content }],
		});

		const reader = service.createReader(user, 'project-1');
		const read = async (referenceOffset?: number) =>
			(await reader.lookup({
				type: 'skill',
				agentId: 'agent-1',
				skillId: 'support',
				referencePaths: ['a.md'],
				referenceOffset,
			})) as {
				skillHash: string;
				skill: {
					references: Array<{
						path: string;
						characterCount: number;
						content?: string;
						contentTruncated?: boolean;
						nextOffset?: number;
					}>;
				};
			};

		const first = await read();
		const firstRef = first.skill.references[0];
		expect(firstRef.characterCount).toBe(content.length);
		expect(firstRef.contentTruncated).toBe(true);
		expect(firstRef.nextOffset).toBeGreaterThan(0);
		expect(firstRef.content).toBe(content.slice(0, firstRef.nextOffset));
		expect(firstRef.content).not.toMatch(
			/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
		);

		const last = await read(firstRef.nextOffset);
		expect(last).toMatchObject({
			skillHash: first.skillHash,
			skill: { references: [{ path: 'a.md', content: content.slice(firstRef.nextOffset) }] },
		});
		expect(last).not.toHaveProperty('skill.references.0.nextOffset');
	});

	it('keeps every page of a long multilingual reference under the 50,000-token tool-result limit', async () => {
		const { service, agentsService, agentSkillsService } = makeService();
		agentsService.findById.mockResolvedValue(agent);
		const chinese = '繁體中文說明文件'.repeat(16_500);
		expect(chinese.length).toBe(132_000);
		agentSkillsService.getSkill.mockResolvedValue({
			name: 'Support',
			description: 'Handle support requests',
			instructions: 'Read the support guide.',
			references: [{ path: 'zh.md', content: chinese }],
		});

		const reader = service.createReader(user, 'project-1');
		let offset: number | undefined;
		let rebuilt = '';
		let pages = 0;
		let largestSerialized = '';

		do {
			const page = (await reader.lookup({
				type: 'skill',
				agentId: 'agent-1',
				skillId: 'support',
				referencePaths: ['zh.md'],
				referenceOffset: offset,
			})) as {
				skill: { references: Array<{ content?: string; nextOffset?: number }> };
			};
			const serialized = JSON.stringify(page);
			// UTF-8 bytes bound the token count on every page. Tokenize only the largest page.
			const bytes = Buffer.byteLength(serialized, 'utf8');
			expect(bytes).toBeLessThan(48_976);
			if (bytes > Buffer.byteLength(largestSerialized, 'utf8')) largestSerialized = serialized;
			const ref = page.skill.references[0];
			rebuilt += ref.content ?? '';
			offset = ref.nextOffset;
			pages += 1;
		} while (offset !== undefined);

		expect(pages).toBeGreaterThan(1);
		expect(rebuilt).toBe(chinese);
		expect(await estimateObservationTokens(largestSerialized)).toBeLessThanOrEqual(50_000);
	});

	it.each([
		['missing', new NotFoundError('Skill not found')],
		['inaccessible', new ForbiddenError('Skill is not accessible')],
	])('returns an actionable error for skill access (%s)', async (_kind, error) => {
		const { service, agentsService, agentSkillsService } = makeService();
		agentsService.findById.mockResolvedValue(agent);
		agentSkillsService.getSkill.mockRejectedValue(error);

		const lookup = service.createReader(user, 'project-1').lookup({
			type: 'skill',
			agentId: 'agent-1',
			skillId: 'unknown',
		});
		await expect(lookup).rejects.toBeInstanceOf(UserError);
		await expect(lookup).rejects.toThrow(error.message);
	});

	it('lists the skills attached to the agent', async () => {
		const { service, agentsService, agentSkillRefs } = makeService();
		agentSkillRefs.bodies.notes = {
			name: 'Notes',
			description: 'Take notes',
			instructions: 'Write notes.',
		};
		agentsService.findById.mockResolvedValue({
			...agent,
			schema: storedAgentConfig({
				name: 'Support Agent',
				model: '',
				instructions: 'Help users.',
				skills: [{ type: 'skill', id: 'notes' }],
			}),
		} as ProjectAgent);

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'skills',
			agentId: 'agent-1',
		});

		expect(result).toEqual({
			skills: [{ id: 'notes', name: 'Notes', description: 'Take notes', attached: true }],
		});
	});

	it('reads task enabled state from the current Agent config', async () => {
		const { service, agentsService, agentTaskService } = makeService();
		agentsService.findById.mockResolvedValue({
			...agent,
			schema: {
				...agent.schema,
				name: 'Support Agent',
				model: '',
				instructions: 'Help users.',
				tasks: [{ type: 'task', id: 'task-1', enabled: true }],
			},
		});
		agentTaskService.list.mockResolvedValue([
			mock<AgentTaskDto>({ id: 'task-1', name: 'Daily' }),
			mock<AgentTaskDto>({ id: 'task-2', name: 'Weekly' }),
		]);

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'tasks',
			agentId: 'agent-1',
		});

		expect(result.tasks).toMatchObject([
			{ id: 'task-1', enabled: true },
			{ id: 'task-2', enabled: false },
		]);
	});

	it('scopes session filters to the bound project and Agent', async () => {
		const { service, agentsService, agentExecutionService } = makeService();
		agentsService.findById.mockResolvedValue(agent);
		agentExecutionService.getThreads.mockResolvedValue({
			threads: [
				{
					id: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Support Agent',
					title: 'Failed request',
					sessionNumber: 2,
					createdAt: new Date('2026-09-17T10:00:00.000Z'),
					updatedAt: new Date('2026-09-17T10:05:00.000Z'),
					status: 'error',
					source: 'preview',
					failureSummary: null,
					totalPromptTokens: 10,
					totalCompletionTokens: 5,
					totalDuration: 100,
				} as ThreadListItem,
			],
			nextCursor: null,
		});

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'sessions',
			agentId: 'agent-1',
			limit: 5,
			status: 'error',
		});

		expect(agentExecutionService.getThreads).toHaveBeenCalledWith(
			'project-1',
			'agent-1',
			'user-1',
			5,
			undefined,
			{ status: 'error' },
		);
		expect(result).toMatchObject({ sessions: [{ threadId: 'thread-1', status: 'error' }] });
	});

	it('reads scoped session details and reports missing sessions', async () => {
		const { service, agentsService, agentExecutionService } = makeService();
		const createdAt = new Date('2026-09-17T10:00:00.000Z');
		const updatedAt = new Date('2026-09-17T10:05:00.000Z');
		const detail: ThreadDetail = {
			thread: Object.assign(mock<ThreadDetail['thread']>(), {
				id: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Support Agent',
				projectId: 'project-1',
				ownerId: user.id,
				accessScope: 'user',
				title: ' Failed request ',
				emoji: null,
				parentThreadId: null,
				parentAgentId: null,
				taskId: null,
				taskVersionId: null,
				sessionNumber: 2,
				createdAt,
				updatedAt,
				totalPromptTokens: 10,
				totalCompletionTokens: 5,
				totalDuration: 100,
				totalCost: 0.02,
			}),
			executions: [
				Object.assign(mock<ThreadDetail['executions'][number]>(), {
					id: 'execution-1',
					threadId: 'thread-1',
					status: 'error',
					inputMessageIds: ['message-1'],
					inputMessages: [
						{
							id: 'message-1',
							role: 'user',
							content: [{ type: 'text', text: 'Help with billing.' }],
						},
					],
					userMessage: 'Help with billing.',
					model: 'test-model',
					duration: 100,
					promptTokens: 10,
					completionTokens: 5,
					totalTokens: 15,
					cost: 0.02,
					error: 'Request failed',
					timeline: [
						{ type: 'input', messageId: 'message-1', timestamp: 1 },
						{ type: 'text', content: 'Checking billing.', timestamp: 2, endTime: 3 },
					],
					failureSummary: {
						count: 1,
						latest: { kind: 'execution', name: null, message: 'Request failed', occurredAt: 3 },
					},
					source: 'preview',
					startedAt: createdAt,
					stoppedAt: updatedAt,
					createdAt,
					updatedAt,
					author: null,
					attachments: [],
					hitlStatus: null,
					acceptsSteering: false,
					storedAt: 'db',
				}),
			],
		};
		agentsService.findById.mockResolvedValue(agent);
		agentExecutionService.getThreadDetail.mockResolvedValue(detail);
		const reader = service.createReader(user, 'project-1');
		const lookup = { type: 'session', agentId: 'agent-1', threadId: 'thread-1' } as const;

		expect(await reader.lookup(lookup)).toEqual({
			session: {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Support Agent',
				title: 'Failed request',
				sessionNumber: 2,
				createdAt: '2026-09-17T10:00:00.000Z',
				updatedAt: '2026-09-17T10:05:00.000Z',
				status: 'error',
				origin: 'preview',
				failureCount: 1,
				totalPromptTokens: 10,
				totalCompletionTokens: 5,
				totalDuration: 100,
			},
			sessionDetail: {
				thread: {
					id: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Support Agent',
					title: ' Failed request ',
					sessionNumber: 2,
					createdAt,
					updatedAt,
				},
				executions: [
					{
						id: 'execution-1',
						status: 'error',
						inputMessageIds: ['message-1'],
						inputMessages: [
							{
								id: 'message-1',
								role: 'user',
								content: [{ type: 'text', text: 'Help with billing.' }],
							},
						],
						userMessage: 'Help with billing.',
						model: 'test-model',
						duration: 100,
						totalTokens: 15,
						error: 'Request failed',
						timeline: [
							{ type: 'input', messageId: 'message-1', timestamp: 1 },
							{ type: 'text', content: 'Checking billing.', timestamp: 2, endTime: 3 },
						],
					},
				],
			},
		});
		expect(agentExecutionService.getThreadDetail).toHaveBeenCalledWith(
			'thread-1',
			'project-1',
			'agent-1',
			user.id,
		);

		agentExecutionService.getThreadDetail.mockResolvedValue(null);
		expect(await reader.lookup(lookup)).toEqual({ notFound: true });
	});

	it('does not read context when Agent read access is denied or revoked', async () => {
		const { service, agentsService } = makeService();
		const reader = service.createReader(user, 'project-1');
		vi.mocked(userHasScopes).mockResolvedValue(false);

		await expect(reader.lookup({ type: 'agents' })).rejects.toThrow(
			"You don't have permission to read Agents in this project.",
		);
		expect(agentsService.findByProjectId).not.toHaveBeenCalled();

		vi.mocked(userHasScopes).mockResolvedValue(true);
		agentsService.findByProjectId.mockResolvedValue([agent]);
		await expect(reader.lookup({ type: 'agents' })).resolves.toMatchObject({
			agents: [{ agentId: 'agent-1' }],
		});

		agentsService.findByProjectId.mockClear();
		vi.mocked(userHasScopes).mockResolvedValue(false);

		await expect(reader.lookup({ type: 'agents' })).rejects.toThrow(
			"You don't have permission to read Agents in this project.",
		);
		expect(agentsService.findByProjectId).not.toHaveBeenCalled();
	});

	it('ignores templated MCP results and falls back to node tools', async () => {
		const { service, mcpRegistryService, agentsToolsService } = makeService();
		mcpRegistryService.search.mockResolvedValue([
			{
				slug: 'templated-server',
				name: 'templatedServer',
				title: 'Templated server',
				description: 'Requires a credential value in its endpoint.',
				url: '={{$self["host"]}}/mcp',
				transport: 'streamableHttp',
				authentication: 'templatedApi',
				credentialType: 'templatedApi',
				tools: [],
				metadata: { nodeTypeName: '@n8n/mcp.templatedServer' },
				isTemplated: true,
			},
		]);
		agentsToolsService.searchAgentToolNodes.mockResolvedValue({
			results: '## HTTP Request',
			queriesWithNoResults: [],
		});

		const result = await service.createReader(user, 'project-1').lookup({
			type: 'integrations',
			queries: ['HTTP'],
		});

		expect(result).toEqual({
			kind: 'node',
			results: '## HTTP Request',
			queriesWithNoResults: [],
		});
	});

	it('distinguishes a fresh draft from a failed artifact read', async () => {
		const { service, agentConfigService } = makeService();
		agentConfigService.getConfig
			.mockRejectedValueOnce(new UserError('No config'))
			.mockRejectedValueOnce(new Error('Read failed'));
		expect(await service.readArtifact(user, 'project-1', 'agent-1')).toBeNull();
		await expect(service.readArtifact(user, 'project-1', 'agent-1')).rejects.toThrow('Read failed');
	});

	it('returns no session data for an agent outside the project', async () => {
		const { service, agentsService, agentExecutionService } = makeService();
		agentsService.existsByIdAndProjectId.mockResolvedValue(false);
		agentExecutionService.getThreads.mockResolvedValue({ threads: [], nextCursor: 'next' });

		await expect(service.listSessions(user, 'project-1', 'instance-agent', {})).resolves.toEqual({
			sessions: [],
			nextCursor: null,
		});
		await expect(
			service.readSession(user, 'project-1', 'instance-agent', 'thread-1'),
		).resolves.toBeNull();
		expect(agentExecutionService.getThreadDetail).not.toHaveBeenCalled();
	});

	it('scopes session reads to the user and checks access on each read', async () => {
		const { service, agentsService, agentExecutionService, agentsSettingsService } = makeService();
		agentsService.existsByIdAndProjectId.mockResolvedValue(true);
		agentExecutionService.getThreadDetail.mockResolvedValue(null);
		expect(await service.readSession(user, 'project-1', 'agent-1', 'thread-1')).toBeNull();
		expect(agentExecutionService.getThreadDetail).toHaveBeenCalledWith(
			'thread-1',
			'project-1',
			'agent-1',
			user.id,
		);
		vi.mocked(userHasScopes).mockResolvedValue(false);
		await expect(service.readSession(user, 'project-1', 'agent-1', 'thread-1')).rejects.toThrow(
			ForbiddenError,
		);
		agentsSettingsService.assertEnabled.mockRejectedValue(new NotFoundError('Agents are disabled'));
		await expect(service.readSession(user, 'project-1', 'agent-1', 'thread-1')).rejects.toThrow(
			'Agents are disabled',
		);
		expect(agentExecutionService.getThreadDetail).toHaveBeenCalledTimes(1);
	});

	it('lists sessions for the user and checks access on each list', async () => {
		const { service, agentsService, agentExecutionService } = makeService();
		agentsService.existsByIdAndProjectId.mockResolvedValue(true);
		agentExecutionService.getThreads.mockResolvedValue({ threads: [], nextCursor: 'next' });

		await expect(
			service.listSessions(user, 'project-1', 'agent-1', {
				origin: 'mcp',
				updatedAfter: '2026-09-17T10:00:00.000Z',
			}),
		).resolves.toEqual({ sessions: [], nextCursor: 'next' });
		expect(agentExecutionService.getThreads).toHaveBeenCalledWith(
			'project-1',
			'agent-1',
			user.id,
			20,
			undefined,
			{ origin: 'mcp', updatedAfter: new Date('2026-09-17T10:00:00.000Z') },
		);

		vi.mocked(userHasScopes).mockResolvedValue(false);
		await expect(service.listSessions(user, 'project-1', 'agent-1', {})).rejects.toThrow(
			ForbiddenError,
		);
		expect(agentExecutionService.getThreads).toHaveBeenCalledTimes(1);
	});
});
