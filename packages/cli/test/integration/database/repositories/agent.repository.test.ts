import type { FolderService } from '@/services/folder.service';
import { N8N_CHAT_INTEGRATION_TYPE } from '@n8n/api-types';
import type { AgentIntegrationConfig, AgentJsonConfig } from '@n8n/api-types';
import { createTeamProject, mockLogger, testDb, testModules } from '@n8n/backend-test-utils';
import {
	Person,
	TransactionRunner,
	type ProjectRepository,
	type WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';
import type { CredentialsFinderService } from '@n8n/backend-services';

import { createAgent as createTestAgent } from '@test-integration/db/agents';

import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';
import type { TagService } from '@/services/tag.service';
import { AgentConfigPreparationService } from '@/modules/agents/agent-config-preparation.service';
import { AgentConfigService } from '@/modules/agents/agent-config.service';
import { AgentServiceAccountService } from '@/modules/agents/agent-service-account.service';
import { AgentsService } from '@/modules/agents/agents.service';
import { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
import type { AgentPolicyService } from '@/modules/agents/agent-policy.service';
import type { AgentSaveCompletionService } from '@/modules/agents/agent-save-completion.service';
import type { AgentSkillVersionTelemetryService } from '@/modules/agents/agent-skill-version-telemetry.service';
import type { AgentSetupCompletionService } from '@/modules/agents/agent-setup-completion.service';
import { AgentTaskService } from '@/modules/agents/agent-task.service';
import type { Agent } from '@/modules/agents/entities/agent.entity';
import type { NodeToolAiGatewayService } from '@/modules/agents/json-config/node-tool-ai-gateway.service';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { createSkill } from '@/modules/skills/testing';
import { AgentSkillRepository } from '@/modules/agents/repositories/agent-skill.repository';
import { AgentTaskRepository } from '@/modules/agents/repositories/agent-task.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { getAgentConfigHash } from '@/modules/agents/utils/agent-config-hash';
import type { AgentDefinition } from '@/modules/agents/utils/agent-definition';
import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import type { ChatIntegrationRegistry } from '@/modules/agents/integrations/agent-chat-integration';
import { toAgentDocument } from '@/modules/agents/json-config/agent-document';
import {
	composeStoredJsonConfig,
	storedAgentConfig,
	storedSkillRefs,
	type AgentFixtureOverrides,
} from '@/modules/agents/__tests__/test-utils/stored-agent-config';
import type { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';

const writingSkill = {
	name: 'Writing',
	description: 'Write notes',
	instructions: 'Use short sentences',
};

function enabledSharedPersonalCredentialsFlagGate(): SharedPersonalCredentialsFlagGate {
	const gate = mock<SharedPersonalCredentialsFlagGate>();
	gate.isEnabled.mockResolvedValue(true);
	return gate;
}

describe('AgentRepository', () => {
	let agentRepo: AgentRepository;
	let agentHistoryRepo: AgentHistoryRepository;
	let taskRepo: AgentTaskRepository;
	let transactionRunner: TransactionRunner;
	let definitionService: AgentDefinitionService;
	let projectId: string;

	async function createAgent(overrides: AgentFixtureOverrides = {}): Promise<Agent> {
		return await createTestAgent({
			id: uuid(),
			name: 'Test Agent',
			projectId,
			schema: { name: 'Test Agent', model: 'm', instructions: 'i' },
			integrations: [],
			tools: {},
			versionId: 'version-1',
			activeVersionId: null,
			...overrides,
		} as Partial<Agent> & { projectId: string });
	}

	async function createHistory(agentId: string, versionId: string) {
		await Container.get(DataSource).getRepository(AgentHistory).insert({
			versionId,
			agentId,
			author: 'test',
			schema: null,
			tools: null,
		});
	}

	beforeAll(async () => {
		await testModules.loadModules(['skills', 'agents']);
		await testDb.init();
		registerSkillUsage();
		agentRepo = Container.get(AgentRepository);
		agentHistoryRepo = Container.get(AgentHistoryRepository);
		taskRepo = Container.get(AgentTaskRepository);
		transactionRunner = Container.get(TransactionRunner);
		definitionService = Container.get(AgentDefinitionService);
	});

	beforeEach(async () => {
		const project = await createTeamProject();
		projectId = project.id;
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await Container.get(DataSource).getRepository(AgentHistory).delete({});
		await agentRepo.delete({});
	});

	describe('package export reads', () => {
		it.each([
			{ access: 'global', includeActiveVersion: false },
			{ access: 'project', includeActiveVersion: true },
		])(
			'reads large Agent selections with $access access',
			async ({ access, includeActiveVersion }) => {
				const first = await createAgent();
				const last = await createAgent();
				const otherProject = await createTeamProject();
				const other = await createAgent({ projectId: otherProject.id });
				const versionId = uuid();
				await createHistory(last.id, versionId);
				await agentRepo.update(last.id, { activeVersionId: versionId });
				const ids = [
					first.id,
					...Array.from({ length: 32_768 }, (_, index) => `missing-agent-${index}`),
					last.id,
					other.id,
					first.id,
				];
				const projects = access === 'global' ? null : [projectId];
				const expectedIds =
					access === 'global' ? [first.id, last.id, other.id] : [first.id, last.id];

				const agents = await agentRepo.findForExport(ids, projects, { includeActiveVersion });

				expect(agents.map(({ id }) => id)).toEqual(expectedIds.sort());
				const exportedLast = agents.find(({ id }) => id === last.id);
				expect(exportedLast?.activeVersionId).toBe(versionId);
				expect(exportedLast?.activeVersion?.versionId).toBe(
					includeActiveVersion ? versionId : undefined,
				);
				expect(await agentRepo.findExistingIds(ids)).toEqual(
					new Set([first.id, last.id, other.id]),
				);
			},
		);

		it('reads large project selections and preserves project filters', async () => {
			const first = await createAgent();
			const otherProject = await createTeamProject();
			const last = await createAgent({ projectId: otherProject.id });
			const hiddenProject = await createTeamProject();
			const hidden = await createAgent({ projectId: hiddenProject.id });
			const projectIds = [
				projectId,
				...Array.from({ length: 32_768 }, (_, index) => `missing-project-${index}`),
				otherProject.id,
				projectId,
			];

			const agents = await agentRepo.findForExport([first.id, last.id, hidden.id], projectIds, {
				includeActiveVersion: false,
			});

			expect(agents.map(({ id }) => id)).toEqual([first.id, last.id].sort());
			expect(await agentRepo.findIdsInProjectsForExport(projectIds)).toEqual(
				[first.id, last.id].sort(),
			);
		});
	});

	describe('draft definition writes', () => {
		const taskBody = {
			name: 'Daily task',
			objective: 'Summarize notes',
			cronExpression: '0 9 * * *',
			timezone: null,
		};

		it('rolls back Agent creation with its skill references, then commits one creation on retry', async () => {
			const skillRefs = Container.get(AgentSkillRefsService);
			const skillId = uuid();
			await createSkill({ id: skillId, projectId, content: writingSkill });
			const credentials = mock<CredentialsService>();
			credentials.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			const policy = mock<AgentPolicyService>();
			const completion = mock<AgentSaveCompletionService>();
			const service = new AgentsService(
				mockLogger(),
				agentRepo,
				mock(),
				mock<ProjectRepository>(),
				mock(),
				mock(),
				mock(),
				taskRepo,
				mock(),
				mock(),
				mock(),
				credentials,
				mock(),
				mock(),
				policy,
				skillRefs,
				transactionRunner,
				new AgentConfigPreparationService(
					credentials,
					mock<WorkflowRepository>(),
					mock<NodeToolAiGatewayService>(),
					agentRepo,
					taskRepo,
					skillRefs,
					policy,
					mock<CredentialsFinderService>({
						findCredentialForUser: async (id: string) => ({ id }) as never,
					}),
					enabledSharedPersonalCredentialsFlagGate(),
				),
				completion,
				mock<AgentSetupCompletionService>(),
				mock(),
				definitionService,
				mock(),
				mock<TagService>(),
				mock<FolderService>(),
				mock(),
				Container.get(AgentServiceAccountService),
				mock<AgentSkillVersionTelemetryService>(),
				mock<CustomFieldValuesProxyService>(),
			);
			const person = Object.assign(new Person(), { firstName: 'Test', lastName: 'User' });
			const id = uuid();
			const options = {
				id,
				user: person,
				actor: { kind: 'user', user: person },
				createdBy: 'user',
				adoptOnCollision: true,
				config: { instructions: 'Help users', skills: [{ type: 'skill', id: skillId }] },
			} as const;
			const replaceRefs = skillRefs.replaceDraftRefs.bind(skillRefs);
			vi.spyOn(skillRefs, 'replaceDraftRefs').mockImplementationOnce(async (agent, refs, ctx) => {
				await replaceRefs(agent, refs, ctx);
				throw new Error('Skill reference write failed');
			});

			await expect(service.createOrAdopt(projectId, 'Support Agent', options)).rejects.toThrow(
				'Skill reference write failed',
			);
			expect(await agentRepo.findById(id)).toBeNull();
			expect(
				(await Container.get(AgentSkillRepository).findDependencies([id])).get(id) ?? [],
			).toEqual([]);
			expect(completion.configurationCreated).not.toHaveBeenCalled();

			const created = await service.createOrAdopt(projectId, 'Support Agent', options);
			expect(created).toMatchObject({
				adopted: false,
				config: { instructions: 'Help users', skills: [{ type: 'skill', id: skillId }] },
			});
			expect(created.configHash).toBe(getAgentConfigHash(created.config));
			expect(
				await agentHistoryRepo.findByVersionAndAgentId(
					created.agent.versionId!,
					created.agent.id,
					{},
				),
			).toMatchObject({ schema: { instructions: 'Help users' } });
			expect(
				await Container.get(AgentSkillRepository).findPinnedSkillIds(created.agent.versionId!),
			).toEqual([skillId]);
			expect(await agentRepo.findById(id)).toMatchObject({
				schema: { instructions: 'Help users' },
			});
			expect(
				(await Container.get(AgentSkillRepository).findDependencies([id])).get(id),
			).toMatchObject([{ skillId }]);
			expect(completion.configurationCreated).toHaveBeenCalledOnce();

			const adopted = await service.createOrAdopt(projectId, 'Losing request', {
				...options,
				createdBy: 'builder',
				config: { instructions: 'Do not overwrite the winner' },
			});
			expect(adopted).toMatchObject({
				adopted: true,
				config: created.config,
				configHash: created.configHash,
			});
			expect(completion.configurationCreated).toHaveBeenCalledOnce();
		});

		it('rolls back a config save when task cleanup fails and can retry the complete write', async () => {
			const schema: AgentJsonConfig = {
				name: 'Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Help users',
				tasks: [{ type: 'task', id: 'task-remove', enabled: false }],
			};
			const agent = await createAgent({ schema });
			await taskRepo.insert({ id: 'task-remove', agentId: agent.id, ...taskBody });
			const credentials = mock<CredentialsService>();
			credentials.findAllCredentialIdsForProject.mockResolvedValue([]);
			credentials.findAllGlobalCredentialIds.mockResolvedValue([]);
			credentials.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			const setup = mock<AgentSetupCompletionService>();
			setup.recordIfSetupComplete.mockResolvedValue(null);
			const completion = mock<AgentSaveCompletionService>();
			const service = new AgentConfigService(
				mockLogger(),
				agentRepo,
				taskRepo,
				new AgentConfigPreparationService(
					credentials,
					mock<WorkflowRepository>(),
					mock<NodeToolAiGatewayService>(),
					agentRepo,
					taskRepo,
					Container.get(AgentSkillRefsService),
					mock<AgentPolicyService>(),
					mock<CredentialsFinderService>({
						findCredentialForUser: async (id: string) => ({ id }) as never,
					}),
					enabledSharedPersonalCredentialsFlagGate(),
				),
				setup,
				transactionRunner,
				completion,
				Container.get(AgentSkillRefsService),
				mock<ChatIntegrationRegistry>(),
				definitionService,
				mock<AgentSkillVersionTelemetryService>(),
				mock<CustomFieldValuesProxyService>(),
			);
			const deleteTasks = taskRepo.deleteForAgent.bind(taskRepo);
			vi.spyOn(taskRepo, 'deleteForAgent').mockImplementationOnce(async (id, ids, ctx) => {
				await deleteTasks(id, ids, ctx);
				throw new Error('Task cleanup failed');
			});
			const config = { ...schema, name: 'Updated agent', tasks: [] };
			const options = {
				baseConfigHash: getAgentConfigHash(composeStoredJsonConfig(agent)),
				modifiedBy: 'user',
			} as const;
			await expect(
				service.updateConfig(
					agent.id,
					projectId,
					config,
					Object.assign(new Person(), { firstName: 'Test', lastName: 'User' }),
					options,
				),
			).rejects.toThrow('Task cleanup failed');
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				schema,
				revision: agent.revision,
			});
			expect(await taskRepo.findByAgentId(agent.id)).toMatchObject([{ id: 'task-remove' }]);
			expect(completion.configurationSaved).not.toHaveBeenCalled();

			const saved = await service.updateConfig(
				agent.id,
				projectId,
				config,
				Object.assign(new Person(), { firstName: 'Test', lastName: 'User' }),
				options,
			);
			expect(saved.config).toMatchObject({ name: 'Updated agent', tasks: [] });
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				schema: { name: 'Updated agent', tasks: [] },
			});
			expect(await taskRepo.findByAgentId(agent.id)).toEqual([]);
			expect(
				await Container.get(DataSource).getRepository(AgentHistory).countBy({ agentId: agent.id }),
			).toBe(1);
			const repeated = await service.updateConfig(
				agent.id,
				projectId,
				saved.config,
				Object.assign(new Person(), { firstName: 'Test', lastName: 'User' }),
				{
					...options,
					baseConfigHash: saved.configHash,
				},
			);
			expect(repeated.versionId).toBe(saved.versionId);
			expect(
				await Container.get(DataSource).getRepository(AgentHistory).countBy({ agentId: agent.id }),
			).toBe(1);
			expect(completion.configurationSaved).toHaveBeenCalled();
		});

		it('replaces the complete draft and preserves existing task creation times', async () => {
			const agent = await createAgent({ availableInMCP: true });
			await createSkill({ id: 'writing', projectId, content: writingSkill });
			const createdAt = new Date('2025-01-01T00:00:00.000Z');
			await taskRepo.insert([
				{ id: 'task-keep', agentId: agent.id, ...taskBody, createdAt },
				{ id: 'task-remove', agentId: agent.id, ...taskBody },
			]);
			const definitions = new Map([
				['task-keep', { ...taskBody, objective: 'Restored objective' }],
				['task-new', taskBody],
			]);
			const definition: AgentDefinition = {
				schema: {
					name: 'Restored agent',
					model: '',
					instructions: 'Summarize notes',
					tools: [{ type: 'custom', id: 'summarize' }],
					skills: [{ type: 'skill', id: 'writing' }],
					tasks: [...definitions.keys()].map((id) => ({ type: 'task', id, enabled: true })),
				},
				tools: {
					summarize: {
						code: 'return "Summary";',
						descriptor: {
							name: 'summarize',
							description: 'Summarize notes',
							systemInstruction: null,
							inputSchema: {},
							outputSchema: null,
							hasSuspend: false,
							hasResume: false,
							hasToMessage: false,
							requireApproval: false,
							providerOptions: null,
						},
					},
				},
				skills: {
					writing: {
						name: 'Writing',
						description: 'Write notes',
						instructions: 'Use short sentences',
					},
				},
				tasks: definitions,
			};
			const restore = async () => await definitionService.replaceDraft(agent, definition);
			expect(await restore()).toBe(true);
			const { skills: skillRefs, ...storedConfig } = definition.schema!;
			const stored = await agentRepo.findById(agent.id);
			expect(stored).toMatchObject({
				name: 'Restored agent',
				schema: storedConfig,
				tools: definition.tools,
				revision: 1,
				updatedAt: agent.updatedAt,
				availableInMCP: true,
			});
			expect(stored?.schema).not.toHaveProperty('skills');
			// The skill refs live in the dependency rows. The skill body stays in the skills module.
			const agentSkillRefs = Container.get(AgentSkillRefsService);
			await expect(agentSkillRefs.refsForDraft(agent, {})).resolves.toEqual(skillRefs);
			const tasks = await taskRepo.findByAgentId(agent.id);
			expect(tasks).toHaveLength(2);
			expect(tasks).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: 'task-keep',
						objective: 'Restored objective',
						createdAt,
					}),
					expect.objectContaining({ id: 'task-new', objective: taskBody.objective }),
				]),
			);
			expect(await restore()).toBe(false);
		});

		it('rejects a task update when a definition replacement commits after the task read', async () => {
			const agent = await createAgent();
			await taskRepo.insert({ id: 'task-1', agentId: agent.id, ...taskBody });
			const completion = mock<AgentSaveCompletionService>();
			const service = new AgentTaskService(
				mockLogger(),
				mock(),
				taskRepo,
				mock(),
				mock(),
				agentRepo,
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				completion,
				mock(),
				transactionRunner,
				Container.get(AgentSkillRefsService),
				definitionService,
				mock(),
				mock(),
			);
			const readTask = taskRepo.findByIdAndAgentId.bind(taskRepo);
			vi.spyOn(taskRepo, 'findByIdAndAgentId').mockImplementationOnce(async (id, agentId) => {
				const task = await readTask(id, agentId);
				await definitionService.replaceDraft(agent, {
					schema: agent.schema ? toAgentDocument(agent.schema, storedSkillRefs(agent)) : null,
					tools: agent.tools,
					skills: {},
					tasks: new Map([['task-1', { ...taskBody, objective: 'Restored objective' }]]),
				});
				return task;
			});

			await expect(
				service.update(
					agent.id,
					projectId,
					'task-1',
					{ name: 'Renamed task' },
					{
						user: Object.assign(new Person(), { firstName: 'Test', lastName: 'User' }),
						modifiedBy: 'user',
					},
				),
			).rejects.toThrow(ConflictError);
			expect(await taskRepo.findByIdAndAgentId('task-1', agent.id)).toMatchObject({
				...taskBody,
				objective: 'Restored objective',
			});
			expect(await agentRepo.findById(agent.id)).toMatchObject({ revision: 1 });
			expect(completion.taskSaved).not.toHaveBeenCalled();
		});

		it('rejects a stale definition replacement after an integration change', async () => {
			const agent = await createAgent();
			const originalSchema = agent.schema;
			await taskRepo.insert({ id: 'task-1', agentId: agent.id, ...taskBody });
			await expect(
				agentRepo.updateIntegrations(
					agent.id,
					[{ type: 'slack', credentialId: 'slack-1' }],
					agent,
					'version-2',
				),
			).resolves.toBe(true);

			await expect(
				definitionService.replaceDraft(agent, {
					schema: { name: 'Restored agent', model: '', instructions: 'Restored instructions' },
					tools: {},
					skills: {},
					tasks: new Map(),
				}),
			).rejects.toThrow(ConflictError);
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				schema: originalSchema,
				integrations: [{ type: 'slack', credentialId: 'slack-1' }],
				versionId: 'version-2',
				revision: 1,
			});
			expect(await taskRepo.findByIdAndAgentId('task-1', agent.id)).toMatchObject(taskBody);
		});

		it('rolls back draft and task changes when a restored task ID belongs to another agent', async () => {
			const agent = await createAgent();
			const other = await createAgent();
			await taskRepo.insert([
				{ id: 'own-task', agentId: agent.id, ...taskBody },
				{ id: 'other-task', agentId: other.id, ...taskBody },
			]);
			const original = structuredClone(agent);
			await expect(
				definitionService.replaceDraft(agent, {
					schema: { name: 'Restored agent', model: '', instructions: 'Restored instructions' },
					tools: {},
					skills: {
						writing: {
							name: 'Writing',
							description: 'Write notes',
							instructions: 'Use short sentences',
						},
					},
					tasks: new Map([['other-task', taskBody]]),
				}),
			).rejects.toThrow();
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				name: original.name,
				schema: original.schema,
				tools: original.tools,
				revision: original.revision,
			});
			expect(await taskRepo.findByAgentId(agent.id)).toMatchObject([{ id: 'own-task' }]);
			expect(await taskRepo.findByAgentId(other.id)).toMatchObject([
				{ id: 'other-task', ...taskBody },
			]);
		});

		it.each(['before', 'after'] as const)(
			'rejects a draft read when its revision changes %s reading task bodies',
			async (timing) => {
				const agent = await createAgent();
				await taskRepo.insert({ id: 'task-1', agentId: agent.id, ...taskBody });
				const concurrentAgent = await agentRepo.findByIdAndProjectId(agent.id, projectId);
				if (!concurrentAgent) throw new Error('Agent not found');

				// Setup validation reads pending edits against their stored base revision.
				agent.schema = { name: 'Pending edit', model: '', instructions: 'Pending instructions' };
				await expect(definitionService.readDraft(agent)).resolves.toEqual({
					schema: { ...agent.schema, skills: [] },
					tools: {},
					skills: {},
					tasks: new Map([['task-1', taskBody]]),
				});
				const edit = async () =>
					await definitionService.replaceDraft(concurrentAgent, {
						schema: { name: 'Concurrent edit', model: '', instructions: 'New instructions' },
						tools: {},
						skills: {},
						tasks: new Map([['task-1', { ...taskBody, objective: 'New objective' }]]),
					});
				const readTasks = taskRepo.findByAgentId.bind(taskRepo);
				vi.spyOn(taskRepo, 'findByAgentId').mockImplementationOnce(async (id) => {
					if (timing === 'before') await edit();
					const tasks = await readTasks(id);
					if (timing === 'after') await edit();
					return tasks;
				});

				await expect(definitionService.readDraft(agent)).rejects.toThrow(ConflictError);
			},
		);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('published n8n Chat availability', () => {
		it('uses the active version instead of the mutable draft switch', async () => {
			const agent = await createAgent();
			expect(agent.integrations).toEqual([]);
			expect(await agentRepo.isN8nChatPublished(agent.id, projectId)).toBe(false);
			const firstVersion = uuid();
			await agentHistoryRepo.saveVersion(
				{
					versionId: firstVersion,
					agentId: agent.id,
					schema: agent.schema
						? { ...agent.schema, integrations: [{ type: 'n8n_chat', credentialId: '' }] }
						: null,
					tools: {},
					publishedBy: 'test',
				},
				{},
			);
			await agentRepo.update({ id: agent.id }, { activeVersionId: firstVersion });
			expect(await agentRepo.isN8nChatPublished(agent.id, projectId)).toBe(true);
			await agentRepo.update({ id: agent.id }, { integrations: [] });
			expect(await agentRepo.isN8nChatPublished(agent.id, projectId)).toBe(true);

			const secondVersion = uuid();
			await agentHistoryRepo.saveVersion(
				{
					versionId: secondVersion,
					agentId: agent.id,
					schema: agent.schema,
					tools: {},
					publishedBy: 'test',
				},
				{},
			);
			await agentRepo.update({ id: agent.id }, { activeVersionId: secondVersion });
			expect(await agentRepo.isN8nChatPublished(agent.id, projectId)).toBe(false);
			await agentRepo.update({ id: agent.id }, { activeVersionId: firstVersion });
			expect(await agentRepo.isN8nChatPublished(agent.id, projectId)).toBe(true);
			await agentRepo.update({ id: agent.id }, { activeVersionId: null });
			expect(await agentRepo.isN8nChatPublished(agent.id, projectId)).toBe(false);
			expect(await agentRepo.isN8nChatPublished(agent.id, uuid())).toBe(false);
			await agentRepo.delete({ id: agent.id });
			expect(await agentRepo.isN8nChatPublished(agent.id, projectId)).toBe(false);
		});
	});

	describe('saveDraftFenced', () => {
		it('persists draft columns and bumps revision when the fence is won', async () => {
			const agent = await createAgent();

			agent.name = 'Renamed Agent';
			agent.schema = { name: 'Renamed Agent', model: 'm2', instructions: 'i2' };
			const won = await agentRepo.saveDraftFenced(agent);

			expect(won).toBe(true);
			expect(agent.revision).toBe(1);

			const row = await agentRepo.findById(agent.id);
			expect(row?.name).toBe('Renamed Agent');
			expect(row?.schema?.model).toBe('m2');
			expect(row?.revision).toBe(1);
		});

		it('rejects a stale import after MCP availability changes', async () => {
			const agent = await createAgent({ availableInMCP: false });
			await agentRepo.setAvailableInMCP([agent.id], true);

			const won = await agentRepo.saveDraftFenced(agent, {}, { availableInMCP: false });

			expect(won).toBe(false);
			const row = await agentRepo.findById(agent.id);
			expect(row).toMatchObject({ availableInMCP: true, revision: 1 });
		});

		it('rejects a draft loaded before the agent was archived unless archived updates are allowed', async () => {
			const stale = await createAgent();
			expect(await agentRepo.setArchived(stale.id, true)).toBe(true);
			stale.name = 'Stale Edit';

			expect(await agentRepo.saveDraftFenced(stale)).toBe(false);
			expect((await agentRepo.findById(stale.id))?.name).not.toBe('Stale Edit');

			const allowed = await agentRepo.saveDraftFenced(stale, {}, {}, { allowArchivedUpdate: true });
			expect(allowed).toBe(true);
			expect(await agentRepo.findById(stale.id)).toMatchObject({
				name: 'Stale Edit',
				isArchived: true,
			});
		});

		it('cannot roll back a publish that won between load and save', async () => {
			const agent = await createAgent();
			const publishedVersionId = uuid();
			await createHistory(agent.id, publishedVersionId);

			// The stale writer loads the row first.
			const stale = await agentRepo.findById(agent.id);
			expect(stale).not.toBeNull();

			// Publication changes its own revision.
			const publishWon = await agentRepo.setActiveVersionFenced(
				agent.id,
				agent.publicationRevision,
				publishedVersionId,
			);
			expect(publishWon).toBe(true);

			// A concurrent draft save preserves the published pointer.
			stale!.schema = { name: 'Stale Edit', model: 'm', instructions: 'i' };
			const draftWon = await agentRepo.saveDraftFenced(stale!);

			expect(draftWon).toBe(true);
			const row = await agentRepo.findById(agent.id);
			expect(row?.activeVersionId).toBe(publishedVersionId);
			expect(row?.versionId).toBe(stale!.versionId);
			expect(row?.schema?.name).toBe('Stale Edit');
		});

		it('never writes the active version pointer, even when it wins', async () => {
			const agent = await createAgent();
			const publishedVersionId = uuid();
			await createHistory(agent.id, publishedVersionId);
			await agentRepo.setActiveVersionFenced(
				agent.id,
				agent.publicationRevision,
				publishedVersionId,
			);

			// Fresh load sees the published state; a draft edit on top of it
			// must start a new draft without touching the active pointer.
			const fresh = await agentRepo.findById(agent.id);
			fresh!.schema = { name: 'Draft Edit', model: 'm', instructions: 'i' };
			fresh!.versionId = uuid();
			const won = await agentRepo.saveDraftFenced(fresh!);

			expect(won).toBe(true);
			const row = await agentRepo.findById(agent.id);
			expect(row?.activeVersionId).toBe(publishedVersionId);
			expect(row?.versionId).toBe(fresh!.versionId);
			expect(row?.schema?.name).toBe('Draft Edit');
		});

		it('publishes a saved version while preserving a concurrent draft edit', async () => {
			const agent = await createAgent();
			const expectedAtLoad = agent.publicationRevision;

			agent.schema = { name: 'Concurrent Edit', model: 'm', instructions: 'i' };
			await agentRepo.saveDraftFenced(agent);

			const publishedVersionId = uuid();
			await createHistory(agent.id, publishedVersionId);
			const publishWon = await agentRepo.setActiveVersionFenced(
				agent.id,
				expectedAtLoad,
				publishedVersionId,
			);

			expect(publishWon).toBe(true);
			const row = await agentRepo.findById(agent.id);
			expect(row?.activeVersionId).toBe(publishedVersionId);
			expect(row?.schema?.name).toBe('Concurrent Edit');
		});
	});

	describe('publication revisions', () => {
		it('allows one competing publication and keeps the draft on unpublish', async () => {
			const agent = await createAgent();
			const versionId = uuid();
			await createHistory(agent.id, versionId);
			expect(await agentRepo.setActiveVersionFenced(agent.id, 0, versionId)).toBe(true);
			expect(await agentRepo.setActiveVersionFenced(agent.id, 0, null)).toBe(false);
			expect(await agentRepo.setActiveVersionFenced(agent.id, 1, null)).toBe(true);
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				versionId: agent.versionId,
				activeVersionId: null,
				publicationRevision: 2,
				revision: 0,
			});
		});

		it('invalidates publication validation when live credentials change', async () => {
			const agent = await createAgent();
			const versionId = uuid();
			await createHistory(agent.id, versionId);
			agent.integrations = [{ type: 'slack', credentialId: 'new-credential' }];
			expect(await agentRepo.saveDraftFenced(agent)).toBe(true);
			expect(await agentRepo.setActiveVersionFenced(agent.id, 0, versionId)).toBe(false);
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				activeVersionId: null,
				publicationRevision: 1,
			});
		});

		it('changes the archive state only when the agent has the opposite state', async () => {
			const agent = await createAgent();

			expect(await agentRepo.setArchived(agent.id, true)).toBe(true);
			expect(await agentRepo.setArchived(agent.id, true)).toBe(false);
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				isArchived: true,
				publicationRevision: 1,
			});
			expect(await agentRepo.setArchived(agent.id, false)).toBe(true);
			expect(await agentRepo.setArchived(agent.id, false)).toBe(false);
		});
	});

	describe('findIntegrationState', () => {
		it('reads the columns an integration mutation needs', async () => {
			const agent = await createAgent({
				integrations: [{ type: 'slack', credentialId: 'slack-1' }],
				versionId: 'version-1',
				activeVersionId: null,
			});

			await expect(agentRepo.findIntegrationState(agent.id)).resolves.toEqual({
				integrations: [{ type: 'slack', credentialId: 'slack-1' }],
				versionId: 'version-1',
				activeVersionId: null,
			});
		});

		it('returns null for an agent that no longer exists', async () => {
			await expect(agentRepo.findIntegrationState(uuid())).resolves.toBeNull();
		});
	});

	describe('updateIntegrations', () => {
		it('writes channel state and revision without changing the definition', async () => {
			const agent = await createAgent({
				name: 'Original name',
				schema: { name: 'Original name', model: 'anthropic/claude-sonnet-5-5', instructions: 'Hi' },
				versionId: 'version-1',
			});

			const written = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: 'version-1', activeVersionId: null },
				'version-2',
			);

			expect(written).toBe(true);
			const reloaded = await agentRepo.findById(agent.id);
			expect(reloaded?.integrations).toEqual([{ type: 'slack', credentialId: 'slack-1' }]);
			expect(reloaded?.versionId).toBe('version-2');
			expect(reloaded?.revision).toBe(1);
			expect(reloaded?.name).toBe('Original name');
			expect(reloaded?.schema).toEqual(agent.schema);
		});

		it('refuses the write when a publication landed after the read', async () => {
			const agent = await createAgent({ versionId: 'version-1', activeVersionId: null });
			// A concurrent publish claims the current draft as the live version.
			await agentHistoryRepo.saveVersion(
				{
					versionId: 'version-1',
					agentId: agent.id,
					schema: agent.schema,
					tools: null,
					publishedBy: 'Someone Else',
				},
				{},
			);
			await agentRepo.update({ id: agent.id }, { activeVersionId: 'version-1' });

			const written = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: 'version-1', activeVersionId: null },
				'version-2',
			);

			// The publish is untouched and the caller is told to re-read, so it cannot
			// act on stale publication state.
			expect(written).toBe(false);
			const reloaded = await agentRepo.findById(agent.id);
			expect(reloaded?.activeVersionId).toBe('version-1');
			expect(reloaded?.integrations).toEqual([]);

			// Reapplied against the state that is actually there, it lands.
			await expect(
				agentRepo.updateIntegrations(
					agent.id,
					[{ type: 'slack', credentialId: 'slack-1' }],
					{ revision: 0, versionId: 'version-1', activeVersionId: 'version-1' },
					'version-2',
				),
			).resolves.toBe(true);
			expect((await agentRepo.findById(agent.id))?.activeVersionId).toBe('version-1');
		});

		it('refuses the write when another writer moved the version on', async () => {
			const agent = await createAgent({ versionId: 'version-1' });
			await agentRepo.update({ id: agent.id }, { versionId: 'version-9' });

			const written = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: 'version-1', activeVersionId: null },
				'version-2',
			);

			expect(written).toBe(false);
			const reloaded = await agentRepo.findById(agent.id);
			expect(reloaded?.integrations).toEqual([]);
			expect(reloaded?.versionId).toBe('version-9');
		});

		it('refuses the write when the agent was archived after the read', async () => {
			const agent = await createAgent({ versionId: 'version-1' });
			await agentRepo.setArchived(agent.id, true);

			const written = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: 'version-1', activeVersionId: null },
				'version-2',
			);

			expect(written).toBe(false);
			const reloaded = await agentRepo.findById(agent.id);
			expect(reloaded?.integrations).toEqual([]);
			expect(reloaded?.versionId).toBe('version-1');
		});

		it('rejects an integration delta after a draft save with the same version ID', async () => {
			const agent = await createAgent({ versionId: 'draft-1' });
			const observed = { ...agent };
			agent.integrations = [{ type: 'linear', credentialId: 'linear-1' }];
			await expect(agentRepo.saveDraftFenced(agent)).resolves.toBe(true);

			await expect(
				agentRepo.updateIntegrations(
					agent.id,
					[{ type: 'slack', credentialId: 'slack-1' }],
					observed,
					'draft-2',
				),
			).resolves.toBe(false);
			expect(await agentRepo.findById(agent.id)).toMatchObject({
				integrations: [{ type: 'linear', credentialId: 'linear-1' }],
				versionId: 'draft-1',
				revision: 1,
			});
		});

		it('matches a null version, so a never-published draft can still be updated', async () => {
			const agent = await createAgent({ versionId: null });

			const written = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: null, activeVersionId: null },
				null,
			);

			expect(written).toBe(true);
			const reloaded = await agentRepo.findById(agent.id);
			expect(reloaded?.integrations).toEqual([{ type: 'slack', credentialId: 'slack-1' }]);
			expect(reloaded?.versionId).toBeNull();
		});

		it('refuses the write when a null version was set in the meantime', async () => {
			const agent = await createAgent({ versionId: 'version-1' });

			const written = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: null, activeVersionId: null },
				null,
			);

			expect(written).toBe(false);
			const reloaded = await agentRepo.findById(agent.id);
			expect(reloaded?.integrations).toEqual([]);
			expect(reloaded?.versionId).toBe('version-1');
		});

		it('serialises two writers that read the same version', async () => {
			const agent = await createAgent({ versionId: 'version-1' });

			// Both read version-1 and both project onto the empty array they saw.
			const first = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: 'version-1', activeVersionId: null },
				'version-2',
			);
			const second = await agentRepo.updateIntegrations(
				agent.id,
				[{ type: 'linear', credentialId: 'linear-1' }],
				{ revision: 0, versionId: 'version-1', activeVersionId: null },
				'version-3',
			);

			expect(first).toBe(true);
			// The loser is told, so it can re-read and reapply instead of clobbering.
			expect(second).toBe(false);
			const reloaded = await agentRepo.findById(agent.id);
			expect(reloaded?.integrations).toEqual([{ type: 'slack', credentialId: 'slack-1' }]);
		});

		it('reports no write for an agent that no longer exists', async () => {
			await expect(
				agentRepo.updateIntegrations(
					uuid(),
					[],
					{ revision: 0, versionId: 'version-1', activeVersionId: null },
					'version-2',
				),
			).resolves.toBe(false);
		});
	});

	describe('findPublishedIds', () => {
		/** An agent with a published version, so it owns scheduled jobs. */
		async function createPublishedAgent(): Promise<Agent> {
			const versionId = uuid();
			const agent = await createAgent();
			await createHistory(agent.id, versionId);
			await agentRepo.update({ id: agent.id }, { activeVersionId: versionId });
			return agent;
		}

		it('keeps the agents that have a published version and drops the drafts', async () => {
			const published = await createPublishedAgent();
			const draft = await createAgent();

			const ids = await agentRepo.findPublishedIds([published.id, draft.id]);

			expect(ids).toEqual(new Set([published.id]));
		});

		it('drops an id that belongs to no agent', async () => {
			const published = await createPublishedAgent();

			const ids = await agentRepo.findPublishedIds([published.id, uuid()]);

			expect(ids).toEqual(new Set([published.id]));
		});

		it('answers an empty list without a query', async () => {
			await createPublishedAgent();

			await expect(agentRepo.findPublishedIds([])).resolves.toEqual(new Set());
		});
	});

	describe('findSummariesByProjectIds - search', () => {
		it('matches % and _ in the search as plain text', async () => {
			const underscore = await createAgent({ name: 'Ops_bot' });
			const percent = await createAgent({ name: '100% bot' });
			await createAgent({ name: 'Opsxbot' });
			await createAgent({ name: '100 bot' });

			const byUnderscore = await agentRepo.findSummariesByProjectIds([projectId], {
				query: 'ops_',
			});
			const byPercent = await agentRepo.findSummariesByProjectIds([projectId], {
				query: '100%',
			});

			expect(byUnderscore.map((agent) => agent.id)).toEqual([underscore.id]);
			expect(byPercent.map((agent) => agent.id)).toEqual([percent.id]);
		});
	});

	describe('findByProjectIdsPaginated - ids filter', () => {
		it('returns only the requested agents', async () => {
			const first = await createAgent();
			const second = await createAgent();
			await createAgent();

			const { count, data } = await agentRepo.findByProjectIdsPaginated([projectId], {
				offset: 0,
				limit: 10,
				filter: { ids: [first.id, second.id] },
			});

			expect(count).toBe(2);
			expect(data.map((agent) => agent.id).sort()).toEqual([first.id, second.id].sort());
		});

		it('excludes a requested agent in another project', async () => {
			const otherProject = await createTeamProject();
			const outside = await createAgent({ projectId: otherProject.id });

			const { count, data } = await agentRepo.findByProjectIdsPaginated([projectId], {
				offset: 0,
				limit: 10,
				filter: { ids: [outside.id] },
			});

			expect(count).toBe(0);
			expect(data).toEqual([]);
		});
	});

	describe('findByProjectIdsPaginated - availableInChat filter', () => {
		// Reachability lives in the **published** snapshot, not the draft column:
		// AGENT-963 writes the channel into `agent_history.schema.integrations` on
		// publish, so a draft edit does not move what production chat serves.
		// Nothing writes it on this branch yet, so the tests seed the snapshot.
		const chatChannel: AgentIntegrationConfig = {
			type: N8N_CHAT_INTEGRATION_TYPE,
			credentialId: '',
		};
		const publishedSchema = (integrations: AgentIntegrationConfig[]): AgentJsonConfig => ({
			name: 'Published',
			model: 'm',
			instructions: 'i',
			integrations,
		});

		/** Publishes `snapshotIntegrations`, while the draft column keeps `overrides`. */
		async function createPublishedAgent(
			snapshotIntegrations: AgentIntegrationConfig[],
			overrides: AgentFixtureOverrides = {},
		): Promise<Agent> {
			const versionId = uuid();
			const agent = await createAgent(overrides);
			await Container.get(DataSource)
				.getRepository(AgentHistory)
				.save({
					versionId,
					agentId: agent.id,
					author: 'test',
					schema: storedAgentConfig(publishedSchema(snapshotIntegrations)),
					tools: null,
				});
			await agentRepo.update({ id: agent.id }, { activeVersionId: versionId });
			return (await agentRepo.findById(agent.id)) as Agent;
		}

		async function listReachable(availableInChat = true) {
			return await agentRepo.findByProjectIdsPaginated([projectId], {
				offset: 0,
				limit: 10,
				filter: { availableInChat },
			});
		}

		it('returns an agent whose published config carries the channel', async () => {
			const agent = await createPublishedAgent([chatChannel]);

			const { count, data } = await listReachable();

			expect(count).toBe(1);
			expect(data.map((a) => a.id)).toEqual([agent.id]);
		});

		it('excludes an agent whose published config has no channel', async () => {
			await createPublishedAgent([]);

			const { count, data } = await listReachable();

			expect(count).toBe(0);
			expect(data).toEqual([]);
		});

		it('excludes an agent that has the channel only in its unpublished draft', async () => {
			// The draft carries it, the snapshot does not: production chat refuses
			// this agent, so the list must not offer it.
			await createPublishedAgent([], {
				integrations: [chatChannel] as unknown as Agent['integrations'],
			});

			const { count, data } = await listReachable();

			expect(count).toBe(0);
			expect(data).toEqual([]);
		});

		it('returns an agent whose draft dropped the channel but whose published config keeps it', async () => {
			// The mirror case: production chat still serves this agent until the
			// next publish, so the list must keep offering it.
			const agent = await createPublishedAgent([chatChannel], { integrations: [] });

			const { count, data } = await listReachable();

			expect(count).toBe(1);
			expect(data.map((a) => a.id)).toEqual([agent.id]);
		});

		it('excludes an unpublished agent', async () => {
			await createAgent({
				integrations: [chatChannel] as unknown as Agent['integrations'],
				activeVersionId: null,
			});

			const { count, data } = await listReachable();

			expect(count).toBe(0);
			expect(data).toEqual([]);
		});

		it('excludes a published agent in another project', async () => {
			const otherProject = await createTeamProject();
			await createPublishedAgent([chatChannel], { projectId: otherProject.id });

			const { count, data } = await listReachable();

			expect(count).toBe(0);
			expect(data).toEqual([]);
		});

		it('excludes a telegram allowlist entry that happens to equal the channel type', async () => {
			// Publish snapshots only the chat entries today, so this shape cannot
			// occur yet. It pins the predicate on the entry's `type` regardless:
			// the value sits in `settings`, where a text match would still hit it.
			await createPublishedAgent([
				{
					type: 'telegram',
					credentialId: 'cred-1',
					settings: { accessMode: 'private', allowedUsers: [N8N_CHAT_INTEGRATION_TYPE] },
				},
			]);

			const { count, data } = await listReachable();

			expect(count).toBe(0);
			expect(data).toEqual([]);
		});

		it('applies the strict complement when false', async () => {
			const reachable = await createPublishedAgent([chatChannel]);
			const publishedWithout = await createPublishedAgent([]);
			const unpublished = await createAgent({ activeVersionId: null });

			const { count, data } = await listReachable(false);

			expect(count).toBe(2);
			expect(data.map((a) => a.id).sort()).toEqual([publishedWithout.id, unpublished.id].sort());
			expect(data.map((a) => a.id)).not.toContain(reachable.id);
		});

		it('agrees with isN8nChatPublished, the gate the production chat route uses', async () => {
			// The list decides what a user is offered and `isN8nChatPublished` decides
			// whether the run is allowed. If they ever disagree the page offers an
			// agent whose first message is refused, so pin them to each other.
			const reachable = await createPublishedAgent([chatChannel]);
			const draftOnly = await createPublishedAgent([], { integrations: [chatChannel] });
			const snapshotOnly = await createPublishedAgent([chatChannel], { integrations: [] });
			const unpublished = await createAgent({ integrations: [chatChannel], activeVersionId: null });

			const listed = new Set((await listReachable()).data.map((agent) => agent.id));

			for (const agent of [reachable, draftOnly, snapshotOnly, unpublished]) {
				expect({
					id: agent.id,
					listed: listed.has(agent.id),
				}).toEqual({
					id: agent.id,
					listed: await agentRepo.isN8nChatPublished(agent.id, projectId),
				});
			}
		});

		it('keeps count and offset/limit pagination correct with the filter applied', async () => {
			const agents: Agent[] = [];
			for (let i = 0; i < 3; i++) {
				agents.push(await createPublishedAgent([chatChannel]));
			}
			await createPublishedAgent([]);

			const page = await agentRepo.findByProjectIdsPaginated([projectId], {
				offset: 1,
				limit: 1,
				sortBy: 'name:asc',
				filter: { availableInChat: true },
			});

			expect(page.count).toBe(agents.length);
			expect(page.data).toHaveLength(1);
		});
	});

	describe('runtime revision', () => {
		it('advances the revision and keeps updatedAt', async () => {
			const agent = await createAgent();
			const before = await agentRepo.findOneByOrFail({ id: agent.id });

			await agentRepo.bumpRuntimeRevision(agent.id);
			await agentRepo.bumpRuntimeRevision(agent.id);

			expect(await agentRepo.findRuntimeRevision(agent.id)).toBe(before.runtimeRevision + 2);
			const after = await agentRepo.findOneByOrFail({ id: agent.id });
			expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
		});

		it('returns null for an agent that does not exist', async () => {
			expect(await agentRepo.findRuntimeRevision(uuid())).toBeNull();
		});
	});

	describe('findChatReachableIds', () => {
		const chatChannel: AgentIntegrationConfig = {
			type: N8N_CHAT_INTEGRATION_TYPE,
			credentialId: '',
		};

		/** Publishes `snapshotIntegrations`, while the draft column keeps `overrides`. */
		async function createPublishedAgent(
			snapshotIntegrations: AgentIntegrationConfig[],
			overrides: AgentFixtureOverrides = {},
		): Promise<Agent> {
			const versionId = uuid();
			const agent = await createAgent(overrides);
			await Container.get(DataSource)
				.getRepository(AgentHistory)
				.save({
					versionId,
					agentId: agent.id,
					author: 'test',
					schema: {
						name: 'Published',
						model: 'm',
						instructions: 'i',
						integrations: snapshotIntegrations,
					},
					tools: null,
				});
			await agentRepo.update({ id: agent.id }, { activeVersionId: versionId });
			return (await agentRepo.findById(agent.id)) as Agent;
		}

		it('includes an agent whose published config carries the channel', async () => {
			const agent = await createPublishedAgent([chatChannel]);

			const ids = await agentRepo.findChatReachableIds([projectId]);

			expect(ids).toEqual([agent.id]);
		});

		it('excludes an unpublished agent', async () => {
			await createAgent({
				integrations: [chatChannel] as unknown as Agent['integrations'],
				activeVersionId: null,
			});

			await expect(agentRepo.findChatReachableIds([projectId])).resolves.toEqual([]);
		});

		it('excludes an agent whose published config dropped the channel', async () => {
			await createPublishedAgent([]);

			await expect(agentRepo.findChatReachableIds([projectId])).resolves.toEqual([]);
		});

		it('excludes a published agent in another project', async () => {
			const otherProject = await createTeamProject();
			await createPublishedAgent([chatChannel], { projectId: otherProject.id });

			await expect(agentRepo.findChatReachableIds([projectId])).resolves.toEqual([]);
		});

		it('ignores the project filter for a global scope (projectIds: null)', async () => {
			const otherProject = await createTeamProject();
			const inProject = await createPublishedAgent([chatChannel]);
			const inOtherProject = await createPublishedAgent([chatChannel], {
				projectId: otherProject.id,
			});

			const ids = await agentRepo.findChatReachableIds(null);

			expect(ids.sort()).toEqual([inProject.id, inOtherProject.id].sort());
		});

		it('returns no ids without a query when the project scope is empty', async () => {
			await createPublishedAgent([chatChannel]);

			await expect(agentRepo.findChatReachableIds([])).resolves.toEqual([]);
		});
	});

	describe('findByProjectIdsPaginated - usage sort', () => {
		async function listByUsage(usageCounts?: Map<string, number>) {
			return await agentRepo.findByProjectIdsPaginated(
				[projectId],
				{ offset: 0, limit: 10, sortBy: 'usage:desc' },
				{ usageCounts },
			);
		}

		it('falls back to createdAt desc without usage counts', async () => {
			const older = await createAgent({
				name: 'Older',
				createdAt: new Date('2024-01-01T00:00:00Z'),
			});
			const newer = await createAgent({
				name: 'Newer',
				createdAt: new Date('2024-02-01T00:00:00Z'),
			});

			const { data, count } = await listByUsage();

			expect(data.map((agent) => agent.id)).toEqual([newer.id, older.id]);
			expect(count).toBe(2);
		});

		it('ranks agents by usage count, usage above none', async () => {
			const unused = await createAgent({ name: 'Unused' });
			const lightlyUsed = await createAgent({ name: 'Lightly used' });
			const heavilyUsed = await createAgent({ name: 'Heavily used' });

			const { data, count } = await listByUsage(
				new Map([
					[heavilyUsed.id, 2],
					[lightlyUsed.id, 1],
				]),
			);

			expect(data.map((agent) => agent.id)).toEqual([heavilyUsed.id, lightlyUsed.id, unused.id]);
			expect(count).toBe(3);
		});
	});
});
