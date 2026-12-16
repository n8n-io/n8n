import type { FolderService } from '@/services/folder.service';
import type { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
import type { AgentServiceAccountService } from '@/modules/agents/agent-service-account.service';
import type { AgentApprovalCleanupService } from '@/modules/agents/approval/agent-approval-cleanup.service';
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- async mock stubs, unbound-method references and short `cb` names are acceptable test idioms */

import {
	DEFAULT_AGENT_PERSONALISATION,
	N8N_CHAT_INTEGRATION_TYPE,
	type AgentSkillVersionInfo,
	type ListAgentsOptions,
} from '@n8n/api-types';
import type { LicenseState } from '@n8n/backend-common';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { AgentConfigPreparationService } from '../agent-config-preparation.service';
import { AgentModificationTelemetryService } from '../agent-modification-telemetry.service';
import { AgentSaveCompletionService } from '../agent-save-completion.service';
import type { AgentSetupCompletionService } from '../agent-setup-completion.service';
import type { AgentSkillVersionTelemetryService } from '../agent-skill-version-telemetry.service';
import type { AgentUpdateBroadcaster } from '../agent-update-broadcaster';
import type { NodeToolAiGatewayService } from '../json-config/node-tool-ai-gateway.service';
import type {
	CredentialsFinderService,
	EventService,
	ProjectScopeService,
	TelemetryProxy,
} from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import {
	GLOBAL_MEMBER_ROLE,
	type Folder,
	type Project,
	type ProjectRelationRepository,
	type TagEntity,
	type TransactionRunner,
	type CredentialsRepository,
	type User,
	type WorkflowRepository,
	type ProjectRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import { QueryFailedError } from '@n8n/typeorm';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';
import type { AgentsSettingsService } from '../agents-settings.service';

import { ConflictError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';

import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import type { AgentKnowledgeService } from '../agent-knowledge.service';
import type { AgentExecutionService } from '../agent-execution.service';
import type { AgentRuntimeCacheService } from '../agent-runtime-cache.service';
import { AgentTaskService } from '../agent-task.service';
import type { AgentTestChatService } from '../agent-test-chat.service';
import { AgentsService } from '../agents.service';
import type { AgentTask } from '../entities/agent-task.entity';
import type { Agent, ProjectAgent } from '../entities/agent.entity';
import {
	ChatIntegrationRegistry,
	type AgentChatIntegration,
} from '../integrations/agent-chat-integration';
import { ChatIntegrationService } from '../integrations/chat-integration.service';
import type { N8nChatFlagService } from '../integrations/platforms/n8n-chat/n8n-chat-flag.service';
import type { AgentTaskRepository } from '../repositories/agent-task.repository';
import type { AgentRepository } from '../repositories/agent.repository';
import type { SubAgentCleanupService } from '../sub-agents/sub-agent-cleanup.service';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { TagService } from '@/services/tag.service';
import type { AgentPolicyService } from '../agent-policy.service';
import { createAgentSkillRefsService } from './test-utils/stored-agent-config';

const agentId = vi.hoisted(() => 'agent-1');

vi.mock('@n8n/utils/generate-nano-id', () => ({
	generateNanoId: () => agentId,
}));
const user = mock<User>({ id: 'user-1' });
const actor = { kind: 'user', user } as const;
const projectId = 'project-1';

/** Mirror `Repository.create`: the returned entity holds the fields that `create` got. */
function mockCreateReturning(agentRepository: MockProxy<AgentRepository>, entity: Agent) {
	agentRepository.create.mockImplementation(((fields: Partial<Agent>) =>
		Object.assign(entity, fields)) as never);
}

function makeAgent(overrides: Partial<ProjectAgent> = {}): ProjectAgent {
	return {
		id: agentId,
		name: 'Agent',
		projectId,
		versionId: 'version-1',
		schema: null,
		activeVersionId: null,
		activeVersion: null,
		integrations: [],
		tools: {},
		skills: {},
		updatedAt: new Date('2025-01-01T00:00:00Z'),
		...overrides,
	} as unknown as ProjectAgent;
}

function makeService() {
	const skillRefs = createAgentSkillRefsService();
	const agentRepository = mock<AgentRepository>();
	const projectRelationRepository = mock<ProjectRelationRepository>();
	const projectRepository = mock<ProjectRepository>();
	const agentKnowledgeService = mock<AgentKnowledgeService>();
	const runtimeCacheService = mock<AgentRuntimeCacheService>();
	const testChatService = mock<AgentTestChatService>();
	const agentTaskService = mock<AgentTaskService>();
	const agentTaskRepository = mock<AgentTaskRepository>();
	const chatIntegrationService = mock<ChatIntegrationService>();
	const subAgentCleanupService = mock<SubAgentCleanupService>();
	const eventService = mock<EventService>();
	const agentExecutionService = mock<AgentExecutionService>();
	const credentialsService = mock<CredentialsService>();
	const projectScopeService = mock<ProjectScopeService>();
	projectScopeService.getMemberProjectIds.mockResolvedValue([]);
	const agentsSettingsService = mock<AgentsSettingsService>();
	const agentPolicyService = mock<AgentPolicyService>();
	const workflowRepository = mock<WorkflowRepository>();
	workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
	agentTaskRepository.findByAgentId.mockResolvedValue([]);
	const telemetry = mock<TelemetryProxy>();
	const skillVersionTelemetry = mock<AgentSkillVersionTelemetryService>();
	const broadcaster = mock<AgentUpdateBroadcaster>();
	const saveCompletion = new AgentSaveCompletionService(
		eventService,
		broadcaster,
		new AgentModificationTelemetryService(
			telemetry,
			mock<InstanceSettings>(),
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			eventService,
			// EOF Experiment cleanup
			mock<CredentialsRepository>(),
		),
		skillVersionTelemetry,
	);
	const setupCompletion = mock<AgentSetupCompletionService>();
	const n8nChatFlag = mock<N8nChatFlagService>();
	n8nChatFlag.isAddedToNewAgentsFor.mockResolvedValue(false);
	setupCompletion.recordIfSetupComplete.mockResolvedValue(null);
	const credentialsFinderService = mock<CredentialsFinderService>();
	credentialsFinderService.findCredentialForUser.mockImplementation(
		async (id) => ({ id, isGlobal: false, isResolvable: false }) as never,
	);
	const configPreparation = new AgentConfigPreparationService(
		credentialsService,
		workflowRepository,
		mock<NodeToolAiGatewayService>(),
		agentRepository,
		agentTaskRepository,
		skillRefs,
		agentPolicyService,
		credentialsFinderService,
	);

	agentsSettingsService.getEnabled.mockResolvedValue(true);
	agentRepository.findByIdsAndProjectId.mockResolvedValue([]);
	agentTaskService.requestReconcile.mockResolvedValue();
	chatIntegrationService.disconnectChannel.mockResolvedValue();
	testChatService.clearAllTestChatMessages.mockResolvedValue();
	subAgentCleanupService.removeSubAgentFromParents.mockResolvedValue();
	// `createAgentCredentialProvider` builds the provider with `new`, so the
	// service awaits the real provider's `list()`, which in turn calls this.
	// Default to "no accessible credentials" so sanitization blanks everything.
	credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
	Container.set(AgentTaskService, agentTaskService);
	Container.set(ChatIntegrationService, chatIntegrationService);
	const chatIntegrationRegistry = mock<ChatIntegrationRegistry>();
	Container.set(ChatIntegrationRegistry, chatIntegrationRegistry);

	const transactionRunner = mock<TransactionRunner>();
	transactionRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	const tagService = mock<TagService>();
	tagService.sortByRequestOrder.mockImplementation(
		(tags: TagEntity[], { requestOrder }: { requestOrder: string[] }) =>
			requestOrder.map((tagId) => tags.find((tag) => tag.id === tagId)) as TagEntity[],
	);

	const agentServiceAccount = mock<AgentServiceAccountService>();
	const approvalCleanup = mock<AgentApprovalCleanupService>();
	const folderService = mock<FolderService>();
	const licenseState = mock<LicenseState>();
	licenseState.isFoldersLicensed.mockReturnValue(true);
	// Like the real service: the cleanup runs after the work of the account moved, then the agent row goes.
	agentServiceAccount.deleteForAgent.mockImplementation(
		async (agent, _actor, _transferId, _ctx, cleanUp) => {
			await cleanUp();
			if (agent.projectId) {
				await agentRepository.removeAfterApprovalCleanup(agent.id, agent.projectId, {});
			} else {
				await agentRepository.deleteById(agent.id, {});
			}
		},
	);
	const logger = mockLogger();
	const service = new AgentsService(
		logger,
		agentRepository,
		projectRelationRepository,
		projectRepository,
		mock<AgentChatAttachmentService>(),
		agentKnowledgeService,
		runtimeCacheService,
		testChatService,
		agentTaskRepository,
		subAgentCleanupService,
		eventService,
		agentExecutionService,
		credentialsService,
		projectScopeService,
		agentsSettingsService,
		agentPolicyService,
		skillRefs,
		transactionRunner,
		configPreparation,
		saveCompletion,
		setupCompletion,
		n8nChatFlag,
		mock<AgentDefinitionService>(),
		approvalCleanup,
		tagService,
		folderService,
		licenseState,
		agentServiceAccount,
		skillVersionTelemetry,
	);

	return {
		service,
		logger,
		folderService,
		licenseState,
		n8nChatFlag,
		telemetry,
		setupCompletion,
		transactionRunner,
		skillRefs,
		skillVersionTelemetry,
		agentPolicyService,
		agentRepository,
		projectRelationRepository,
		projectRepository,
		agentKnowledgeService,
		runtimeCacheService,
		testChatService,
		agentTaskService,
		agentTaskRepository,
		chatIntegrationService,
		chatIntegrationRegistry,
		subAgentCleanupService,
		eventService,
		agentExecutionService,
		credentialsService,
		credentialsFinderService,
		projectScopeService,
		agentsSettingsService,
		tagService,
		agentServiceAccount,
		approvalCleanup,
	};
}

describe('AgentsService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		Container.reset();
	});

	describe('resolveOwningProjectId', () => {
		it('falls back to the personal project when no projectId is given', async () => {
			const { service, projectRepository } = makeService();
			projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue({
				id: 'personal-project',
			} as never);

			await expect(service.resolveOwningProjectId(user)).resolves.toBe('personal-project');
			expect(projectRepository.getPersonalProjectForUserOrFail).toHaveBeenCalledWith(user.id);
		});

		it('returns an existing project the user may create agents in', async () => {
			const { service, projectRepository, projectScopeService } = makeService();
			projectRepository.exists.mockResolvedValue(true);
			projectScopeService.hasScopes.mockResolvedValue(true);

			await expect(service.resolveOwningProjectId(user, projectId)).resolves.toBe(projectId);
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, projectId, ['agent:create']);
		});

		it('rejects a project that does not exist', async () => {
			const { service, projectRepository } = makeService();
			projectRepository.exists.mockResolvedValue(false);

			await expect(service.resolveOwningProjectId(user, 'missing-project')).rejects.toThrow(
				NotFoundError,
			);
		});

		it('rejects a project the user lacks agent:create on', async () => {
			const { service, projectRepository, projectScopeService } = makeService();
			projectRepository.exists.mockResolvedValue(true);
			projectScopeService.hasScopes.mockResolvedValue(false);

			await expect(service.resolveOwningProjectId(user, projectId)).rejects.toThrow(ForbiddenError);
		});
	});

	it('lists the Agent summaries of a workflow folder, which can also hold agents', async () => {
		const { service, folderService, agentRepository } = makeService();
		folderService.getFoldersByIds.mockResolvedValue([
			mock<Folder>({ resourceType: 'workflow', homeProject: { id: projectId } }),
		]);
		agentRepository.findSummariesByProjectIds.mockResolvedValue([]);

		await service.findSummariesInProjects([projectId], { parentFolderId: 'folder-1' });

		expect(agentRepository.findSummariesByProjectIds).toHaveBeenCalled();
	});

	it('reports a folder of another project as not found when listing Agent summaries', async () => {
		const { service, folderService, agentRepository } = makeService();
		folderService.getFoldersByIds.mockResolvedValue([
			mock<Folder>({ resourceType: 'agent', homeProject: { id: 'other-project' } }),
		]);

		await expect(
			service.findSummariesInProjects([projectId], { parentFolderId: 'folder-1' }),
		).rejects.toThrow(NotFoundError);

		expect(agentRepository.findSummariesByProjectIds).not.toHaveBeenCalled();
	});

	describe('folder license', () => {
		it('rejects creation in a folder without a folder license', async () => {
			const { service, agentRepository, folderService, licenseState } = makeService();
			licenseState.isFoldersLicensed.mockReturnValue(false);

			await expect(
				service.create(projectId, 'Support Agent', { actor, parentFolderId: 'folder-1' }),
			).rejects.toThrow(ForbiddenError);

			expect(folderService.validateDestination).not.toHaveBeenCalled();
			expect(agentRepository.create).not.toHaveBeenCalled();
		});

		it.each([undefined, null])(
			'allows root creation with folder membership %s',
			async (parentFolderId) => {
				const { service, agentRepository, licenseState } = makeService();
				licenseState.isFoldersLicensed.mockReturnValue(false);
				mockCreateReturning(agentRepository, makeAgent());

				const result = await service.create(projectId, 'Support Agent', { actor, parentFolderId });

				expect(result.parentFolderId).toBeNull();
			},
		);

		it('validates the destination before licensed folder creation', async () => {
			const { service, agentRepository, folderService } = makeService();
			mockCreateReturning(agentRepository, makeAgent());

			await service.create(projectId, 'Support Agent', { actor, parentFolderId: 'folder-1' });

			// A workflow folder can also hold agents, so any folder type is a valid destination.
			expect(folderService.validateDestination).toHaveBeenCalledWith('folder-1', projectId);
		});

		it.each([
			{ source: null, destination: 'folder-1' },
			{ source: 'folder-1', destination: null },
			{ source: 'folder-1', destination: 'folder-2' },
		])(
			'rejects a move from $source to $destination without a folder license',
			async ({ source, destination }) => {
				const { service, agentRepository, folderService, licenseState } = makeService();
				licenseState.isFoldersLicensed.mockReturnValue(false);
				agentRepository.findByIdAndProjectId.mockResolvedValue(
					makeAgent({ parentFolderId: source }),
				);

				await expect(service.move(agentId, projectId, destination)).rejects.toThrow(ForbiddenError);

				expect(folderService.validateDestination).not.toHaveBeenCalled();
				expect(agentRepository.moveToFolder).not.toHaveBeenCalled();
			},
		);

		it('allows root-only import placement without a folder license', async () => {
			const { service, agentRepository, licenseState } = makeService();
			licenseState.isFoldersLicensed.mockReturnValue(false);
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ parentFolderId: null }));
			agentRepository.moveToFolder.mockResolvedValue(true);

			await expect(service.move(agentId, projectId, null)).resolves.toBe(true);

			expect(agentRepository.moveToFolder).toHaveBeenCalledWith(agentId, projectId, null);
		});

		it('does not move an Agent outside the requested project', async () => {
			const { service, agentRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(null);

			await expect(service.move(agentId, projectId, 'folder-1')).resolves.toBe(false);

			expect(agentRepository.findByIdAndProjectId).toHaveBeenCalledWith(agentId, projectId);
			expect(agentRepository.moveToFolder).not.toHaveBeenCalled();
		});
	});

	it.each([
		['user', undefined, TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT, '4'],
		['user', 'openai/gpt-5-mini', TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT, '4'],
		['builder', undefined, TELEMETRY_EVENT.AGENTS.BUILDER_CREATED_AGENT, '4'],
		['builder', 'openai/gpt-5-mini', TELEMETRY_EVENT.AGENTS.BUILDER_CREATED_AGENT, '4'],
		['mcp', undefined, TELEMETRY_EVENT.AGENTS.MCP_CREATED_AGENT, '3'],
		['mcp', 'openai/gpt-5-mini', TELEMETRY_EVENT.AGENTS.MCP_CREATED_AGENT, '3'],
	] as const)(
		'reports a committed %s creation with model %s',
		async (createdBy, model, entry, version) => {
			const { service, agentRepository, telemetry, transactionRunner } = makeService();
			mockCreateReturning(agentRepository, makeAgent());
			transactionRunner.run.mockImplementation(async (ctx, write) => {
				const result = await write(ctx);
				expect(telemetry.track).not.toHaveBeenCalled();
				return result;
			});

			const result = await service.createOrAdopt(projectId, 'Support Agent', {
				actor,
				user,
				createdBy,
				...(model ? { defaultModel: { model, credential: '' } } : {}),
			});

			expect(result.adopted).toBe(false);
			expect(result.config?.model).toBe(model ?? '');
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				entry,
				expect.objectContaining({
					agent_id: agentId,
					project_id: projectId,
					user_id: user.id,
					event_version: version,
				}),
			);
			expect(telemetry.track.mock.calls[0]?.[1]).not.toHaveProperty('changed_settings');
		},
	);

	describe('default n8n Chat channel', () => {
		it('adds n8n Chat to a new agent when the creator has the flag', async () => {
			const { service, agentRepository, n8nChatFlag } = makeService();
			n8nChatFlag.isAddedToNewAgentsFor.mockResolvedValue(true);
			mockCreateReturning(agentRepository, makeAgent());

			const { agent } = await service.createOrAdopt(projectId, 'Support Agent', {
				actor,
				user,
				createdBy: 'user',
			});

			expect(n8nChatFlag.isAddedToNewAgentsFor).toHaveBeenCalledWith(user);
			expect(agent.integrations).toEqual([{ type: N8N_CHAT_INTEGRATION_TYPE, credentialId: '' }]);
		});

		it('keeps n8n Chat when the create also carries an initial config', async () => {
			const { service, agentRepository, n8nChatFlag } = makeService();
			n8nChatFlag.isAddedToNewAgentsFor.mockResolvedValue(true);
			mockCreateReturning(agentRepository, makeAgent());

			const { agent } = await service.createOrAdopt(projectId, 'Support Agent', {
				actor,
				user,
				createdBy: 'mcp',
				config: { instructions: 'Help users' },
			});

			expect(agent.integrations).toEqual([{ type: N8N_CHAT_INTEGRATION_TYPE, credentialId: '' }]);
		});

		it('adds no channel when the creator does not have the flag', async () => {
			const { service, agentRepository } = makeService();
			mockCreateReturning(agentRepository, makeAgent());

			const { agent } = await service.createOrAdopt(projectId, 'Support Agent', {
				actor,
				user,
				createdBy: 'user',
			});

			expect(agent.integrations).toEqual([]);
		});

		it('adds no channel to a create without a user', async () => {
			const { service, agentRepository, n8nChatFlag } = makeService();
			n8nChatFlag.isAddedToNewAgentsFor.mockResolvedValue(true);
			mockCreateReturning(agentRepository, makeAgent());

			const { agent } = await service.createOrAdopt(projectId, 'Support Agent', { actor });

			expect(n8nChatFlag.isAddedToNewAgentsFor).not.toHaveBeenCalled();
			expect(agent.integrations).toEqual([]);
		});
	});

	describe('agent tags', () => {
		it('writes the requested tag mappings inside the creation transaction and carries them on the agent', async () => {
			const { service, agentRepository, tagService, transactionRunner } = makeService();
			mockCreateReturning(agentRepository, makeAgent());
			const ctx = {} as never;
			transactionRunner.run.mockImplementation(async (_ctx, write) => await write(ctx));
			const tags = [mock<TagEntity>({ id: 'tag-1', name: 'One' })];
			tagService.getByIds.mockResolvedValue(tags);

			const { agent } = await service.createOrAdopt(projectId, 'Support Agent', {
				actor,
				user,
				createdBy: 'user',
				tagIds: ['tag-1'],
			});

			expect(agentRepository.overwriteTagMappings).toHaveBeenCalledWith(agentId, ['tag-1'], ctx);
			expect(tagService.getByIds).toHaveBeenCalledWith(['tag-1']);
			expect(agent.tags).toEqual(tags);
		});

		it('rejects a create with unknown tag ids before the agent is created', async () => {
			const { service, agentRepository, tagService } = makeService();
			mockCreateReturning(agentRepository, makeAgent());
			tagService.getByIds.mockResolvedValue([]);

			await expect(
				service.createOrAdopt(projectId, 'Support Agent', {
					actor,
					tagIds: ['missing-tag'],
				}),
			).rejects.toThrow('Some tags not found');

			expect(agentRepository.insertNew).not.toHaveBeenCalled();
		});

		describe('updateAgentTags', () => {
			it('overwrites the mappings and returns the tags in request order', async () => {
				const { service, agentRepository, tagService } = makeService();
				agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
				const tags = [
					mock<TagEntity>({ id: 'tag-2', name: 'Two' }),
					mock<TagEntity>({ id: 'tag-1', name: 'One' }),
				];
				tagService.getByIds.mockResolvedValue(tags);

				const result = await service.updateAgentTags(agentId, projectId, ['tag-2', 'tag-1']);

				expect(agentRepository.overwriteTagMappings).toHaveBeenCalledWith(agentId, [
					'tag-2',
					'tag-1',
				]);
				expect(result.map((tag) => tag.id)).toEqual(['tag-2', 'tag-1']);
			});

			it('dedupes repeated ids before validating them', async () => {
				const { service, agentRepository, tagService } = makeService();
				agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
				const tags = [mock<TagEntity>({ id: 'tag-1', name: 'One' })];
				tagService.getByIds.mockResolvedValue(tags);

				await service.updateAgentTags(agentId, projectId, ['tag-1', 'tag-1']);

				expect(tagService.getByIds).toHaveBeenCalledWith(['tag-1']);
				expect(agentRepository.overwriteTagMappings).toHaveBeenCalledWith(agentId, ['tag-1']);
			});

			it('clears the mappings when the list is empty', async () => {
				const { service, agentRepository } = makeService();
				agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

				await expect(service.updateAgentTags(agentId, projectId, [])).resolves.toEqual([]);
				expect(agentRepository.overwriteTagMappings).toHaveBeenCalledWith(agentId, []);
			});

			it('throws when a tag id does not exist', async () => {
				const { service, agentRepository, tagService } = makeService();
				agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
				tagService.getByIds.mockResolvedValue([mock<TagEntity>({ id: 'tag-1' })]);

				await expect(
					service.updateAgentTags(agentId, projectId, ['tag-1', 'missing']),
				).rejects.toThrow('Some tags not found');
				expect(agentRepository.overwriteTagMappings).not.toHaveBeenCalled();
			});

			it('throws when the agent is not in the project', async () => {
				const { service, agentRepository } = makeService();
				agentRepository.findByIdAndProjectId.mockResolvedValue(null);

				await expect(service.updateAgentTags(agentId, 'other-project', ['tag-1'])).rejects.toThrow(
					`Agent "${agentId}" not found`,
				);
			});

			it('validates without writing when validateAgentTags is used alone', async () => {
				const { service, agentRepository, tagService } = makeService();
				agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
				const tags = [mock<TagEntity>({ id: 'tag-1', name: 'One' })];
				tagService.getByIds.mockResolvedValue(tags);

				await expect(service.validateAgentTags(agentId, projectId, ['tag-1'])).resolves.toEqual(
					tags,
				);
				expect(agentRepository.overwriteTagMappings).not.toHaveBeenCalled();
			});
		});
	});

	it('saves the prepared initial configuration and reports the stored profile', async () => {
		const { service, agentRepository, telemetry, setupCompletion } = makeService();
		const saved = makeAgent();
		mockCreateReturning(agentRepository, saved);
		const emitSetupCompleted = vi.fn();
		setupCompletion.recordIfSetupComplete.mockResolvedValue(emitSetupCompleted);
		const result = await service.createOrAdopt(projectId, 'Support Agent', {
			actor,
			user,
			createdBy: 'user',
			defaultModel: { model: 'anthropic/default', credential: '' },
			config: {
				model: 'openai/gpt-5-mini',
				instructions: 'Help users',
				credential: 'inaccessible',
			},
		});

		expect(saved.schema).toMatchObject({
			model: 'openai/gpt-5-mini',
			instructions: 'Help users',
			credential: '',
		});
		expect(result.config).toMatchObject(saved.schema!);
		expect(result.configHash).toMatch(/^[a-f0-9]{64}$/);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
			expect.objectContaining({ model: 'openai/gpt-5-mini' }),
		);
		expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		expect(setupCompletion.recordIfSetupComplete).toHaveBeenCalledWith(
			saved,
			[],
			projectId,
			expect.anything(),
			user,
		);
		expect(emitSetupCompleted).toHaveBeenCalledOnce();
	});

	it('records explicit skill version changes and forwards draft pin state when creating with config', async () => {
		const pinV1 = '11111111-1111-4111-8111-111111111111';
		const draftPinState = {
			draft_skill_count: 2,
			draft_pinned_skill_count: 1,
			draft_outdated_pinned_skill_count: 1,
		};
		const { service, agentRepository, skillVersionTelemetry, telemetry } = makeService();
		mockCreateReturning(agentRepository, makeAgent());
		skillVersionTelemetry.recordVersionChanges.mockResolvedValueOnce(draftPinState);

		await service.createOrAdopt(projectId, 'Support Agent', {
			actor,
			user,
			createdBy: 'mcp',
			config: {
				model: 'openai/gpt-5-mini',
				instructions: 'Help users',
				skills: [
					{ type: 'skill', id: 'skill-pinned', versionId: pinV1 },
					{ type: 'skill', id: 'skill-latest' },
				],
			},
		});

		expect(skillVersionTelemetry.recordVersionChanges).toHaveBeenCalledWith({
			agentId,
			projectId,
			userId: user.id,
			surface: 'mcp',
			origin: 'explicit',
			previousSkillRefs: [],
			nextSkillRefs: [
				{ type: 'skill', id: 'skill-pinned', versionId: pinV1 },
				{ type: 'skill', id: 'skill-latest' },
			],
		});
		expect(skillVersionTelemetry.collectDraftSkillPinState).not.toHaveBeenCalled();
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.MCP_CREATED_AGENT,
			expect.objectContaining(draftPinState),
		);
	});

	it('does not record explicit skill version changes when creating without an initial config', async () => {
		const pinV1 = '11111111-1111-4111-8111-111111111111';
		const { service, agentRepository, skillVersionTelemetry } = makeService();
		mockCreateReturning(agentRepository, makeAgent());

		await service.createOrAdopt(projectId, 'Copied Agent', {
			actor,
			user,
			createdBy: 'user',
			schema: {
				name: 'Copied Agent',
				model: 'openai/gpt-5-mini',
				instructions: 'Help users',
				skills: [{ type: 'skill', id: 'skill-pinned', versionId: pinV1 }],
			},
		});

		expect(skillVersionTelemetry.recordVersionChanges).not.toHaveBeenCalled();
		expect(skillVersionTelemetry.collectDraftSkillPinState).toHaveBeenCalledWith([
			{ type: 'skill', id: 'skill-pinned', versionId: pinV1 },
		]);
	});

	it('rejects invalid initial configuration before inserting an Agent', async () => {
		const { service, agentRepository, telemetry } = makeService();
		mockCreateReturning(agentRepository, makeAgent());
		await expect(
			service.create(projectId, 'Support Agent', {
				actor,
				user,
				createdBy: 'user',
				config: { model: null },
			}),
		).rejects.toThrow('Invalid agent config');
		expect(agentRepository.insertNew).not.toHaveBeenCalled();
		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('does not report creation when the skill-reference write fails', async () => {
		const { service, agentRepository, skillRefs, telemetry } = makeService();
		mockCreateReturning(agentRepository, makeAgent());
		skillRefs.replaceDraftRefs.mockRejectedValue(new Error('Skill write failed'));
		await expect(
			service.create(projectId, 'Support Agent', {
				actor,
				user,
				createdBy: 'user',
				config: { instructions: 'Help users' },
			}),
		).rejects.toThrow('Skill write failed');
		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('creates a draft agent without a default model or credential', async () => {
		const { service, agentRepository, skillRefs } = makeService();
		const saved = makeAgent();

		mockCreateReturning(agentRepository, saved);

		await expect(service.create(projectId, 'Support Agent', { actor })).resolves.toBe(saved);
		expect(agentRepository.create).toHaveBeenCalledWith({
			id: agentId,
			name: 'Support Agent',
			projectId,
			parentFolderId: null,
			schema: {
				name: 'Support Agent',
				model: '',
				instructions: '',
				tools: [],
				// A renderable icon name, not an emoji: the builder copies the idiom
				// it reads, and the icon tile can only render registered icon names.
				personalisation: {
					icon: DEFAULT_AGENT_PERSONALISATION.icon,
					gradient: expect.objectContaining({ angle: expect.any(Number) }),
				},
			},
			versionId: expect.any(String),
			availableInMCP: false,
			collectTraces: false,
		});
		// The skill refs of the new draft go through the skill refs seam.
		expect(skillRefs.createDraftRefs).toHaveBeenCalledWith(saved, [], {}, null, expect.anything());
	});

	it('creates an agent with a resolved default model and credential', async () => {
		const { service, agentRepository } = makeService();
		const saved = makeAgent();
		mockCreateReturning(agentRepository, saved);

		await service.create(projectId, 'Support Agent', {
			actor,
			defaultModel: {
				model: 'openai/gpt-5-mini',
				credential: 'managed',
			},
		});

		const [entity] = agentRepository.create.mock.calls[0];
		expect(entity.schema).toMatchObject({
			name: 'Support Agent',
			model: 'openai/gpt-5-mini',
			credential: 'managed',
		});
	});

	it('splits a seeded config so integrations land on their own column', async () => {
		// `composeJsonConfig` reads integrations from the entity column, so leaving
		// them inside `schema` loses every trigger on the next read — an eval seed
		// would restore an agent whose integrations silently vanished.
		const { service, agentRepository } = makeService();
		const saved = makeAgent();
		mockCreateReturning(agentRepository, saved);
		const integrations = [{ type: 'slack' as const, credentialId: 'cred-slack-1' }];

		await service.create(projectId, 'Support Agent', {
			actor,
			schema: {
				name: 'Support Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Triage tickets.',
				integrations,
			},
		});

		const [entity] = agentRepository.create.mock.calls[0];
		expect(entity.integrations).toEqual(integrations);
		expect(entity.schema).not.toHaveProperty('integrations');
		expect(entity.schema).toMatchObject({ name: 'Support Agent', instructions: 'Triage tickets.' });
	});

	it('omits the integrations column when the seeded config declares none', async () => {
		const { service, agentRepository } = makeService();
		const saved = makeAgent();
		mockCreateReturning(agentRepository, saved);

		await service.create(projectId, 'Support Agent', {
			actor,
			schema: { name: 'Support Agent', model: '', instructions: '' },
		});

		const [entity] = agentRepository.create.mock.calls[0];
		expect(entity).not.toHaveProperty('integrations');
	});

	it('seeds custom tool bodies onto the entity when duplicating a configured agent', async () => {
		// Tool bodies live in their own JSON column keyed by id; the duplicate path
		// copies both the refs (inside `schema.tools`) and the bodies so the clone
		// is runnable without a follow-up write.
		const { service, agentRepository } = makeService();
		const saved = makeAgent();
		mockCreateReturning(agentRepository, saved);
		const tools = {
			refund_tool: { code: 'return 1', descriptor: { name: 'refund_tool' } },
		};

		await service.create(projectId, 'Support Agent', {
			actor,
			schema: {
				name: 'Support Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Triage refunds.',
				tools: [{ type: 'custom', id: 'refund_tool' }],
			},
			tools,
		});

		const [entity] = agentRepository.create.mock.calls[0];
		expect(entity.tools).toEqual(tools);
		expect(entity.schema).toMatchObject({
			tools: [{ type: 'custom', id: 'refund_tool' }],
		});
	});

	it('passes seeded skill bodies to the skill refs seam, not to the entity', async () => {
		const { service, agentRepository, skillRefs } = makeService();
		const saved = makeAgent();
		mockCreateReturning(agentRepository, saved);
		const skills = {
			skill_abc: { name: 'Triage', description: '', instructions: 'Sort tickets.' },
		};

		const skillCreator = mock<User>({ id: 'user-1' });

		await service.create(projectId, 'Support Agent', {
			actor,
			skillCreator,
			schema: {
				name: 'Support Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Triage tickets.',
				skills: [{ type: 'skill', id: 'skill_abc' }],
			},
			skills,
		});

		const [entity] = agentRepository.create.mock.calls[0];
		expect(entity).not.toHaveProperty('skills');
		expect(skillRefs.createDraftRefs).toHaveBeenCalledWith(
			saved,
			[{ type: 'skill', id: 'skill_abc' }],
			skills,
			skillCreator,
			expect.anything(),
		);
	});

	it('checks the workflow mentions of seeded skill bodies before the insert transaction', async () => {
		const { service, agentRepository, skillRefs, transactionRunner } = makeService();
		mockCreateReturning(agentRepository, makeAgent());
		const skills = {
			skill_abc: { name: 'Triage', description: '', instructions: 'Use [A](n8n://workflow/a).' },
		};
		const skillCreator = mock<User>({ id: 'user-1' });
		skillRefs.assertCanReadNewSkillMentions.mockRejectedValue(new UserError('No access'));

		await expect(
			service.create(projectId, 'Support Agent', {
				actor,
				skillCreator,
				schema: {
					name: 'Support Agent',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Triage tickets.',
					skills: [{ type: 'skill', id: 'skill_abc' }],
				},
				skills,
			}),
		).rejects.toThrow('No access');

		expect(skillRefs.assertCanReadNewSkillMentions).toHaveBeenCalledWith(
			[{ type: 'skill', id: 'skill_abc' }],
			skills,
			skillCreator,
		);
		expect(transactionRunner.run).not.toHaveBeenCalled();
	});

	it('stores the skill refs of a seeded config in order', async () => {
		const { service, agentRepository, skillRefs: refsService } = makeService();
		const saved = makeAgent();
		mockCreateReturning(agentRepository, saved);
		const skillRefs = [
			{ type: 'skill' as const, id: 'zeta' },
			{ type: 'skill' as const, id: 'alpha' },
			{ type: 'skill' as const, id: 'mid' },
		];
		// Refs to skills that are in the skills module stay, also without a user.
		const skill = { name: 'Skill', description: 'A skill', instructions: 'Do it.' };
		refsService.bodies = { zeta: skill, alpha: skill, mid: skill };

		await service.create(projectId, 'Support Agent', {
			actor,
			schema: {
				name: 'Support Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Triage tickets.',
				skills: skillRefs,
			},
		});

		const [entity] = agentRepository.create.mock.calls[0];
		expect(entity.schema).not.toHaveProperty('skills');
		await expect(refsService.refsForDraft(saved, {})).resolves.toEqual(skillRefs);
		// The insert and the skill refs write share one transaction.
		const [[, insertCtx]] = agentRepository.insertNew.mock.calls;
		const [[, , , , refsCtx]] = refsService.createDraftRefs.mock.calls;
		expect(refsCtx).toBe(insertCtx);
	});

	describe('duplicate path (user-driven create-with-schema)', () => {
		const user = { id: 'user-1' } as unknown as User;

		it('copies chat channels as drafts so the clone does not claim the source credential', async () => {
			// The credential-claim check ignores publish state, so a copy holding the
			// source's channel credentialId would block the original from republishing.
			// Drafts (credentialId '') are skipped by that check and show needs-setup.
			const { service, agentRepository } = makeService();
			const saved = makeAgent();
			mockCreateReturning(agentRepository, saved);

			await service.create(projectId, 'Support Agent', {
				actor,
				schema: {
					name: 'Support Agent',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Triage tickets.',
					integrations: [
						{ type: 'telegram', credentialId: 'cred-telegram-1' },
						{ type: 'slack', credentialId: 'cred-slack-1' },
					],
				},
				user,
			});

			const [entity] = agentRepository.create.mock.calls[0];
			expect(entity.integrations).toEqual([
				{ type: 'telegram', credentialId: '' },
				{ type: 'slack', credentialId: '' },
			]);
		});

		it('blanks inaccessible non-channel credentials and keeps accessible ones', async () => {
			const { service, agentRepository, credentialsService } = makeService();
			const saved = makeAgent();
			mockCreateReturning(agentRepository, saved);
			// The duplicating user can use cred-model-1 but not cred-model-2.
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'cred-model-1', name: 'OpenAI', type: 'openaiApi' } as never,
			]);

			await service.create(projectId, 'Support Agent', {
				actor,
				schema: {
					name: 'Support Agent',
					model: 'openai/gpt-5-mini',
					instructions: 'Triage tickets.',
					credential: 'cred-model-1',
					integrations: [{ type: 'telegram', credentialId: 'cred-telegram-1' }],
					memory: {
						enabled: true,
						storage: 'n8n',
						episodicMemory: {
							enabled: true,
							credential: 'cred-model-2',
						},
					},
				},
				user,
			});

			const [entity] = agentRepository.create.mock.calls[0];
			// `entity.schema` is typed nullable + a discriminated union on memory, so
			// read it back through a permissive shape for the assertions.
			const schema = entity.schema as unknown as {
				credential?: string;
				memory?: { episodicMemory?: { credential?: string } };
			};
			// Accessible model credential kept.
			expect(schema.credential).toBe('cred-model-1');
			// Inaccessible episodic-memory credential blanked.
			expect(schema.memory?.episodicMemory?.credential).toBe('');
			// Channels always drafted regardless of access.
			expect(entity.integrations).toEqual([{ type: 'telegram', credentialId: '' }]);
		});

		it('blanks a credential that the user can read but not use', async () => {
			const { service, agentRepository, credentialsService, credentialsFinderService } =
				makeService();
			mockCreateReturning(agentRepository, makeAgent());
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'cred-model-1', name: 'OpenAI', type: 'openaiApi' } as never,
				{ id: 'cred-mcp-1', name: 'Header', type: 'httpHeaderAuth' } as never,
			]);
			credentialsFinderService.findCredentialForUser.mockImplementation(
				async (id, _user, scopes) =>
					id === 'cred-mcp-1' && scopes.includes('credential:connect')
						? null
						: ({ id, isGlobal: false, isResolvable: false } as never),
			);

			await service.create(projectId, 'Support Agent', {
				actor,
				schema: {
					name: 'Support Agent',
					model: 'openai/gpt-5-mini',
					instructions: 'Triage tickets.',
					credential: 'cred-model-1',
					mcpServers: [
						{
							name: 'docs',
							url: 'https://mcp.example.test/mcp',
							transport: 'streamableHttp',
							authentication: 'headerAuth',
							credential: 'cred-mcp-1',
						},
					],
				},
				user: { ...user, role: GLOBAL_MEMBER_ROLE } as User,
			});

			const [entity] = agentRepository.create.mock.calls[0];
			const schema = entity.schema as unknown as {
				credential?: string;
				mcpServers?: Array<{ credential?: string }>;
			};
			expect(schema.credential).toBe('cred-model-1');
			expect(schema.mcpServers?.[0]?.credential).toBe('');
		});

		it('reports creation and indexes a duplicate', async () => {
			const { service, agentRepository, eventService, telemetry } = makeService();
			const saved = makeAgent();
			mockCreateReturning(agentRepository, saved);

			await service.create(projectId, 'Support Agent', {
				actor,
				schema: {
					name: 'Support Agent',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Triage tickets.',
				},
				user,
				createdBy: 'user',
			});

			expect(eventService.emit).toHaveBeenCalledWith('agent-saved', { agentId: saved.id });
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
				expect.objectContaining({ event_version: '4', model: 'anthropic/claude-sonnet-5-5' }),
			);
		});

		it('stays silent on an empty-draft create (no user) — no event', async () => {
			const { service, agentRepository, eventService } = makeService();
			const saved = makeAgent();
			mockCreateReturning(agentRepository, saved);

			await service.create(projectId, 'Support Agent', { actor });

			expect(eventService.emit).not.toHaveBeenCalledWith('agent-saved', expect.anything());
		});

		it('stays silent on eval seeding (schema but no user)', async () => {
			const { service, agentRepository, eventService, telemetry } = makeService();
			const saved = makeAgent();
			mockCreateReturning(agentRepository, saved);

			await service.create(projectId, 'Support Agent', {
				actor,
				schema: {
					name: 'Support Agent',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Triage tickets.',
					integrations: [{ type: 'slack', credentialId: 'cred-slack-1' }],
				},
			});

			// Eval seeding copies integrations verbatim and emits nothing.
			const [entity] = agentRepository.create.mock.calls[0];
			expect(entity.integrations).toEqual([{ type: 'slack', credentialId: 'cred-slack-1' }]);
			expect(eventService.emit).not.toHaveBeenCalledWith('agent-saved', expect.anything());
			expect(telemetry.track).not.toHaveBeenCalled();
		});
	});

	describe('policy', () => {
		const user = { id: 'user-1' } as unknown as User;

		const dateTimeTool = {
			type: 'node' as const,
			name: 'Current date',
			node: { nodeType: 'n8n-nodes-base.dateTime', nodeTypeVersion: 2, nodeParameters: {} },
		};

		it('polices the seeded node tools as a create, with no stored draft to grandfather', async () => {
			const { service, agentRepository, agentPolicyService } = makeService();
			const saved = makeAgent();
			mockCreateReturning(agentRepository, saved);

			await service.create(projectId, 'Support Agent', {
				actor,
				schema: { name: 'Support Agent', model: '', instructions: '', tools: [dateTimeTool] },
				user,
			});

			expect(agentPolicyService.enforceSave).toHaveBeenCalledWith(
				projectId,
				null,
				expect.objectContaining({ tools: [expect.objectContaining(dateTimeTool)] }),
				null,
				actor,
			);
		});

		it('saves nothing when a policy refuses the seeded config', async () => {
			const { service, agentRepository, agentPolicyService } = makeService();
			mockCreateReturning(agentRepository, makeAgent());
			agentPolicyService.enforceSave.mockRejectedValue(new Error('Blocked by policy'));

			await expect(
				service.create(projectId, 'Support Agent', {
					actor,
					schema: { name: 'Support Agent', model: '', instructions: '', tools: [dateTimeTool] },
				}),
			).rejects.toThrow('Blocked by policy');

			expect(agentRepository.insertNew).not.toHaveBeenCalled();
		});
	});

	describe('create with a client-minted id', () => {
		const mintedId = 'aBcDeFgHiJkLmNoP';
		const uniqueViolation = () =>
			new QueryFailedError(
				'insert',
				undefined,
				Object.assign(new Error('duplicate key'), { code: '23505' }),
			);

		it('persists the agent under the supplied id', async () => {
			const { service, agentRepository } = makeService();
			const saved = makeAgent({ id: mintedId });
			mockCreateReturning(agentRepository, saved);

			await service.create(projectId, 'Support Agent', { actor, id: mintedId });

			expect(agentRepository.create).toHaveBeenCalledWith(
				expect.objectContaining({ id: mintedId }),
			);
		});

		it('adopts a same-project agent when the adoption flag is set', async () => {
			const { service, agentRepository } = makeService();
			const raced = makeAgent({
				id: mintedId,
				schema: { name: 'Support Agent', model: '', instructions: '' },
				integrations: [],
			});
			mockCreateReturning(agentRepository, raced);
			agentRepository.insertNew.mockRejectedValue(uniqueViolation());
			agentRepository.findByIdAndProjectId.mockResolvedValue(raced);

			await expect(
				service.create(projectId, 'Support Agent', {
					actor,
					id: mintedId,
					adoptOnCollision: true,
				}),
			).resolves.toBe(raced);
		});

		it('rejects a collision without the adoption flag, even for a same-project blank row', async () => {
			const { service, agentRepository } = makeService();
			const raced = makeAgent({
				id: mintedId,
				schema: { name: 'Support Agent', model: '', instructions: '' },
				integrations: [],
			});
			mockCreateReturning(agentRepository, raced);
			agentRepository.insertNew.mockRejectedValue(uniqueViolation());

			await expect(
				service.create(projectId, 'Support Agent', { actor, id: mintedId }),
			).rejects.toThrow(ConflictError);
			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		});

		// The whole point of the adoption path: the winner of the insert usually
		// gets to configure the row before the loser collides on it.
		it('adopts an already configured same-project row, unchanged', async () => {
			const { service, agentRepository, telemetry, skillRefs } = makeService();
			const configured = makeAgent({
				id: mintedId,
				name: 'Support Triage',
				schema: {
					name: 'Support Triage',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Hi',
				},
				integrations: [],
			});
			mockCreateReturning(agentRepository, makeAgent({ id: mintedId }));
			agentRepository.insertNew.mockRejectedValue(uniqueViolation());
			agentRepository.findByIdAndProjectId.mockResolvedValue(configured);

			const result = await service.createOrAdopt(projectId, 'New Agent', {
				actor,
				user,
				createdBy: 'user',
				id: mintedId,
				adoptOnCollision: true,
				config: { instructions: 'Losing editor snapshot' },
			});
			expect(result).toMatchObject({ agent: configured, adopted: true, config: configured.schema });
			expect(result.configHash).toMatch(/^[a-f0-9]{64}$/);
			// The draft name/config this call carried must not overwrite the winner's.
			expect(agentRepository.insertNew).toHaveBeenCalledTimes(1);
			expect(skillRefs.replaceDraftRefs).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('rejects without disclosing when the id collides outside this project', async () => {
			const { service, agentRepository } = makeService();
			agentRepository.create.mockReturnValue(makeAgent({ id: mintedId }));
			agentRepository.insertNew.mockRejectedValue(uniqueViolation());
			agentRepository.findByIdAndProjectId.mockResolvedValue(null);

			await expect(
				service.create(projectId, 'Support Agent', {
					actor,
					id: mintedId,
					adoptOnCollision: true,
				}),
			).rejects.toThrow(ConflictError);
		});

		it('rethrows a non-unique-violation failure instead of treating it as a race', async () => {
			const { service, agentRepository } = makeService();
			const error = new QueryFailedError('insert', undefined, new Error('connection lost'));
			agentRepository.create.mockReturnValue(makeAgent({ id: mintedId }));
			agentRepository.insertNew.mockRejectedValue(error);

			await expect(
				service.create(projectId, 'Support Agent', { actor, id: mintedId }),
			).rejects.toBe(error);
			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		});
	});

	it('deletes the agent and its dependent runtime state', async () => {
		const {
			service,
			agentRepository,
			agentKnowledgeService,
			runtimeCacheService,
			testChatService,
			agentTaskService,
			chatIntegrationService,
			subAgentCleanupService,
			eventService,
		} = makeService();
		const agent = makeAgent({
			integrations: [
				{ type: 'slack', credentialId: 'slack-1' },
				{ type: 'telegram', credentialId: 'telegram-1' },
			],
		});

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);

		await expect(service.delete(agentId, user, projectId)).resolves.toMatchObject({
			id: agentId,
			name: 'Agent',
			projectId,
			versionId: 'version-1',
		});

		expect(agentKnowledgeService.deleteAllFilesForAgent).toHaveBeenCalledWith(projectId, agentId);
		expect(agentKnowledgeService.deleteAllFilesForAgent.mock.invocationCallOrder[0]).toBeLessThan(
			agentRepository.removeAfterApprovalCleanup.mock.invocationCallOrder[0],
		);
		expect(agentRepository.removeAfterApprovalCleanup).toHaveBeenCalledWith(agentId, projectId, {});
		expect(chatIntegrationService.disconnectChannel).toHaveBeenCalledWith(agentId, {
			type: 'slack',
			credentialId: 'slack-1',
		});
		expect(chatIntegrationService.disconnectChannel).toHaveBeenCalledWith(agentId, {
			type: 'telegram',
			credentialId: 'telegram-1',
		});
		expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledWith(agentId);
		expect(subAgentCleanupService.removeSubAgentFromParents).toHaveBeenCalledWith(
			agentId,
			projectId,
		);
		expect(agentTaskService.requestReconcile).toHaveBeenCalledWith(agentId);
		expect(testChatService.clearAllTestChatMessages).toHaveBeenCalledWith(agentId);
		expect(agentKnowledgeService.destroyKnowledgeSandbox).toHaveBeenCalledWith(projectId, agentId);
		expect(eventService.emit).toHaveBeenCalledWith('agent-deleted', { agentId, projectId });
	});

	it('removes the external resources of each integration after the agent row is removed', async () => {
		const { service, agentRepository, chatIntegrationRegistry } = makeService();
		const onRemove = vi.fn().mockResolvedValue(undefined);
		chatIntegrationRegistry.get.mockImplementation((type) =>
			type === 'slack' ? mock<AgentChatIntegration>({ onRemove }) : undefined,
		);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				integrations: [
					{ type: 'slack', credentialId: 'slack-1' },
					{ type: 'telegram', credentialId: 'telegram-1' },
				],
			}),
		);

		await service.delete(agentId, user, projectId);

		expect(onRemove).toHaveBeenCalledTimes(1);
		expect(onRemove).toHaveBeenCalledWith({
			agentId,
			projectId,
			credentialId: 'slack-1',
			user,
			deleteExternalResource: true,
		});
		expect(onRemove.mock.invocationCallOrder[0]).toBeGreaterThan(
			agentRepository.removeAfterApprovalCleanup.mock.invocationCallOrder[0],
		);
	});

	it('logs the warning when an integration cannot remove its external resources', async () => {
		const { service, logger, agentRepository, chatIntegrationRegistry } = makeService();
		const warning = {
			integrationType: 'slack',
			code: 'app_not_deleted',
			action: { type: 'open_url', url: 'https://api.slack.com/apps/A1' },
			details: { appId: 'A1' },
		};
		chatIntegrationRegistry.get.mockReturnValue(
			mock<AgentChatIntegration>({ onRemove: vi.fn().mockResolvedValue(warning) }),
		);
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ integrations: [{ type: 'slack', credentialId: 'slack-1' }] }),
		);

		await service.delete(agentId, user, projectId);

		expect(logger.warn).toHaveBeenCalledWith(
			'Integration cleanup left resources behind on agent delete',
			{ agentId, type: 'slack', warning },
		);
	});

	it('still deletes the agent and removes other integrations when one removal fails', async () => {
		const { service, agentRepository, chatIntegrationRegistry, eventService } = makeService();
		const onRemove = vi
			.fn()
			.mockRejectedValueOnce(new Error('Slack down'))
			.mockResolvedValueOnce(undefined);
		chatIntegrationRegistry.get.mockReturnValue(mock<AgentChatIntegration>({ onRemove }));
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				integrations: [
					{ type: 'slack', credentialId: 'slack-1' },
					{ type: 'slack', credentialId: 'slack-2' },
				],
			}),
		);

		await expect(service.delete(agentId, user, projectId)).resolves.toMatchObject({
			id: agentId,
		});
		expect(onRemove).toHaveBeenCalledTimes(2);
		expect(agentRepository.removeAfterApprovalCleanup).toHaveBeenCalledWith(agentId, projectId, {});
		expect(eventService.emit).toHaveBeenCalledWith('agent-deleted', { agentId, projectId });
	});

	it('emits agent-deleted only after the agent row is removed', async () => {
		const { service, agentRepository, eventService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

		await service.delete(agentId, user, projectId);

		expect(eventService.emit).toHaveBeenCalledWith('agent-deleted', { agentId, projectId });
		expect(eventService.emit.mock.invocationCallOrder[0]).toBeGreaterThan(
			agentRepository.removeAfterApprovalCleanup.mock.invocationCallOrder[0],
		);
	});

	it('resolves the agent by ID alone when no project is given (Public API path)', async () => {
		const { service, agentRepository } = makeService();
		const agent = makeAgent();
		agentRepository.findById.mockResolvedValue(agent);

		await expect(service.delete(agentId, user)).resolves.toMatchObject({
			id: agentId,
			projectId,
		});
		expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		expect(agentRepository.removeAfterApprovalCleanup).toHaveBeenCalledWith(agentId, projectId, {});
	});

	it('does not emit agent-deleted when the agent is missing', async () => {
		const { service, agentRepository, eventService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(null);

		await expect(service.delete(agentId, user, projectId)).resolves.toBeNull();
		expect(eventService.emit).not.toHaveBeenCalled();
	});

	it('still deletes the agent when best-effort cleanup fails', async () => {
		const { service, agentRepository, agentKnowledgeService, testChatService } = makeService();
		const agent = makeAgent();

		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		agentKnowledgeService.deleteAllFilesForAgent.mockRejectedValue(new Error('storage down'));
		testChatService.clearAllTestChatMessages.mockRejectedValue(new Error('memory down'));

		await expect(service.delete(agentId, user, projectId)).resolves.toMatchObject({ id: agentId });
		expect(agentRepository.removeAfterApprovalCleanup).toHaveBeenCalledWith(agentId, projectId, {});
		expect(agentKnowledgeService.destroyKnowledgeSandbox).toHaveBeenCalledWith(projectId, agentId);
	});

	it('deletes only an archived agent when the caller requires the archive', async () => {
		const { service, agentRepository } = makeService();

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		await expect(
			service.delete(agentId, user, projectId, { requireArchived: true }),
		).rejects.toThrow('Agent must be archived before it can be deleted.');
		expect(agentRepository.removeAfterApprovalCleanup).not.toHaveBeenCalled();

		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ isArchived: true }));
		await expect(
			service.delete(agentId, user, projectId, { requireArchived: true }),
		).resolves.toMatchObject({ id: agentId });
	});

	it('returns null when deleting a missing agent', async () => {
		const { service, agentRepository } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(null);

		await expect(service.delete(agentId, user, projectId)).resolves.toBeNull();
		expect(agentRepository.removeAfterApprovalCleanup).not.toHaveBeenCalled();
	});

	it('moves the work of the service account into the agent project before any cleanup', async () => {
		const { service, agentRepository, agentKnowledgeService, agentServiceAccount } = makeService();
		const agent = makeAgent({ identityId: 'sa-1' });
		agentRepository.findById.mockResolvedValue(agent);

		const ctx = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };

		await service.delete(agentId, user, undefined, {}, ctx);

		expect(agentServiceAccount.deleteForAgent).toHaveBeenCalledWith(
			agent,
			user,
			projectId,
			ctx,
			expect.any(Function),
		);
		expect(agentServiceAccount.deleteForAgent.mock.invocationCallOrder[0]).toBeLessThan(
			agentKnowledgeService.deleteAllFilesForAgent.mock.invocationCallOrder[0],
		);
	});

	it('keeps the agent when its service account cannot be removed', async () => {
		const { service, agentRepository, agentKnowledgeService, agentServiceAccount } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: 'sa-1' }));
		agentServiceAccount.deleteForAgent.mockRejectedValue(new Error('transfer blocked'));

		await expect(service.delete(agentId, user, projectId)).rejects.toThrow('transfer blocked');
		expect(agentKnowledgeService.deleteAllFilesForAgent).not.toHaveBeenCalled();
		expect(agentRepository.removeAfterApprovalCleanup).not.toHaveBeenCalled();
	});

	it('does not remove a service account when the delete needs an archived agent', async () => {
		const { service, agentRepository, agentServiceAccount } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: 'sa-1' }));

		await expect(
			service.delete(agentId, user, projectId, { requireArchived: true }),
		).rejects.toThrow('Agent must be archived before it can be deleted.');
		expect(agentServiceAccount.deleteForAgent).not.toHaveBeenCalled();
	});

	it('cleans up approvals with the agent owner before it removes the agent', async () => {
		const { service, agentRepository, approvalCleanup } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ approvalWorkflowId: 'owner-1' }),
		);

		await service.delete(agentId, user, projectId);

		expect(approvalCleanup.cleanupAgent).toHaveBeenCalledWith(agentId, projectId, 'owner-1');
		expect(approvalCleanup.cleanupAgent.mock.invocationCallOrder[0]).toBeLessThan(
			agentRepository.removeAfterApprovalCleanup.mock.invocationCallOrder[0],
		);
	});

	it('checks approval blockers before it starts account deletion', async () => {
		const { service, agentRepository, approvalCleanup, agentServiceAccount } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: 'sa-1' }));

		await service.delete(agentId, user, projectId);

		expect(approvalCleanup.assertCanCleanupAgent).toHaveBeenCalledWith(agentId);
		expect(approvalCleanup.assertCanCleanupAgent.mock.invocationCallOrder[0]).toBeLessThan(
			approvalCleanup.cleanupAgent.mock.invocationCallOrder[0],
		);
		expect(approvalCleanup.cleanupAgent.mock.invocationCallOrder[0]).toBeGreaterThan(
			agentServiceAccount.deleteForAgent.mock.invocationCallOrder[0],
		);
	});

	it('keeps the service account when approval cleanup loses a race', async () => {
		const { service, agentRepository, approvalCleanup, agentKnowledgeService } = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: 'sa-1' }));
		approvalCleanup.cleanupAgent.mockRejectedValue(new ConflictError('resumed'));

		await expect(service.delete(agentId, user, projectId)).rejects.toThrow('resumed');
		expect(agentKnowledgeService.deleteAllFilesForAgent).not.toHaveBeenCalled();
		expect(agentRepository.removeAfterApprovalCleanup).not.toHaveBeenCalled();
	});

	it('keeps the agent and its service account when an approval blocks cleanup', async () => {
		const {
			service,
			agentRepository,
			approvalCleanup,
			agentServiceAccount,
			agentKnowledgeService,
		} = makeService();
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: 'sa-1' }));
		approvalCleanup.assertCanCleanupAgent.mockRejectedValue(new ConflictError('still stopping'));

		await expect(service.delete(agentId, user, projectId)).rejects.toThrow('still stopping');
		expect(agentServiceAccount.deleteForAgent).not.toHaveBeenCalled();
		expect(approvalCleanup.cleanupAgent).not.toHaveBeenCalled();
		expect(agentKnowledgeService.deleteAllFilesForAgent).not.toHaveBeenCalled();
		expect(agentRepository.removeAfterApprovalCleanup).not.toHaveBeenCalled();
	});

	describe('findByIdForUser', () => {
		const makeUser = (scopeSlugs: string[]): User =>
			({ id: 'user-9', role: { scopes: scopeSlugs.map((slug) => ({ slug })) } }) as unknown as User;

		it('looks the agent up directly for users with the global agent:read scope', async () => {
			const { service, agentRepository, projectRelationRepository } = makeService();
			const agent = makeAgent();
			agentRepository.findById.mockResolvedValue(agent);

			await expect(service.findByIdForUser(agentId, makeUser(['agent:read']))).resolves.toBe(agent);

			expect(agentRepository.findById).toHaveBeenCalledWith(agentId);
			expect(projectRelationRepository.findAllByUser).not.toHaveBeenCalled();
		});

		it('restricts the lookup to the projects the user belongs to', async () => {
			const { service, agentRepository, projectRelationRepository } = makeService();
			const agent = makeAgent();
			projectRelationRepository.findAllByUser.mockResolvedValue([
				{ projectId: 'project-1' },
				{ projectId: 'project-2' },
			] as never);
			agentRepository.findByIdInProjects.mockResolvedValue(agent);

			await expect(service.findByIdForUser(agentId, makeUser([]))).resolves.toBe(agent);

			expect(projectRelationRepository.findAllByUser).toHaveBeenCalledWith('user-9');
			expect(agentRepository.findByIdInProjects).toHaveBeenCalledWith(agentId, [
				'project-1',
				'project-2',
			]);
			expect(agentRepository.findById).not.toHaveBeenCalled();
		});

		it('returns null when the agent is outside the user’s projects', async () => {
			const { service, agentRepository, projectRelationRepository } = makeService();
			projectRelationRepository.findAllByUser.mockResolvedValue([]);
			agentRepository.findByIdInProjects.mockResolvedValue(null);

			await expect(service.findByIdForUser(agentId, makeUser([]))).resolves.toBeNull();
		});
	});

	describe('findChatReachableByUserPaginated', () => {
		const user = { id: 'user-1' } as unknown as User;

		function makeReachableAgent() {
			return makeAgent({
				id: 'agent-1',
				name: 'Support',
				projectId: 'project-1',
				project: { id: 'project-1', name: 'Support Team' },
				schema: { name: 'draft', model: 'm', instructions: 'draft instructions' },
				activeVersion: {
					schema: {
						name: 'Support',
						model: 'm',
						instructions: 'published instructions',
						personalisation: { icon: 'bot', gradient: { from: '#000000', to: '#FFFFFF' } },
						description: 'Answers billing questions.',
						integrations: [{ type: N8N_CHAT_INTEGRATION_TYPE }],
					},
				},
			} as never);
		}

		it('returns an empty chat list when agents are disabled', async () => {
			const { service, agentRepository, projectScopeService, agentsSettingsService } =
				makeService();
			agentsSettingsService.getEnabled.mockResolvedValue(false);
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findN8nChatListPaginated.mockResolvedValue({
				count: 1,
				data: [makeReachableAgent()],
			});

			const result = await service.findChatReachableByUserPaginated(user, {
				offset: 0,
				limit: 10,
				filter: { availableInChat: true },
			});

			expect(result).toEqual({ count: 0, data: [] });
			expect(agentRepository.findN8nChatListPaginated).not.toHaveBeenCalled();
		});

		it('scopes to agent:execute, the scope the production chat route requires', async () => {
			const { service, agentRepository, projectRelationRepository, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			projectScopeService.getMemberProjectIds.mockResolvedValue(['project-owned']);
			agentRepository.findN8nChatListPaginated.mockResolvedValue({ count: 0, data: [] });
			const options = { offset: 0, limit: 10, filter: { availableInChat: true } };

			await service.findChatReachableByUserPaginated(user, options);

			expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['agent:execute']);
			// Membership only: a global role must not list every project's drafts.
			expect(projectScopeService.getMemberProjectIds).toHaveBeenCalledWith(user, [
				'agent:update',
				'agent:publish',
			]);
			expect(agentRepository.findN8nChatListPaginated).toHaveBeenCalledWith(
				['project-1'],
				['project-owned'],
				options,
				undefined,
			);
			expect(projectRelationRepository.findAllByUser).not.toHaveBeenCalled();
		});

		it('fetches usage counts only when sorted by usage', async () => {
			const { service, agentRepository, agentExecutionService, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findN8nChatListPaginated.mockResolvedValue({ count: 0, data: [] });
			const counts = new Map([['agent-1', 3]]);
			agentExecutionService.countN8nChatThreadsByAgent.mockResolvedValue(counts);
			const options = {
				offset: 0,
				limit: 10,
				filter: { availableInChat: true },
				sortBy: 'usage:desc',
			} satisfies ListAgentsOptions;

			await service.findChatReachableByUserPaginated(user, options);

			expect(agentExecutionService.countN8nChatThreadsByAgent).toHaveBeenCalledWith('user-1', [
				'project-1',
			]);
			expect(agentRepository.findN8nChatListPaginated).toHaveBeenCalledWith(
				['project-1'],
				[],
				options,
				counts,
			);
		});

		it('answers with the narrow chat item, never the agent config', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findN8nChatListPaginated.mockResolvedValue({
				count: 1,
				data: [makeReachableAgent()],
			});

			const result = await service.findChatReachableByUserPaginated(user, {
				offset: 0,
				limit: 10,
				filter: { availableInChat: true },
			});

			expect(result).toEqual({
				count: 1,
				data: [
					{
						id: 'agent-1',
						name: 'Support',
						personalisation: {
							icon: 'bot',
							gradient: { from: '#000000', to: '#FFFFFF' },
						},
						description: 'Answers billing questions.',
						project: { id: 'project-1', name: 'Support Team' },
						attachments: { image: false, pdf: false, audio: false },
						availableInChat: true,
					},
				],
			});
			// The audience holds `agent:execute` alone, so none of this may leave.
			const [item] = result.data;
			expect(item).not.toHaveProperty('schema');
			expect(item).not.toHaveProperty('tools');
			expect(item).not.toHaveProperty('skills');
			expect(item).not.toHaveProperty('activeVersion');
			expect(JSON.stringify(result)).not.toContain('published instructions');
		});

		it('omits personalisation when the published config has none', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findN8nChatListPaginated.mockResolvedValue({
				count: 1,
				data: [
					makeAgent({
						id: 'agent-2',
						name: 'Plain',
						projectId: 'project-1',
						project: { id: 'project-1', name: 'Support Team' },
						activeVersion: { schema: { name: 'Plain', model: 'm', instructions: 'i' } },
					} as never),
				],
			});

			const result = await service.findChatReachableByUserPaginated(user, {
				offset: 0,
				limit: 10,
				filter: { availableInChat: true },
			});

			expect(result.data[0]).not.toHaveProperty('personalisation');
			expect(result.data[0]).not.toHaveProperty('description');
		});

		it('passes a null project scope through, so a global role sees every project', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(null);
			agentRepository.findN8nChatListPaginated.mockResolvedValue({ count: 0, data: [] });
			const options = { offset: 0, limit: 10, filter: { availableInChat: true } };

			await service.findChatReachableByUserPaginated(user, options);

			expect(agentRepository.findN8nChatListPaginated).toHaveBeenCalledWith(
				null,
				[],
				options,
				undefined,
			);
		});

		it('lists an owned agent not in n8n Chat from its draft config', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			projectScopeService.getMemberProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findN8nChatListPaginated.mockResolvedValue({
				count: 1,
				data: [
					makeAgent({
						id: 'agent-3',
						name: 'Draft',
						projectId: 'project-1',
						project: { id: 'project-1', name: 'Support Team' },
						schema: {
							name: 'Draft',
							model: 'm',
							instructions: 'i',
							description: 'Draft blurb.',
						},
						activeVersion: { schema: { name: 'Draft', model: 'm', instructions: 'i' } },
					} as never),
				],
			});

			const result = await service.findChatReachableByUserPaginated(user, {
				offset: 0,
				limit: 10,
				filter: { availableInChat: true },
			});

			expect(result.data[0]).toMatchObject({
				id: 'agent-3',
				description: 'Draft blurb.',
				availableInChat: false,
			});
		});
	});

	describe('findChatReachableAgentForUser', () => {
		const user = { id: 'user-1' } as unknown as User;

		function makeReachableAgent(schemaOverrides: Record<string, unknown> = {}) {
			return makeAgent({
				id: 'agent-1',
				name: 'Support',
				projectId: 'project-1',
				project: { id: 'project-1', name: 'Support Team' },
				activeVersion: {
					schema: {
						name: 'Support',
						model: 'anthropic/claude-sonnet-5-5',
						instructions: 'published instructions',
						personalisation: { icon: 'bot', gradient: { from: '#000000', to: '#FFFFFF' } },
						description: 'Answers billing questions.',
						integrations: [{ type: N8N_CHAT_INTEGRATION_TYPE }],
						...schemaOverrides,
					},
				},
			} as never);
		}

		it('scopes to agent:execute, the scope the production chat route requires', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableById.mockResolvedValue(makeReachableAgent());

			await service.findChatReachableAgentForUser('agent-1', user);

			expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['agent:execute']);
			expect(agentRepository.findChatReachableById).toHaveBeenCalledWith('agent-1', ['project-1']);
		});

		it('passes a null project scope through, so a global role reaches every project', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(null);
			agentRepository.findChatReachableById.mockResolvedValue(makeReachableAgent());

			await service.findChatReachableAgentForUser('agent-1', user);

			expect(agentRepository.findChatReachableById).toHaveBeenCalledWith('agent-1', null);
		});

		it('answers with the narrow chat item plus attachments and sub-agents, never the agent config', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableById.mockResolvedValue(makeReachableAgent());

			const result = await service.findChatReachableAgentForUser('agent-1', user);

			expect(result).toEqual({
				id: 'agent-1',
				name: 'Support',
				personalisation: { icon: 'bot', gradient: { from: '#000000', to: '#FFFFFF' } },
				description: 'Answers billing questions.',
				project: { id: 'project-1', name: 'Support Team' },
				attachments: { image: true, pdf: true, audio: false },
				availableInChat: true,
				subAgents: [],
			});
			expect(result).not.toHaveProperty('schema');
			expect(JSON.stringify(result)).not.toContain('published instructions');
		});

		it.each(['', 'unknown-provider/some-model'])(
			'reports no attachment support for model "%s"',
			async (model) => {
				const { service, agentRepository, projectScopeService } = makeService();
				projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
				agentRepository.findChatReachableById.mockResolvedValue(makeReachableAgent({ model }));

				const result = await service.findChatReachableAgentForUser('agent-1', user);

				expect(result?.attachments).toEqual({ image: false, pdf: false, audio: false });
			},
		);

		it('resolves sub-agent names from the same project, including disabled ones, skipping repeated and unresolved entries', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableById.mockResolvedValue(
				makeReachableAgent({
					subAgents: {
						agents: [
							{ agentId: 'sub-1' },
							{ agentId: 'sub-1' },
							{ agentId: 'sub-2', enabled: false },
							{ agentId: 'sub-3' },
						],
					},
				}),
			);
			agentRepository.findByIdsAndProjectId.mockResolvedValue([
				{ id: 'sub-1', name: 'Researcher' } as never,
				{ id: 'sub-2', name: 'Retired' } as never,
			]);

			const result = await service.findChatReachableAgentForUser('agent-1', user);

			expect(agentRepository.findByIdsAndProjectId).toHaveBeenCalledWith(
				['sub-1', 'sub-2', 'sub-3'],
				'project-1',
			);
			expect(result?.subAgents).toEqual([
				{ id: 'sub-1', name: 'Researcher' },
				{ id: 'sub-2', name: 'Retired' },
			]);
		});

		it('returns null when the repository finds no reachable agent', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableById.mockResolvedValue(null);

			await expect(service.findChatReachableAgentForUser('agent-1', user)).resolves.toBeNull();
		});
	});

	describe('findN8nChatThreadsForUser', () => {
		const user = { id: 'user-1' } as unknown as User;

		it('scopes agent reachability to agent:execute, then narrows to chat-reachable agents', async () => {
			const { service, agentRepository, agentExecutionService, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableIds.mockResolvedValue(['agent-1']);
			const response = { data: [], nextCursor: null };
			agentExecutionService.findN8nChatThreadsForAgents.mockResolvedValue(response);

			const result = await service.findN8nChatThreadsForUser(user, {
				limit: 20,
				cursor: 'cursor-1',
				search: 'refund',
			});

			expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['agent:execute']);
			expect(agentRepository.findChatReachableIds).toHaveBeenCalledWith(['project-1']);
			expect(agentExecutionService.findN8nChatThreadsForAgents).toHaveBeenCalledWith(
				'user-1',
				['agent-1'],
				{ limit: 20, cursor: 'cursor-1', search: 'refund' },
			);
			expect(result).toBe(response);
		});

		it('never asks for threads under an agent the user can no longer reach over n8n Chat', async () => {
			// A thread's agent dropping out of `findChatReachableIds` (project
			// removed, channel unpublished, agent deleted) must drop its threads
			// from the list too, even though nothing here filters per-thread.
			const { service, agentRepository, agentExecutionService, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableIds.mockResolvedValue([]);
			agentExecutionService.findN8nChatThreadsForAgents.mockResolvedValue({
				data: [],
				nextCursor: null,
			});

			await service.findN8nChatThreadsForUser(user, { limit: 20 });

			expect(agentExecutionService.findN8nChatThreadsForAgents).toHaveBeenCalledWith('user-1', [], {
				limit: 20,
			});
		});

		it('narrows to one agent when agentId is reachable', async () => {
			const { service, agentRepository, agentExecutionService, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableById.mockResolvedValue(makeAgent({ id: 'agent-2' }));
			agentExecutionService.findN8nChatThreadsForAgents.mockResolvedValue({
				data: [],
				nextCursor: null,
			});

			await service.findN8nChatThreadsForUser(user, { limit: 20, agentId: 'agent-2' });

			expect(agentRepository.findChatReachableById).toHaveBeenCalledWith('agent-2', ['project-1']);
			expect(agentRepository.findChatReachableIds).not.toHaveBeenCalled();
			expect(agentExecutionService.findN8nChatThreadsForAgents).toHaveBeenCalledWith(
				'user-1',
				['agent-2'],
				{ limit: 20, agentId: 'agent-2' },
			);
		});

		it('returns an empty page, not an error, when agentId is unreachable', async () => {
			const { service, agentRepository, agentExecutionService, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableById.mockResolvedValue(null);
			agentExecutionService.findN8nChatThreadsForAgents.mockResolvedValue({
				data: [],
				nextCursor: null,
			});

			await service.findN8nChatThreadsForUser(user, { limit: 20, agentId: 'agent-unreachable' });

			expect(agentExecutionService.findN8nChatThreadsForAgents).toHaveBeenCalledWith('user-1', [], {
				limit: 20,
				agentId: 'agent-unreachable',
			});
		});
	});

	describe('findN8nChatThreadForUser', () => {
		const user = { id: 'user-1' } as unknown as User;

		it('scopes agent reachability to agent:execute, then narrows to chat-reachable agents', async () => {
			const { service, agentRepository, agentExecutionService, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableIds.mockResolvedValue(['agent-1']);
			const summary = { id: 'thread-1', title: 'Refund status' };
			agentExecutionService.findN8nChatThreadForAgents.mockResolvedValue(summary as never);

			const result = await service.findN8nChatThreadForUser(user, 'thread-1');

			expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['agent:execute']);
			expect(agentRepository.findChatReachableIds).toHaveBeenCalledWith(['project-1']);
			expect(agentExecutionService.findN8nChatThreadForAgents).toHaveBeenCalledWith(
				'user-1',
				['agent-1'],
				'thread-1',
			);
			expect(result).toBe(summary);
		});

		it('returns null when the thread falls outside the reachable agents', async () => {
			const { service, agentRepository, agentExecutionService, projectScopeService } =
				makeService();
			projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			agentRepository.findChatReachableIds.mockResolvedValue([]);
			agentExecutionService.findN8nChatThreadForAgents.mockResolvedValue(null);

			await expect(service.findN8nChatThreadForUser(user, 'thread-1')).resolves.toBeNull();

			expect(agentExecutionService.findN8nChatThreadForAgents).toHaveBeenCalledWith(
				'user-1',
				[],
				'thread-1',
			);
		});
	});

	describe('findListableByUserPaginated', () => {
		it.each<Record<string, AgentSkillVersionInfo>>([
			{},
			{ 'skill-1': { draft: 2, published: 1, latest: 2, pinned: false } },
		])(
			'loads project metadata with skill versions %j for projects where the user holds agent:list',
			async (skillVersions) => {
				const {
					service,
					agentRepository,
					projectRelationRepository,
					projectScopeService,
					skillRefs,
				} = makeService();
				const options: ListAgentsOptions = { offset: 0, limit: 10 };
				const project = mock<Project>({ id: projectId, name: 'Support Team' });
				const response = {
					count: 1,
					data: [makeAgent({ project })],
				};
				projectScopeService.getProjectIds.mockResolvedValue(['project-1', 'project-2']);
				agentRepository.findByProjectIdsPaginated.mockResolvedValue(response);
				skillRefs.findSkillVersionsForAgents.mockResolvedValue(new Map([[agentId, skillVersions]]));

				await expect(service.findListableByUserPaginated(user, options)).resolves.toEqual({
					count: 1,
					data: [expect.objectContaining({ id: agentId, project, skillVersions })],
				});

				expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['agent:list']);
				expect(projectRelationRepository.findAllByUser).not.toHaveBeenCalled();
				expect(agentRepository.findByProjectIdsPaginated).toHaveBeenCalledWith(
					['project-1', 'project-2'],
					options,
					{ withProject: true },
				);
			},
		);

		it('passes an empty project list when the user has no listable projects', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			const options: ListAgentsOptions = { offset: 0, limit: 10 };
			projectScopeService.getProjectIds.mockResolvedValue([]);
			agentRepository.findByProjectIdsPaginated.mockResolvedValue({ count: 0, data: [] });

			await expect(service.findListableByUserPaginated(user, options)).resolves.toEqual({
				count: 0,
				data: [],
			});
			expect(agentRepository.findByProjectIdsPaginated).toHaveBeenCalledWith([], options, {
				withProject: true,
			});
		});

		it('passes a null project scope through, so a global role sees every project', async () => {
			const { service, agentRepository, projectScopeService } = makeService();
			projectScopeService.getProjectIds.mockResolvedValue(null);
			agentRepository.findByProjectIdsPaginated.mockResolvedValue({ count: 0, data: [] });
			const options = { offset: 0, limit: 10 };

			await service.findListableByUserPaginated(user, options);

			expect(agentRepository.findByProjectIdsPaginated).toHaveBeenCalledWith(null, options, {
				withProject: true,
			});
		});
	});

	describe('getCapabilitySummary', () => {
		it('projects model, channels, tools, skills and tasks into per-item labels', async () => {
			const { service, agentRepository, agentTaskRepository, skillRefs } = makeService();
			skillRefs.bodies.s1 = { name: 'Triage', description: '', instructions: '' };
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					name: 'Support Agent',
					schema: {
						name: 'Support Agent',
						model: 'anthropic/claude-sonnet-5-5',
						instructions: 'Help the user.',
						tools: [
							{ type: 'custom', id: 'c1' },
							{ type: 'workflow', workflow: 'wf-1', name: 'Lookup order' },
							{
								type: 'node',
								name: 'HTTP Request',
								node: { nodeType: 'n8n-nodes-base.httpRequestTool', nodeTypeVersion: 1 },
							},
						],
						skills: [{ type: 'skill', id: 's1' }],
						tasks: [{ type: 'task', id: 't1', enabled: true }],
						mcpServers: [
							{
								name: 'notion-mcp',
								url: 'https://mcp.example.com',
								transport: 'streamableHttp',
								authentication: 'none',
							},
						],
					},
					integrations: [
						{ type: 'slack', credentialId: 'cred-1' },
						{ type: 'telegram', credentialId: 'cred-2' },
					],
					tools: { c1: { code: '', descriptor: { name: 'Refund tool' } } },
				} as unknown as Partial<ProjectAgent>),
			);
			agentTaskRepository.findByAgentId.mockResolvedValue([
				{ id: 't1', name: 'Daily digest' } as AgentTask,
			]);

			const summary = await service.getCapabilitySummary(agentId, projectId);

			expect(summary).toEqual({
				id: agentId,
				name: 'Support Agent',
				model: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
				channels: [{ type: 'slack' }, { type: 'telegram' }],
				tools: [
					{ type: 'custom', name: 'Refund tool' },
					{ type: 'workflow', name: 'Lookup order' },
					{
						type: 'node',
						name: 'HTTP Request',
						nodeType: 'n8n-nodes-base.httpRequestTool',
						nodeTypeVersion: 1,
					},
				],
				mcpServers: [{ name: 'notion-mcp' }],
				skills: [{ id: 's1', name: 'Triage' }],
				tasks: [{ id: 't1', name: 'Daily digest', enabled: true }],
			});
		});

		it('returns a null model and empty arrays for an unconfigured agent', async () => {
			const { service, agentRepository, agentTaskRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({ name: 'Empty Agent', schema: null }),
			);

			const summary = await service.getCapabilitySummary(agentId, projectId);

			expect(summary).toEqual({
				id: agentId,
				name: 'Empty Agent',
				model: null,
				channels: [],
				tools: [],
				mcpServers: [],
				skills: [],
				tasks: [],
			});
			// No task refs → no body lookup.
			expect(agentTaskRepository.findByAgentId).not.toHaveBeenCalled();
		});

		it('falls back to ref ids when bodies are missing', async () => {
			const { service, agentRepository, agentTaskRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					name: 'Partial Agent',
					schema: {
						name: 'Partial Agent',
						model: 'claude-sonnet-5-5',
						instructions: 'Help the user.',
						tools: [
							{ type: 'custom', id: 'c-missing' },
							{ type: 'workflow', workflow: 'wf-2' },
						],
						skills: [{ type: 'skill', id: 's-missing' }],
						tasks: [{ type: 'task', id: 't-missing', enabled: false }],
					},
				} as unknown as Partial<ProjectAgent>),
			);
			agentTaskRepository.findByAgentId.mockResolvedValue([]);

			const summary = await service.getCapabilitySummary(agentId, projectId);

			expect(summary.model).toEqual({ provider: '', model: 'claude-sonnet-5-5' });
			expect(summary.tools).toEqual([
				{ type: 'custom', name: 'c-missing' },
				{ type: 'workflow', name: 'wf-2' },
			]);
			expect(summary.skills).toEqual([{ id: 's-missing', name: 's-missing' }]);
			expect(summary.tasks).toEqual([{ id: 't-missing', name: 't-missing', enabled: false }]);
		});

		it('throws NotFoundError when the agent does not exist', async () => {
			const { service, agentRepository } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(null);

			await expect(service.getCapabilitySummary(agentId, projectId)).rejects.toThrow(NotFoundError);
		});
	});
});
