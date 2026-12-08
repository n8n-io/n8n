import { ModuleRegistry, LicenseState, Logger } from '@n8n/backend-common';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { UrlService, TelemetryProxy } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	CredentialsRepository,
	FolderRepository,
	ProjectRepository,
	ProjectRelationRepository,
	type OperationContext,
	type Project,
	type User,
} from '@n8n/db';
import {
	PolicyCheck,
	PolicyCheckMetadata,
	type PolicyCheckResult,
	type RegisteredPolicyCheck,
	type WorkflowSaveContext,
	type WorkflowPublishContext,
} from '@n8n/decorators';
import { WorkflowsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { ConflictError, ForbiddenError } from '@n8n/errors';
import type { SecurityContext } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { DataSource } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';
import { ExecuteWorkflowTrigger } from 'n8n-nodes-base/nodes/ExecuteWorkflow/ExecuteWorkflowTrigger/ExecuteWorkflowTrigger.node';
import { ScheduleTrigger } from 'n8n-nodes-base/nodes/Schedule/ScheduleTrigger.node';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { CredentialTypes } from '@/credential-types';
import { AgentPublishService } from '@/modules/agents/agent-publish.service';
import { AgentRuntimeCacheService } from '@/modules/agents/agent-runtime-cache.service';
import { AgentSaveCompletionService } from '@/modules/agents/agent-save-completion.service';
import { AgentSetupCompletionService } from '@/modules/agents/agent-setup-completion.service';
import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { AgentTaskService } from '@/modules/agents/agent-task.service';
import { AgentUpdateBroadcaster } from '@/modules/agents/agent-update-broadcaster';
import { ChatIntegrationService } from '@/modules/agents/integrations/chat-integration.service';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentTaskRepository } from '@/modules/agents/repositories/agent-task.repository';
import { AgentTaskSnapshotRepository } from '@/modules/agents/repositories/agent-task-snapshot.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import {
	createSkill,
	deleteAllSkills,
	deleteSkill,
	findLatestSkillVersion,
	findSkill,
	findSkillIds,
	toSkillContent,
} from '@/modules/skills/testing';
import { serializedSkillSchema } from '../spec/serialized/skill.schema';
import { PolicyDecisionService } from '@/modules/policy-infrastructure/policy-decision.service';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { WorkflowService } from '@/workflows/workflow.service';
import { createAgent } from '@test-integration/db/agents';
import { createCredentials } from '@test-integration/db/credentials';
import { createFolder } from '@test-integration/db/folders';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createOwner, createUser } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import {
	looseAgentsFixture,
	projectAgentsFixture,
	writeAgentPackageFixture,
	type AgentPackageFixture,
} from './fixtures/agent-package-fixtures';
import { importPackageRequest } from './fixtures/import-request';
import { serializedWorkflow } from './fixtures/package-fixtures';
import { streamToBuffer } from './utils/tar-support';
import { ImportOrchestrator } from '../engine/import-orchestrator';
import { N8nPackageParser } from '../engine/n8n-package-parser';
import { ProjectPackageImporter } from '../engine/project-package-importer';
import { WorkflowPackageImporter } from '../engine/workflow-package-importer';
import { TarPackageReader } from '../io/tar/tar-package-reader';
import { TarPackageWriter } from '../io/tar/tar-package-writer';
import { PackageImportConfig } from '../n8n-packages.config';
import { N8nPackagesService } from '../n8n-packages.service';
import type { ResolvedImportRequest } from '../n8n-packages.types';
import { serializedAgentSchema } from '../spec/serialized/agent.schema';

let denySaves = false;
let deniedPublishName: string | undefined;
@PolicyCheck()
class AgentDefinitionSaveCheck implements RegisteredPolicyCheck {
	readonly id = 'test-agent-definition-save';
	async onWorkflowSave(context: WorkflowSaveContext): Promise<PolicyCheckResult> {
		return {
			violations:
				denySaves && context.workflow.artifactKind === 'agent'
					? [{ checkId: this.id, kind: 'test-agent-save-denied', message: 'Agent save is denied.' }]
					: [],
		};
	}
	async onWorkflowPublish(context: WorkflowPublishContext): Promise<PolicyCheckResult> {
		return {
			violations:
				context.workflow.artifactKind === 'agent' && context.workflow.name === deniedPublishName
					? [
							{
								checkId: this.id,
								kind: 'test-agent-publish-denied',
								message: 'Agent publication is denied.',
							},
						]
					: [],
		};
	}
}

const license = new LicenseMocker();
mockInstance(ActiveWorkflowManager);
mockInstance(TelemetryProxy);
mockInstance(CredentialTypes).recognizes.mockReturnValue(true);
const runtimes = mockInstance(AgentRuntimeCacheService);
const broadcaster = mockInstance(AgentUpdateBroadcaster);
const telemetry = mockInstance(TelemetryProxy);
let owner: User;
let project: Project;
let agents: AgentRepository;
let tasks: AgentTaskRepository;
let orchestrator: ImportOrchestrator;

beforeAll(async () => {
	Container.get(WorkflowsConfig).ownersEnabled = true;
	await testModules.loadModules(['skills', 'agents', 'n8n-packages']);
	await testDb.init();
	registerSkillUsage();
	Container.get(ModuleRegistry).settings.set('agents', { enabled: true });
	await initNodeTypes({
		'n8n-nodes-base.executeWorkflowTrigger': { type: new ExecuteWorkflowTrigger(), sourcePath: '' },
		'n8n-nodes-base.scheduleTrigger': { type: new ScheduleTrigger(), sourcePath: '' },
	});
	license.mockLicenseState(Container.get(LicenseState));
	license.setDefaults({
		features: ['feat:projectRole:admin', 'feat:folders'],
		quotas: { 'quota:maxTeamProjects': 100 },
	});
	expect(Container.get(PolicyCheckMetadata).getClasses()).toContain(AgentDefinitionSaveCheck);
	Container.get(PolicyEnforcementService).setImplementation(Container.get(PolicyDecisionService));
	agents = Container.get(AgentRepository);
	tasks = Container.get(AgentTaskRepository);
	orchestrator = Container.get(ImportOrchestrator);
	owner = await createOwner();
	project = await createTeamProject('Destination', owner);
}, 60_000);

beforeEach(async () => {
	await agents.delete({});
	// Skills belong to projects and outlive their Agents.
	await deleteAllSkills();
	await testDb.truncate([
		'Folder',
		'WorkflowEntity',
		'WorkflowHistory',
		'SharedWorkflow',
		'CredentialsEntity',
		'SharedCredentials',
	]);
	denySaves = false;
	deniedPublishName = undefined;
	license.reset();
	vi.clearAllMocks();
	vi.spyOn(Container.get(AiGatewayService), 'getCredentialTypeForProviderCached').mockReturnValue(
		'openAiApi',
	);
	vi.spyOn(Container.get(AgentTaskService), 'requestReconcile').mockResolvedValue();
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => await testDb.terminate());

function source(fixture: AgentPackageFixture, index = 0) {
	const file = `${fixture.manifest.agents[index].target}/agent.json`;
	const agent = serializedAgentSchema.parse(fixture.files[file]);
	fixture.files[file] = agent;
	return agent;
}

function packageSkill(fixture: AgentPackageFixture, index = 0) {
	const file = `${fixture.manifest.skills[index].target}/skill.json`;
	const skill = serializedSkillSchema.parse(fixture.files[file]);
	fixture.files[file] = skill;
	return skill;
}

function fixture(wholeProject = false) {
	const result = wholeProject ? projectAgentsFixture() : looseAgentsFixture();
	delete result.manifest.requirements;
	for (const [index] of result.manifest.agents.entries()) {
		for (const [id, tool] of Object.entries(source(result, index).tools)) tool.descriptor.name = id;
	}
	return result;
}

function publishableFixture(wholeProject = false) {
	const input = fixture(wholeProject);
	for (const [index, entry] of input.manifest.agents.entries()) {
		const config = source(input, index).config!;
		Object.assign(config, {
			model: 'openai/gpt-4.1-mini',
			credential: AI_GATEWAY_MANAGED_TAG,
			instructions: 'Help with requests.',
			mcpServers: [],
		});
		config.tools![0].enabled = true;
		config.tasks![0].enabled = true;
		input.files[`${entry.target}/agent-metadata.json`] = {
			versionId: 'draft-version',
			publishedVersionId: 'draft-version',
		};
	}
	return input;
}

function addWorkflowTool(input: AgentPackageFixture) {
	const agent = source(input);
	const entry = { id: agent.id, name: 'Lookup', target: 'workflows/lookup', isArchived: false };
	input.manifest.workflows = [entry];
	input.files[`${entry.target}/workflow.json`] = serializedWorkflow({
		id: entry.id,
		name: entry.name,
		nodes: ['executeWorkflowTrigger', 'scheduleTrigger'].map((type) => ({
			id: type,
			name: type,
			type: `n8n-nodes-base.${type}`,
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		})),
	});
	input.files[`${entry.target}/workflow-metadata.json`] = {
		versionId: 'source-workflow-version',
		publishedVersionId: null,
	};
	agent.config!.tools!.push({ type: 'workflow', workflowId: entry.id, workflow: entry.name });
}

async function readerFor(input: AgentPackageFixture) {
	const writer = new TarPackageWriter();
	await writeAgentPackageFixture(writer, input);
	return new TarPackageReader(await streamToBuffer(writer.finalize()), new PackageImportConfig());
}

function request(overrides: Partial<ResolvedImportRequest> = {}): ResolvedImportRequest {
	return {
		...importPackageRequest({
			user: owner,
			packageBuffer: Buffer.alloc(0),
			projectId: project.id,
			conflictPolicy: 'new-version',
			folderConflictPolicy: 'merge',
		}),
		folderConflictPolicy: 'merge',
		...overrides,
	};
}

async function importSelected(
	input: AgentPackageFixture,
	overrides: Partial<ResolvedImportRequest> = {},
) {
	return await Container.get(WorkflowPackageImporter).import(
		request(overrides),
		await readerFor(input),
		input.manifest,
	);
}

/** The fixture gives each Agent one skill, `<agent id>_skill`. */
async function skillIdsOf(agentId: string) {
	return (await findSkillIds()).filter((id) => id === `${agentId}_skill`);
}

async function planFor(input: AgentPackageFixture, overrides: Partial<ResolvedImportRequest> = {}) {
	const reader = await readerFor(input);
	const parser = Container.get(N8nPackageParser);
	const options = request(overrides);
	return await orchestrator.plan({
		context: {
			user: options.user,
			projectId: options.projectId!,
			folderId: null,
			publicApi: false,
		},
		agents: await parser.getAgents(reader),
		skills: await parser.getSkills(reader),
		folders: [],
		workflows: await parser.getWorkflows(reader),
		options,
		credentialRequest: {
			requirements: [],
			matchingMode: 'id-only',
			missingMode: 'must-preexist',
			conflictPolicy: 'keep-existing',
			updateScope: { projectIds: new Set([options.projectId!]) },
		},
		dataTableRequest: {
			requirements: [],
			packageDataTables: [],
			matchingMode: 'by-id',
			missingMode: 'create',
			schemaConflictPolicy: 'keep-existing',
		},
		variableRequest: {
			requirements: [],
			missingMode: 'do-nothing',
			conflictPolicy: 'keep-existing',
		},
		tagRequest: { requirements: [], missingMode: 'create', conflictPolicy: 'skip' },
		checkRootPlacement: false,
	});
}

it('applies selected Agents with complete bodies, cycles, workflow bindings and credentials', async () => {
	vi.spyOn(Container.get(AiGatewayService), 'getCredentialTypeForProviderCached').mockReturnValue(
		'openAiApi',
	);
	const input = fixture();
	const first = source(input);
	const second = source(input, 1);
	for (const agent of [first, second]) {
		agent.config!.instructions = 'Help with requests.';
		agent.config!.mcpServers![0].url = 'https://example.com/mcp';
	}
	first.config!.model = 'openai/gpt-4.1-mini';
	first.config!.credential = 'source-model';
	first.config!.subAgents = { agents: [{ agentId: second.id }] };
	first.config!.integrations = [{ type: 'slack', credentialId: 'source-chat' }];
	first.config!.tools!.push({
		type: 'workflow',
		workflowId: first.id,
		workflow: 'Lookup',
		enabled: false,
	});
	second.config!.model = 'openai/gpt-4.1-mini';
	second.config!.credential = AI_GATEWAY_MANAGED_TAG;
	second.config!.subAgents = { agents: [{ agentId: first.id }] };
	input.manifest.workflows = [
		{ id: first.id, name: 'Lookup', target: 'workflows/lookup', isArchived: false },
	];
	input.files['workflows/lookup/workflow.json'] = serializedWorkflow({
		id: first.id,
		name: 'Lookup',
		nodes: [],
	});
	input.files['workflows/lookup/workflow-metadata.json'] = {
		versionId: 'source-workflow-version',
		publishedVersionId: null,
	};
	input.manifest.requirements = {
		credentials: [
			{ id: 'source-model', usedBy: [{ kind: 'agent', id: first.id }] },
			{
				id: 'source-chat',
				type: 'slackApi',
				name: 'Chat',
				usedBy: [{ kind: 'agent', id: first.id }],
			},
		],
	};
	const credential = await createCredentials(
		{ name: 'Model', type: 'openAiApi', data: '' },
		project,
	);
	const completion = Container.get(AgentSaveCompletionService);
	const definitionSaved = completion.definitionSaved.bind(completion);
	const observed = vi
		.spyOn(completion, 'definitionSaved')
		.mockImplementation(async (event, ...args) => {
			expect(await agents.findById(event.agent.id)).toMatchObject({
				id: event.agent.id,
				schema: event.agent.schema,
			});
			expect(await tasks.findByAgentId(event.agent.id)).toHaveLength(1);
			await definitionSaved(event, ...args);
		});
	const connect = vi.spyOn(Container.get(ChatIntegrationService), 'connect');
	const schedule = vi.spyOn(Container.get(AgentTaskService), 'registerEnabledForAgent');
	vi.spyOn(Container.get(UrlService), 'getInstanceBaseUrl').mockReturnValue(
		'https://example.com/n8n',
	);
	const original = structuredClone(input);
	const imported = await importSelected(input, {
		bindings: { credentials: new Map([['source-model', credential.id]]) },
		credentialMissingMode: 'create-stub',
	});
	const outcomes = imported.scopes[0].imported.agentOutcomes;
	expect(outcomes.map(({ status }) => status)).toEqual(['created', 'created']);
	const [saved, child] = outcomes.map(({ agent }) => agent);
	const workflow = imported.scopes[0].imported.workflowOutcomes[0].workflow;
	expect(saved.id).toBe(workflow.id);
	expect(saved).toMatchObject({
		id: first.id,
		tools: first.tools,
		availableInMCP: true,
		activeVersionId: null,
		ownerUserId: owner.id,
	});
	const importedSkills = await Container.get(AgentSkillRefsService).readDraft(saved, {});
	expect(importedSkills.skillRefs).toEqual(first.config!.skills);
	expect(Object.values(importedSkills.skills)).toEqual([packageSkill(input).skill]);
	expect(await findSkill(`${first.id}_skill`)).toMatchObject({
		projectId: project.id,
		source: 'import',
		createdById: owner.id,
	});
	expect(await findLatestSkillVersion(`${first.id}_skill`)).toMatchObject({
		frontmatter: { license: 'MIT' },
	});
	const childSkills = await Container.get(AgentSkillRefsService).readDraft(child, {});
	expect(childSkills.skillRefs).toEqual(second.config!.skills);
	expect(Object.values(childSkills.skills)).toEqual([packageSkill(input, 1).skill]);
	expect(saved.versionId).not.toBe('draft-version');
	expect(saved.schema).toMatchObject({
		credential: credential.id,
		subAgents: { agents: [{ agentId: child.id }] },
		tools: expect.arrayContaining([expect.objectContaining({ workflowId: workflow.id })]),
	});
	expect(child.schema).toMatchObject({
		credential: AI_GATEWAY_MANAGED_TAG,
		subAgents: { agents: [{ agentId: saved.id }] },
	});
	const [savedTask] = await tasks.findByAgentId(saved.id);
	expect(savedTask).toMatchObject({
		id: `${first.id}_task`,
		...first.tasks[`${first.id}_task`],
	});
	expect(saved.schema!.tasks![0].id).toBe(savedTask.id);
	// A channel credential never connects an imported channel, so the import does not stub it.
	expect(await Container.get(CredentialsRepository).findOneBy({ id: 'source-chat' })).toBeNull();
	expect(saved.integrations).toEqual([{ type: 'slack', credentialId: '' }]);
	expect(outcomes[0]).toMatchObject({
		blockedFromPublish: 'channel-setup-required',
		channels: [
			{
				type: 'slack',
				status: 'setup-required',
				reason: 'new-channel',
				setupUrl: `https://example.com/n8n/projects/${project.id}/agents/${first.id}`,
			},
		],
	});
	expect(await Container.get(DataSource).getRepository(AgentHistory).count()).toBe(2);
	expect(observed).toHaveBeenCalledTimes(2);
	expect(runtimes.clearRuntimes).not.toHaveBeenCalled();
	expect(broadcaster.notify).toHaveBeenCalled();
	expect(connect).not.toHaveBeenCalled();
	expect(schedule).not.toHaveBeenCalled();
	const setupCompleted = telemetry.track.mock.calls.filter(([event]) =>
		Object.is(event, TELEMETRY_EVENT.AGENTS.AGENT_SETUP_COMPLETED),
	);
	// The channel of the first Agent still needs setup, so only the child is complete.
	expect(setupCompleted).toEqual([
		[
			TELEMETRY_EVENT.AGENTS.AGENT_SETUP_COMPLETED,
			expect.objectContaining({ agent_id: child.id, project_id: project.id, user_id: owner.id }),
		],
	]);
	expect(await agents.findById(saved.id)).toMatchObject({ setupCompletedAt: null });
	expect(await agents.findById(child.id)).toMatchObject({ setupCompletedAt: expect.any(Date) });
	for (const agent of [saved, child]) {
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
			expect.objectContaining({ agent_id: agent.id, event_version: '3' }),
		);
	}
	expect(input).toEqual(original);
});

it.each(['project', 'instance'] as const)(
	'imports a copy of a skill whose ID belongs to another %s',
	async (scope) => {
		const input = fixture();
		input.manifest.agents.splice(1);
		const elsewhere = await createTeamProject('Elsewhere', owner);
		await createSkill({
			id: 'support_source_skill',
			projectId: scope === 'project' ? elsewhere.id : null,
			createdById: owner.id,
			content: {
				name: 'Existing skill',
				description: 'Keep this skill.',
				instructions: 'Keep these instructions.',
			},
		});
		const before = await findLatestSkillVersion('support_source_skill');
		await importSelected(input);
		expect(await findLatestSkillVersion('support_source_skill')).toEqual(before);
		const refs = await Container.get(AgentSkillRefsService).refsForDraft(
			{ id: 'support_source' },
			{},
		);
		expect(refs).toEqual([
			{ type: 'skill', id: expect.not.stringMatching('support_source_skill') },
		]);
		const copyId = refs[0].id;
		expect(await findSkill(copyId)).toMatchObject({ projectId: project.id, source: 'import' });
		const { name, description, instructions } = packageSkill(input).skill;
		expect(await findLatestSkillVersion(copyId)).toMatchObject({
			version: 1,
			name,
			description,
			instructions,
		});
		const skillIds = await findSkillIds();
		await importSelected(input);
		expect(await findSkillIds()).toEqual(skillIds);
		expect(await findLatestSkillVersion(copyId)).toMatchObject({ version: 1 });
		// The import must find the copy again after the deletion of the original skill.
		await deleteSkill('support_source_skill');
		await importSelected(input);
		expect(await findSkillIds()).toEqual(skillIds.filter((id) => id !== 'support_source_skill'));
		expect(
			await Container.get(AgentSkillRefsService).refsForDraft({ id: 'support_source' }, {}),
		).toEqual([{ type: 'skill', id: copyId }]);
		expect(await findLatestSkillVersion(copyId)).toMatchObject({ version: 1 });
		await agents.delete({});
		await deleteSkill(copyId);
	},
);

/** Turns the first Agent's skill into a shared skill that both Agents use. */
function shareSkill(input: AgentPackageFixture, scope: 'project' | 'instance') {
	const skill = packageSkill(input);
	skill.scope = scope;
	source(input, 1).config!.skills = [{ type: 'skill', id: skill.id }];
	return skill;
}

it.each(['project', 'instance'] as const)(
	'creates a %s skill once for two Agents and keeps its scope',
	async (scope) => {
		const input = fixture();
		const skill = shareSkill(input, scope);
		await importSelected(input);
		expect(await findSkill(skill.id)).toMatchObject({
			projectId: scope === 'project' ? project.id : null,
			source: 'import',
		});
		expect(await findLatestSkillVersion(skill.id)).toMatchObject({
			version: 1,
			frontmatter: { license: 'MIT' },
		});
		const skillRefs = Container.get(AgentSkillRefsService);
		for (const id of ['support_source', 'research_source']) {
			expect(await skillRefs.refsForDraft({ id }, {})).toEqual([{ type: 'skill', id: skill.id }]);
		}
		await agents.delete({});
		await deleteSkill(skill.id);
	},
);

it('saves a changed project skill as a new version unless the Agents are skipped', async () => {
	const input = fixture();
	const skill = shareSkill(input, 'project');
	await importSelected(input);
	skill.skill.instructions = 'Changed instructions';
	await importSelected(input, { conflictPolicy: 'skip' });
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({
		version: 1,
		instructions: 'Read references/guide.md.',
	});
	telemetry.track.mockClear();
	await importSelected(input);
	expect(await findSkill(skill.id)).toMatchObject({ projectId: project.id });
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({
		version: 2,
		instructions: 'Changed instructions',
	});
	for (const agentId of ['support_source', 'research_source']) {
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
			expect.objectContaining({ agent_id: agentId, changed_parts: ['skills'] }),
		);
	}
	await agents.delete({});
	await deleteSkill(skill.id);
});

it('gives a new Agent to the member with the exported email, and reports an email without a match', async () => {
	const member = await createMember();
	await linkUserToProject(member, project, 'project:editor');
	const input = fixture();
	const [matched, unmatched] = input.manifest.agents;
	Object.assign(input.files[`${matched.target}/agent-metadata.json`] as object, {
		ownerEmail: member.email,
	});
	Object.assign(input.files[`${unmatched.target}/agent-metadata.json`] as object, {
		ownerEmail: 'unknown@example.com',
	});

	const { result } = await importSelected(input);

	expect((await agents.findOneByOrFail({ id: matched.id })).ownerUserId).toBe(member.id);
	expect((await agents.findOneByOrFail({ id: unmatched.id })).ownerUserId).toBe(owner.id);
	expect(result.agents.map(({ ownerUnmatched }) => ownerUnmatched)).toEqual([undefined, true]);
});

it('fails the Agent save when a kept skill was deleted after planning', async () => {
	const input = fixture();
	input.manifest.agents.splice(1);
	const skill = packageSkill(input);
	skill.scope = 'project';
	await createSkill({
		id: skill.id,
		projectId: project.id,
		createdById: owner.id,
		content: toSkillContent(skill.skill, skill.frontmatter),
	});
	const plan = await planFor(input);
	expect(plan.agentPlan!.skills!.shared).toEqual([]);
	await deleteSkill(skill.id);
	await expect(orchestrator.apply(plan)).rejects.toThrow(
		`Skills ${skill.id} no longer exist. Plan the import again.`,
	);
	expect(await agents.findByProjectId(project.id)).toEqual([]);
});

it('rechecks the skill permission before it writes a shared skill', async () => {
	const input = fixture();
	const skill = shareSkill(input, 'project');
	const member = await createMember();
	const scopes = ['agent:import', 'agent:read', 'agent:create', 'agent:update'];
	const allowed = await createCustomRoleWithScopeSlugs([...scopes, 'projectSkill:create'], {
		roleType: 'project',
	});
	await linkUserToProject(member, project, allowed.slug);
	const plan = await planFor(input, { user: member });
	expect(plan.blockingIssues).toEqual([]);
	const denied = await createCustomRoleWithScopeSlugs(scopes, { roleType: 'project' });
	await linkUserToProject(member, project, denied.slug);
	await expect(orchestrator.apply(plan)).rejects.toThrow(
		`You are not allowed to create or edit skills "${skill.skill.name}" (${skill.id}).`,
	);
	expect(await findSkill(skill.id)).toBeNull();
	expect(await agents.findByProjectId(project.id)).toEqual([]);
});

it('reuses destination IDs, replaces removed content, skips writes and preserves null configurations', async () => {
	const input = fixture();
	input.manifest.agents.splice(1);
	const first = source(input);
	const initial = (await importSelected(input)).scopes[0].imported.agentOutcomes[0].agent;
	telemetry.track.mockClear();
	const [task] = await tasks.findByAgentId(initial.id);
	const history = Container.get(DataSource).getRepository(AgentHistory);
	const skillRefs = Container.get(AgentSkillRefsService);
	const initialSkills = await skillRefs.readDraft(initial, {});
	await agents.update(initial.id, { activeVersionId: initial.versionId });
	const skill = packageSkill(input);
	skill.skill.instructions = 'Promoted skill instructions';
	skill.skill.references = [];
	first.tasks[`${first.id}_task`].objective = 'Promoted task objective';
	const promoted = (await importSelected(input)).scopes[0].imported.agentOutcomes[0].agent;
	// The project skill save leaves the Agent unchanged. Only the Agent save raises the revision.
	expect(await agents.findById(initial.id)).toMatchObject({
		versionId: promoted.versionId,
		revision: initial.revision + 1,
	});
	// The skill save captures no Agent version. The Agent save captures one.
	expect(await history.count()).toBe(2);
	expect(
		await Container.get(AgentTaskSnapshotRepository).findByVersionId(promoted.versionId!),
	).toMatchObject([{ taskId: task.id, objective: 'Promoted task objective' }]);
	const promotedSkills = await skillRefs.readDraft(initial, {});
	expect(promotedSkills.skillRefs).toEqual(initialSkills.skillRefs);
	expect(promotedSkills.skills.support_source_skill.instructions).toBe(
		'Promoted skill instructions',
	);
	expect(promotedSkills.skills.support_source_skill).not.toHaveProperty('references');
	expect(await skillRefs.readVersion({ versionId: initial.versionId! }, {})).toEqual(initialSkills);
	await importSelected(input);
	expect(await findLatestSkillVersion('support_source_skill')).toMatchObject({ version: 2 });
	await tasks.insert({
		id: 'destination-only-task',
		agentId: initial.id,
		name: 'Remove',
		objective: '',
		cronExpression: '0 8 * * *',
	});
	first.tools = {};
	first.config!.skills = [];
	first.config!.tools = [];
	delete first.config!.mcpServers;
	first.tasks[`${first.id}_task`].objective = 'Updated objective';
	first.availableInMCP = false;
	const schedule = vi.spyOn(Container.get(AgentTaskService), 'registerEnabledForAgent');
	const updated = (await importSelected(input)).scopes[0].imported.agentOutcomes[0];
	expect(updated).toMatchObject({
		status: 'updated',
		agent: {
			id: initial.id,
			activeVersionId: initial.versionId,
			tools: {},
			availableInMCP: false,
		},
	});
	expect(updated.agent.versionId).not.toBe(initial.versionId);
	expect(telemetry.track).toHaveBeenCalledWith(
		TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
		expect.objectContaining({ agent_id: initial.id, event_version: '2' }),
	);
	expect(telemetry.track).not.toHaveBeenCalledWith(
		TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
		expect.anything(),
	);
	expect(updated.agent.schema).not.toHaveProperty('mcpServers');
	expect(await Container.get(AgentSkillRefsService).readDraft(updated.agent, {})).toEqual({
		skillRefs: [],
		skills: {},
	});
	expect(await tasks.findByAgentId(initial.id)).toMatchObject([
		{ id: task.id, objective: 'Updated objective' },
	]);
	expect(await tasks.count()).toBe(1);
	expect(await history.count()).toBe(4);
	expect(await skillRefs.readVersion({ versionId: initial.versionId! }, {})).toEqual(initialSkills);
	expect(schedule).not.toHaveBeenCalled();
	const before = await agents.findById(initial.id);
	const completion = vi.spyOn(Container.get(AgentSaveCompletionService), 'definitionSaved');
	first.config!.instructions = 'Ignored';
	const skipped = (await importSelected(input, { conflictPolicy: 'skip' })).scopes[0].imported
		.agentOutcomes;
	expect(skipped).toMatchObject([{ status: 'skipped', agent: { id: initial.id } }]);
	expect(await agents.findById(initial.id)).toEqual(before);
	expect(completion).not.toHaveBeenCalled();
	first.config = null;
	first.tasks = {};
	await importSelected(input);
	expect(await agents.findById(initial.id)).toMatchObject({
		schema: null,
		integrations: [],
		tools: {},
		activeVersionId: initial.versionId,
	});
	expect(await tasks.findByAgentId(initial.id)).toEqual([]);
});

it('completes a committed update when the setup check fails', async () => {
	const input = fixture();
	input.manifest.agents.splice(1);
	const initial = (await importSelected(input)).scopes[0].imported.agentOutcomes[0].agent;
	source(input).config!.instructions = 'Updated instructions';
	vi.clearAllMocks();
	const setupCheck = vi
		.spyOn(Container.get(AgentSetupCompletionService), 'recordIfSetupComplete')
		.mockRejectedValueOnce(new Error('Setup check is unavailable'));
	await importSelected(input);
	expect(setupCheck.mock.calls[0]?.[0]).toMatchObject({
		id: initial.id,
		schema: { instructions: 'Updated instructions' },
	});
	expect(await agents.findById(initial.id)).toMatchObject({
		schema: { instructions: 'Updated instructions' },
	});
	expect(runtimes.clearRuntimes).toHaveBeenCalledWith(initial.id);
	expect(broadcaster.notify).toHaveBeenCalledWith(
		expect.objectContaining({ agentId: initial.id }),
		undefined,
	);
});

it('applies and publishes a project package after authorized project creation', async () => {
	const input = publishableFixture(true);
	const role = await createCustomRoleWithScopeSlugs(['project:create'], { roleType: 'global' });
	const user = await createUser({ role });
	const result = await Container.get(ProjectPackageImporter).import(
		request({
			user,
			projectId: undefined,
			publishingPolicy: 'match-source',
		}),
		await readerFor(input),
		input.manifest,
		'package-import',
	);
	expect(await Container.get(ProjectRepository).findOneBy({ id: 'project_source' })).toMatchObject({
		type: 'team',
	});
	expect(
		await Container.get(ProjectRelationRepository).findOne({
			where: { userId: user.id, projectId: 'project_source' },
			relations: ['role'],
		}),
	).toMatchObject({ role: { slug: 'project:admin' } });
	expect(result.scopes[0].imported.agentOutcomes).toHaveLength(2);
	expect(await agents.findByProjectId('project_source')).toHaveLength(2);
	expect(result.scopes[0].imported.workflowOutcomes).toHaveLength(1);
	expect(result.agentOutcomes.map(({ publishing }) => publishing)).toEqual([
		{ state: 'published' },
		{ state: 'published' },
	]);
	expect(await Container.get(DataSource).getRepository(AgentHistory).count()).toBe(2);
});

it('publishes workflows before an Agent cycle and snapshots the committed definitions', async () => {
	const input = publishableFixture();
	addWorkflowTool(input);
	const first = source(input);
	const second = source(input, 1);
	first.config!.subAgents = { agents: [{ agentId: second.id }] };
	second.config!.subAgents = { agents: [{ agentId: first.id }] };
	const snapshots = Container.get(AgentTaskSnapshotRepository);
	const reconciledTasks = new Map<string, string[]>();
	vi.spyOn(Container.get(AgentTaskService), 'requestReconcile').mockImplementation(async (id) => {
		const saved = await agents.findById(id);
		const published = saved?.activeVersionId
			? await snapshots.findByVersionId(saved.activeVersionId)
			: [];
		reconciledTasks.set(
			id,
			published.map(({ taskId }) => taskId),
		);
	});
	const imported = await importSelected(input, {
		publishingPolicy: 'publish-all',
	});
	expect(imported.result.workflows[0].publishing).toEqual({ state: 'published' });
	for (const [index, outcome] of imported.agentOutcomes.entries()) {
		const applied = imported.scopes[0].imported.agentOutcomes[index].agent;
		expect(outcome).toMatchObject({ status: 'created', publishing: { state: 'published' } });
		expect(applied.activeVersionId).toBeNull();
		expect(outcome.agent.activeVersionId).toBe(applied.versionId);
		expect(outcome.agent.revision).toBe(applied.revision);
		expect(outcome.agent.publicationRevision).toBe(applied.publicationRevision + 1);
		expect(
			await Container.get(AgentHistoryRepository).findByVersionAndAgentId(
				applied.versionId!,
				applied.id,
				{},
			),
		).toMatchObject({
			tools: applied.tools,
			publishedById: owner.id,
			schema: { credential: AI_GATEWAY_MANAGED_TAG, subAgents: applied.schema!.subAgents },
		});
		const skillRefs = Container.get(AgentSkillRefsService);
		expect(await skillRefs.readVersion({ versionId: applied.versionId! }, {})).toEqual(
			await skillRefs.readDraft(applied, {}),
		);
		const [task] = await tasks.findByAgentId(applied.id);
		expect(reconciledTasks.get(applied.id)).toEqual([task.id]);
		expect(await snapshots.findByVersionId(applied.versionId!)).toMatchObject([
			{
				taskId: task.id,
				enabled: true,
				name: task.name,
				objective: task.objective,
				cronExpression: task.cronExpression,
				timezone: task.timezone,
			},
		]);
	}
	expect(reconciledTasks.size).toBe(2);
	vi.spyOn(Container.get(WorkflowService), 'activateWorkflow').mockRejectedValueOnce(
		new Error('Workflow publication failed'),
	);
	const updated = await importSelected(input, {
		publishingPolicy: 'publish-all',
	});
	expect(updated.result.workflows[0].publishing.state).toBe('failed');
	expect(updated.agentOutcomes.map(({ publishing }) => publishing)).toEqual([
		{ state: 'published' },
		{ state: 'published' },
	]);
});

it('keeps source version semantics and skips publication for skipped Agents', async () => {
	const input = publishableFixture();
	input.manifest.agents.splice(1);
	const initial = await importSelected(input);
	expect(initial.agentOutcomes[0].publishing).toEqual({ state: 'unchanged' });
	const matched = await importSelected(input, {
		publishingPolicy: 'match-source',
	});
	expect(matched.agentOutcomes[0].publishing).toEqual({ state: 'published' });
	const republished = await importSelected(input);
	expect(republished.agentOutcomes[0].publishing).toEqual({ state: 'published' });
	const published = republished.agentOutcomes[0].agent;
	input.files[`${input.manifest.agents[0].target}/agent-metadata.json`] = {
		versionId: 'selected-draft',
		publishedVersionId: 'absent-published-version',
	};
	for (const policy of ['preserve-published-state', 'match-source'] as const) {
		const result = await importSelected(input, {
			publishingPolicy: policy,
		});
		expect(result.agentOutcomes[0]).toMatchObject({
			status: 'updated',
			agent: { activeVersionId: published.activeVersionId },
			publishing: { state: 'unchanged' },
		});
	}
	const before = await agents.findById(published.id);
	const skipped = await importSelected(input, {
		conflictPolicy: 'skip',
		publishingPolicy: 'unpublish-all',
	});
	expect(skipped.agentOutcomes[0]).toMatchObject({
		status: 'skipped',
		publishing: { state: 'unchanged' },
	});
	expect(await agents.findById(published.id)).toEqual(before);
	expect(await Container.get(DataSource).getRepository(AgentHistory).count()).toBe(5);
	expect(Container.get(AgentTaskService).requestReconcile).toHaveBeenCalledTimes(2);
	input.files[`${input.manifest.agents[0].target}/agent-metadata.json`] = {
		versionId: 'draft-version',
		publishedVersionId: null,
	};
	const unpublished = await importSelected(input, {
		publishingPolicy: 'match-source',
	});
	expect(unpublished.agentOutcomes[0]).toMatchObject({
		agent: { activeVersionId: null },
		publishing: { state: 'unpublished' },
	});
});

it('archives and restores a matched Agent to match the package', async () => {
	const input = publishableFixture();
	input.manifest.agents.splice(1);
	const published = await importSelected(input, { publishingPolicy: 'match-source' });
	expect(published.agentOutcomes[0].agent).toMatchObject({ isArchived: false });
	expect(published.agentOutcomes[0].agent.activeVersionId).not.toBeNull();

	const publishService = Container.get(AgentPublishService);
	const archiveSpy = vi.spyOn(publishService, 'archiveAgent');
	const unarchiveSpy = vi.spyOn(publishService, 'unarchiveAgent');
	const ctx: OperationContext = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };

	source(input).isArchived = true;
	const archived = await importSelected(input, { publishingPolicy: 'match-source', ctx });
	expect(archiveSpy.mock.calls[0][5]).toBe(ctx);
	expect(archived.agentOutcomes[0]).toMatchObject({
		status: 'updated',
		agent: { isArchived: true, activeVersionId: null },
		publishing: { state: 'unchanged' },
	});

	// An import replaces the definition of an agent that stays archived.
	source(input).name = 'Renamed while archived';
	const updated = await importSelected(input);
	expect(updated.agentOutcomes[0].agent).toMatchObject({ isArchived: true });

	source(input).isArchived = false;
	const restored = await importSelected(input, {
		publishingPolicy: 'preserve-published-state',
		ctx,
	});
	expect(unarchiveSpy.mock.calls[0][4]).toBe(ctx);
	expect(restored.agentOutcomes[0].agent).toMatchObject({
		isArchived: false,
		activeVersionId: null,
	});
});

describe('channels', () => {
	const slackSettings = { messagingExperience: 'agent', onlyRespondWhenMentioned: true } as const;

	/** Publish the Agent, then connect Slack on the destination as the channel UI would. */
	async function publishWithDestinationSlack(input: AgentPackageFixture) {
		const initial = await importSelected(input, { publishingPolicy: 'publish-all' });
		const published = initial.agentOutcomes[0].agent;
		expect(published.activeVersionId).not.toBeNull();
		const slack = await createCredentials(
			{ id: 'destination-slack', name: 'Slack', type: 'slackApi', data: '' },
			project,
		);
		await agents.update(published.id, {
			integrations: [{ type: 'slack', credentialId: slack.id }],
		});
		return published;
	}

	function withSourceSlack(input: AgentPackageFixture) {
		const agent = source(input);
		agent.config!.integrations = [
			{ type: 'slack', credentialId: 'source-slack', settings: slackSettings },
		];
		input.manifest.requirements = {
			credentials: [
				{
					id: 'source-slack',
					name: 'Source Slack',
					type: 'slackApi',
					usedBy: [{ kind: 'agent', id: agent.id }],
				},
			],
		};
		return agent;
	}

	it('reuses the destination connection when publication fails or stays unchanged', async () => {
		const input = publishableFixture();
		input.manifest.agents.splice(1);
		const published = await publishWithDestinationSlack(input);
		withSourceSlack(input);
		const disconnect = vi.spyOn(Container.get(ChatIntegrationService), 'disconnect');
		deniedPublishName = published.name;

		const failed = await importSelected(input, {
			credentialMissingMode: 'create-stub',
			publishingPolicy: 'publish-all',
		});
		input.files[`${input.manifest.agents[0].target}/agent-metadata.json`] = {
			versionId: 'selected-draft',
			publishedVersionId: 'absent-published-version',
		};
		const unchanged = await importSelected(input, { credentialMissingMode: 'create-stub' });

		expect(failed.agentOutcomes[0].publishing.state).toBe('failed');
		expect(unchanged.agentOutcomes[0].publishing).toEqual({ state: 'unchanged' });
		for (const imported of [failed, unchanged]) {
			expect(imported.agentOutcomes[0]).toMatchObject({
				status: 'updated',
				agent: { activeVersionId: published.activeVersionId },
				channels: [{ type: 'slack', status: 'reused' }],
			});
		}
		expect((await agents.findById(published.id))?.integrations).toEqual([
			{ type: 'slack', credentialId: 'destination-slack', settings: slackSettings },
		]);
		expect(disconnect).not.toHaveBeenCalled();
		expect(await Container.get(CredentialsRepository).findOneBy({ id: 'source-slack' })).toBeNull();
	});

	it('keeps the verified connection when a new channel blocks publication', async () => {
		const input = publishableFixture();
		input.manifest.agents.splice(1);
		const published = await publishWithDestinationSlack(input);
		const agent = withSourceSlack(input);
		agent.config!.integrations!.push({
			type: 'telegram',
			credentialId: 'source-telegram',
			settings: { accessMode: 'private', allowedUsers: ['alice'] },
		});
		const disconnect = vi.spyOn(Container.get(ChatIntegrationService), 'disconnect');

		const imported = await importSelected(input, { publishingPolicy: 'publish-all' });

		expect(imported.agentOutcomes[0]).toMatchObject({
			agent: { activeVersionId: published.activeVersionId },
			publishing: { state: 'unchanged', skippedPublishReason: 'channel-setup-required' },
			channels: [
				{ type: 'slack', status: 'reused' },
				{ type: 'telegram', status: 'setup-required', reason: 'new-channel' },
			],
		});
		expect((await agents.findById(published.id))?.integrations).toEqual([
			{ type: 'slack', credentialId: 'destination-slack', settings: slackSettings },
			{
				type: 'telegram',
				credentialId: '',
				settings: { accessMode: 'private', allowedUsers: ['alice'] },
			},
		]);
		expect(disconnect).not.toHaveBeenCalled();
	});

	it('does not set up a channel because the destination has the same credential', async () => {
		const input = publishableFixture();
		input.manifest.agents.splice(1);
		withSourceSlack(input);
		// The same credential ID exists here, for example on another instance with this Agent ID.
		await createCredentials(
			{ id: 'source-slack', name: 'Source Slack', type: 'slackApi', data: '' },
			project,
		);
		const connect = vi.spyOn(Container.get(ChatIntegrationService), 'connect');

		const imported = await importSelected(input, { publishingPolicy: 'publish-all' });

		expect(imported.agentOutcomes[0]).toMatchObject({
			status: 'created',
			publishing: { state: 'blocked', blockedReason: 'channel-setup-required' },
			channels: [{ type: 'slack', status: 'setup-required', reason: 'new-channel' }],
		});
		expect(imported.agentOutcomes[0].agent.integrations).toEqual([
			{ type: 'slack', credentialId: '', settings: slackSettings },
		]);
		expect(connect).not.toHaveBeenCalled();
	});
});

it.each([
	['stub-credential', false],
	['stub-credential', true],
	['missing-node-type', false],
	['missing-node-type', true],
] as const)(
	'reports %s with published=%s without blocking other consumers',
	async (reason, published) => {
		const input = publishableFixture();
		addWorkflowTool(input);
		let activeVersionId: string | null = null;
		if (published) {
			const initial = await importSelected(input, {
				publishingPolicy: 'publish-all',
			});
			activeVersionId = initial.agentOutcomes[0].agent.activeVersionId;
			expect(activeVersionId).not.toBeNull();
		}
		const first = source(input);
		first.config!.credential = 'missing-model';
		input.manifest.requirements = {
			credentials: [
				{
					id: 'missing-model',
					name: 'Model',
					type: 'openAiApi',
					usedBy: [{ kind: 'agent', id: first.id }],
				},
			],
		};
		if (reason === 'missing-node-type')
			first.config!.tools!.push({
				type: 'node',
				name: 'Missing tool',
				node: { nodeType: 'missing.node', nodeTypeVersion: 1, nodeParameters: {} },
			});
		const options = {
			credentialMissingMode: 'create-stub',
			missingNodeTypeMode: 'import-anyway',
		} as const;
		const imported = await importSelected(input, {
			...options,
			publishingPolicy: 'publish-all',
		});
		expect(imported.agentOutcomes[0].publishing).toEqual(
			published
				? { state: 'unchanged', skippedPublishReason: reason }
				: { state: 'blocked', blockedReason: reason },
		);
		expect(imported.agentOutcomes[0].agent.activeVersionId).toBe(activeVersionId);
		expect(imported.agentOutcomes[0].agent.schema!.credential).toBe('missing-model');
		expect(imported.agentOutcomes[1].publishing).toEqual({ state: 'published' });
		expect(imported.result.workflows[0].publishing).toEqual({ state: 'published' });
		if (published) {
			source(input).config!.credential = 'unpublish-model';
			input.manifest.requirements.credentials![0].id = 'unpublish-model';
			const unpublished = await importSelected(input, {
				...options,
				publishingPolicy: 'unpublish-all',
			});
			expect(unpublished.scopes[0].imported.agentOutcomes[0]).toMatchObject({
				blockedFromPublish: reason,
			});
			expect(unpublished.agentOutcomes[0]).toMatchObject({
				agent: { activeVersionId: null },
				publishing: { state: 'unpublished' },
			});
		}
	},
);

it.each(['publish', 'unpublish'] as const)(
	'rechecks the %s scope after definition application',
	async (action) => {
		const input = publishableFixture();
		if (action === 'unpublish')
			await importSelected(input, {
				publishingPolicy: 'publish-all',
			});
		const member = await createMember();
		const allowed = await createCustomRoleWithScopeSlugs(
			[
				'agent:import',
				'agent:read',
				'agent:create',
				'agent:update',
				'agent:publish',
				'agent:unpublish',
				// The package skills belong to the project.
				'projectSkill:read',
				'projectSkill:create',
				'projectSkill:update',
			],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, allowed.slug);
		const policy = action === 'publish' ? 'publish-all' : 'unpublish-all';
		const content = await orchestrator.apply(
			await planFor(input, {
				user: member,
				publishingPolicy: policy,
			}),
		);
		const denied = await createCustomRoleWithScopeSlugs(['agent:read'], { roleType: 'project' });
		await linkUserToProject(member, project, denied.slug);
		const before = await agents.findByProjectId(project.id);
		const result = await orchestrator.publishPackage({
			user: member,
			publicApi: false,
			content: [content],
			policy,
			subWorkflowRequirements: undefined,
		});
		expect(result.agentOutcomes.map(({ publishing }) => publishing)).toEqual([
			{ state: 'failed', error: expect.stringContaining('permission') },
			{ state: 'failed', error: expect.stringContaining('permission') },
		]);
		expect(await agents.findByProjectId(project.id)).toEqual(before);
	},
);

it.each(['publish', 'unpublish'] as const)(
	'reports a stale revision on %s and continues with other Agents',
	async (action) => {
		const input = publishableFixture();
		if (action === 'unpublish')
			await importSelected(input, {
				publishingPolicy: 'publish-all',
			});
		const policy = action === 'publish' ? 'publish-all' : 'unpublish-all';
		const content = await orchestrator.apply(await planFor(input, { publishingPolicy: policy }));
		const current = (await agents.findById(content.agentOutcomes[0].agent.id))!;
		current.name = 'Concurrent edit';
		await agents.saveDraftFenced(current);
		const before = await agents.findById(current.id);
		const result = await orchestrator.publishPackage({
			user: owner,
			publicApi: false,
			content: [content],
			policy,
			subWorkflowRequirements: undefined,
		});
		expect(result.agentOutcomes[0]).toMatchObject({
			agent: {
				name: 'Concurrent edit',
				revision: current.revision,
				activeVersionId: current.activeVersionId,
			},
			publishing: { state: 'failed', error: expect.stringContaining('modified concurrently') },
		});
		expect(await agents.findById(current.id)).toEqual(before);
		expect(result.agentOutcomes[1].publishing.state).toBe(
			action === 'publish' ? 'published' : 'unpublished',
		);
	},
);

it.each(['validation', 'policy', 'post-commit'] as const)(
	'retains imported definitions after a %s publication failure',
	async (failure) => {
		const warning = vi.spyOn(Container.get(Logger), 'warn');
		const input = publishableFixture();
		if (failure === 'validation') source(input).config!.instructions = '';
		const content = await orchestrator.apply(
			await planFor(input, {
				publishingPolicy: 'publish-all',
			}),
		);
		const saved = content.agentOutcomes[0].agent;
		if (failure === 'policy') deniedPublishName = saved.name;
		if (failure === 'post-commit')
			broadcaster.notify.mockImplementationOnce(() => {
				throw new Error('Broadcast failed: api_key=sample-key');
			});
		const result = await orchestrator.publishPackage({
			user: owner,
			publicApi: false,
			content: [content],
			policy: 'publish-all',
			subWorkflowRequirements: undefined,
		});
		expect(result.agentOutcomes[0].publishing.state).toBe('failed');
		expect(result.agentOutcomes[1].publishing).toEqual({ state: 'published' });
		const persisted = (await agents.findById(saved.id))!;
		expect(persisted.schema).toEqual(saved.schema);
		expect(persisted.activeVersionId).toBe(failure === 'post-commit' ? saved.versionId : null);
		expect(result.agentOutcomes[0].agent.activeVersionId).toBe(persisted.activeVersionId);
		if (failure === 'post-commit') {
			const expectedError = 'Broadcast failed: [REDACTED]';
			expect(result.agentOutcomes[0].publishing.error).toBe(expectedError);
			expect(warning).toHaveBeenCalledWith('Failed to apply publishing policy to imported Agent', {
				agentId: saved.id,
				action: 'publish',
				error: expectedError,
			});
		}
	},
);

it.each(['create', 'update'] as const)(
	'rolls back the current %s after a task write fails, and keeps earlier saves',
	async (action) => {
		const input = fixture();
		const options = { idPolicy: 'source' } as const;
		if (action === 'update') await importSelected(input, options);
		const first = source(input);
		const second = source(input, 1);
		first.config!.instructions = 'Keep this earlier save.';
		second.config!.instructions = 'Roll back this save.';
		second.tasks.research_source_task.objective = 'Changed objective';
		second.availableInMCP = true;
		const plan = await planFor(input, options);
		expect(plan.blockingIssues).toEqual([]);
		const beforeAgent = await agents.findById('research_source');
		const beforeTasks = await tasks.findByAgentId('research_source');
		const skillRefs = Container.get(AgentSkillRefsService);
		const beforeSkills = await skillRefs.readDraft({ id: 'research_source' }, {});
		const original = structuredClone(plan.agentPlan);
		const replace = tasks.replaceForAgent.bind(tasks);
		vi.spyOn(tasks, 'replaceForAgent').mockImplementation(async (...args) => {
			const changed = await replace(...args);
			if (args[0] === 'research_source') throw new Error('Task write failed');
			return changed;
		});
		const effects = vi.spyOn(Container.get(AgentSaveCompletionService), 'definitionSaved');
		await expect(orchestrator.apply(plan)).rejects.toThrow('Task write failed');
		expect(await agents.findById('research_source')).toEqual(beforeAgent);
		expect(await tasks.findByAgentId('research_source')).toEqual(beforeTasks);
		expect(await skillRefs.readDraft({ id: 'research_source' }, {})).toEqual(beforeSkills);
		// The project skills are written before the Agents, so the rollback keeps them.
		expect(await skillIdsOf('research_source')).toEqual(['research_source_skill']);
		expect(await agents.findById('support_source')).toMatchObject({
			schema: { instructions: 'Keep this earlier save.' },
		});
		expect(effects.mock.calls.map(([event]) => event.agent.id)).toEqual(['support_source']);
		expect(plan.agentPlan).toEqual(original);
	},
);

it('rejects a plan made before a concurrent draft change', async () => {
	const input = fixture();
	input.manifest.agents.splice(1);
	const saved = (await importSelected(input)).scopes[0].imported.agentOutcomes[0].agent;
	const plan = await planFor(input);
	const current = (await agents.findById(saved.id))!;
	current.name = 'Concurrent name';
	await agents.saveDraftFenced(current);
	const before = await agents.findById(saved.id);
	const effects = vi.spyOn(Container.get(AgentSaveCompletionService), 'definitionSaved');
	await expect(orchestrator.apply(plan)).rejects.toBeInstanceOf(ConflictError);
	expect(await agents.findById(saved.id)).toEqual(before);
	expect(effects).not.toHaveBeenCalled();
});

it('keeps a concurrent publication when applying a draft import', async () => {
	const input = publishableFixture();
	input.manifest.agents.splice(1);
	const saved = (await importSelected(input)).scopes[0].imported.agentOutcomes[0].agent;
	source(input).config!.instructions = 'Updated draft instructions.';
	const plan = await planFor(input);
	const { agent: published } = await Container.get(AgentPublishService).publishAgent(
		saved.id,
		project.id,
		owner,
		{ by: 'user', trigger: 'explicit' },
	);
	const imported = await orchestrator.apply(plan);
	const current = (await agents.findById(saved.id))!;
	expect(imported.agentOutcomes[0]).toMatchObject({ status: 'updated', publishingAction: 'noop' });
	expect(current).toMatchObject({
		schema: { instructions: 'Updated draft instructions.' },
		revision: saved.revision + 1,
		activeVersionId: saved.versionId,
		publicationRevision: published.publicationRevision,
	});
	expect(current.versionId).not.toBe(saved.versionId);
	expect(
		await Container.get(AgentHistoryRepository).findByVersionAndAgentId(
			saved.versionId!,
			saved.id,
			{},
		),
	).toMatchObject({ schema: saved.schema, tools: saved.tools });
});

it('keeps strict creation when a planned ID becomes occupied', async () => {
	const input = fixture();
	input.manifest.agents.splice(1);
	const plan = await planFor(input);
	const id = plan.agentPlan!.items[0].sourceAgentId;
	await createAgent({
		id,
		name: 'Concurrent Agent',
		projectId: project.id,
	});
	const before = await agents.findById(id);
	await expect(orchestrator.apply(plan)).rejects.toBeInstanceOf(ConflictError);
	expect(await agents.findById(id)).toEqual(before);
	expect(await tasks.findByAgentId(id)).toEqual([]);
});

it.each(['create', 'update'] as const)(
	'rechecks the %s project role before applying a plan',
	async (action) => {
		const input = fixture();
		input.manifest.agents.splice(1);
		if (action === 'update') await importSelected(input);
		const member = await createMember();
		const allowed = await createCustomRoleWithScopeSlugs(
			[
				'agent:import',
				'agent:read',
				'agent:create',
				'agent:update',
				'workflow:import',
				// The package skills belong to the project.
				'projectSkill:read',
				'projectSkill:create',
				'projectSkill:update',
			],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, allowed.slug);
		const plan = await planFor(input, { user: member });
		const denied = await createCustomRoleWithScopeSlugs(
			['agent:import', 'agent:read', 'workflow:import'],
			{
				roleType: 'project',
			},
		);
		await linkUserToProject(member, project, denied.slug);
		const before = await agents.findByProjectId(project.id);
		await expect(orchestrator.apply(plan)).rejects.toBeInstanceOf(ForbiddenError);
		expect(await agents.findByProjectId(project.id)).toEqual(before);
	},
);

it('rejects a static child workflow outside the destination project at save time', async () => {
	const input = fixture();
	input.manifest.agents.splice(1);
	const otherProject = await createTeamProject('Other destination', owner);
	const workflow = await createWorkflow(
		{ name: 'Lookup', nodes: [], connections: {} },
		otherProject,
	);
	const plan = await planFor(input);
	expect(plan.blockingIssues).toEqual([]);
	plan.agentPlan!.items[0].config!.tools!.push({
		type: 'node',
		name: 'Execute',
		enabled: false,
		node: {
			nodeType: 'n8n-nodes-base.executeWorkflow',
			nodeTypeVersion: 1,
			nodeParameters: { workflowId: { __rl: true, value: workflow.id, mode: 'id' } },
		},
	});
	await expect(orchestrator.apply(plan)).rejects.toThrow(
		`Workflow "${workflow.id}" is missing or inaccessible.`,
	);
	expect(await agents.findByProjectId(project.id)).toEqual([]);
	expect(await tasks.count()).toBe(0);
});

it.each(['body', 'task', 'credential', 'policy'] as const)(
	'runs the save-time %s check before any definition write',
	async (failure) => {
		const input = fixture();
		input.manifest.agents.splice(1);
		const plan = await planFor(input);
		const item = plan.agentPlan!.items[0];
		if (failure === 'body') item.tools = {};
		else if (failure === 'task')
			item.tasks[Object.keys(item.tasks)[0]].cronExpression = 'invalid cron';
		else if (failure === 'credential') {
			item.config!.model = 'openai/gpt-4.1-mini';
			item.config!.credential = 'unavailable';
		} else denySaves = true;
		const effects = vi.spyOn(Container.get(AgentSaveCompletionService), 'definitionSaved');
		const apply = orchestrator.apply(plan);
		if (failure === 'policy') await expect(apply).rejects.toBeInstanceOf(PolicyViolationError);
		else await expect(apply).rejects.toThrow(/without a body|cron|missing or inaccessible/i);
		expect(await agents.findByProjectId(project.id)).toEqual([]);
		expect(await tasks.count()).toBe(0);
		expect(effects).not.toHaveBeenCalled();
	},
);

function folderPlacementFixture(atRoot = false) {
	const input = fixture(true);
	const prefix = 'projects/operations';
	const sourceProject = input.manifest.projects![0];
	sourceProject.id = project.id;
	input.files[`${prefix}/project.json`] = { id: project.id, name: project.name };
	input.manifest.folders = [
		{ id: 'agent-parent', name: 'Team', target: `${prefix}/folders/team` },
		{ id: 'agent-child', name: 'Support', target: `${prefix}/folders/team/support` },
		{ id: 'agent-empty', name: 'Empty', target: `${prefix}/folders/empty` },
	];

	for (const entry of input.manifest.folders) {
		input.files[`${entry.target}/folder.json`] = {
			id: entry.id,
			name: entry.name,
			parentFolderId: entry.id === 'agent-child' ? 'agent-parent' : null,
			resourceType: 'agent',
		};
	}

	if (atRoot) {
		return input;
	}

	const entry = input.manifest.agents[0];
	const previousTarget = entry.target;
	entry.target = `${prefix}/folders/team/support/agents/support`;

	for (const file of ['agent.json', 'agent-metadata.json']) {
		input.files[`${entry.target}/${file}`] = input.files[`${previousTarget}/${file}`];
		delete input.files[`${previousTarget}/${file}`];
	}

	return input;
}

it('imports Agent placement and empty folders and preserves additional Agent resources on overwrite', async () => {
	const input = folderPlacementFixture();
	const entry = input.manifest.agents[0];

	const importer = Container.get(ProjectPackageImporter);
	const options = request({
		projectId: undefined,
		projectConflictPolicy: 'overwrite',
		overwriteDeletionPolicy: 'hard-delete',
	});
	await importer.import(options, await readerFor(input), input.manifest, 'package-import');

	expect(await agents.findById(entry.id)).toMatchObject({ parentFolderId: 'agent-child' });
	const folders = Container.get(FolderRepository);
	expect(await folders.findOneByOrFail({ id: 'agent-empty' })).toMatchObject({
		resourceType: 'agent',
		parentFolderId: null,
	});
	await folders.save({
		id: 'additional-agent-folder',
		name: 'Keep',
		resourceType: 'agent',
		homeProject: project,
	});
	await createAgent({
		id: 'additional-agent',
		name: 'Keep',
		projectId: project.id,
		parentFolderId: 'additional-agent-folder',
	});
	await importer.import(options, await readerFor(input), input.manifest, 'package-import');

	expect(await agents.findById('additional-agent')).toMatchObject({
		parentFolderId: 'additional-agent-folder',
	});
	expect(await folders.existsBy({ id: 'additional-agent-folder' })).toBe(true);
	expect(await agents.findById(entry.id)).toMatchObject({ parentFolderId: 'agent-child' });
});

describe.each([false, true])('Agent placement import (project root: %s)', (atRoot) => {
	it.each([undefined, 'fail', 'follow-package'] as const)(
		'honors the %s layout policy when updating an Agent',
		async (layoutConflictPolicy) => {
			const input = folderPlacementFixture(atRoot);
			const importer = Container.get(ProjectPackageImporter);
			const options = request({ projectId: undefined });
			await importer.import(options, await readerFor(input), input.manifest, 'package-import');

			const agent = source(input);
			const originalName = agent.name;
			const localFolder = await createFolder(project, { resourceType: 'agent' });
			await agents.update(agent.id, { parentFolderId: localFolder.id });
			agent.name = 'Updated Agent';
			agent.config!.name = 'Updated Agent';

			const result = importer.import(
				{ ...options, layoutConflictPolicy },
				await readerFor(input),
				input.manifest,
				'package-import',
			);

			if (layoutConflictPolicy === 'follow-package') {
				await result;

				expect(await agents.findById(agent.id)).toMatchObject({
					name: 'Updated Agent',
					parentFolderId: atRoot ? null : 'agent-child',
				});
			} else {
				await expect(result).rejects.toMatchObject({
					meta: {
						issues: expect.arrayContaining([
							expect.objectContaining({
								type: 'agent-invalid',
								sourceAgentId: agent.id,
								path: 'parentFolderId',
							}),
						]),
					},
				});

				expect(await agents.findById(agent.id)).toMatchObject({
					name: originalName,
					parentFolderId: localFolder.id,
				});
			}
		},
	);
});

it.each([undefined, 'follow-package'] as const)(
	'keeps local Agent placement when a loose import has no layout (%s)',
	async (layoutConflictPolicy) => {
		const input = fixture();
		await importSelected(input);

		const agent = source(input);
		const localFolder = await createFolder(project, { resourceType: 'agent' });
		await agents.update(agent.id, { parentFolderId: localFolder.id });
		agent.name = 'Updated Agent';
		agent.config!.name = 'Updated Agent';
		await importSelected(input, { layoutConflictPolicy });

		expect(await agents.findById(agent.id)).toMatchObject({
			name: 'Updated Agent',
			parentFolderId: localFolder.id,
		});
	},
);

it('keeps local Agent placement when the existing Agent is skipped', async () => {
	const input = folderPlacementFixture();
	const importer = Container.get(ProjectPackageImporter);
	const options = request({ projectId: undefined });
	await importer.import(options, await readerFor(input), input.manifest, 'package-import');

	const agent = source(input);
	const localFolder = await createFolder(project, { resourceType: 'agent' });
	await agents.update(agent.id, { parentFolderId: localFolder.id });
	await importer.import(
		{ ...options, conflictPolicy: 'skip' },
		await readerFor(input),
		input.manifest,
		'package-import',
	);

	expect(await agents.findById(agent.id)).toMatchObject({ parentFolderId: localFolder.id });
});

it('round-trips nested Agent placement and empty folders through the archive API', async () => {
	const parent = await createFolder(project, { name: 'Team', resourceType: 'agent' });
	const child = await createFolder(project, {
		name: 'Support',
		resourceType: 'agent',
		parentFolder: parent,
	});
	const empty = await createFolder(project, { name: 'Empty', resourceType: 'agent' });
	const agent = await createAgent({
		id: 'roundtrip-agent',
		name: 'Support Agent',
		projectId: project.id,
		parentFolderId: child.id,
		schema: null,
	});
	const service = Container.get(N8nPackagesService);
	const exported = await service.exportPackage({ user: owner, projectIds: [project.id] });
	const packageBuffer = await streamToBuffer(exported.stream);
	await agents.delete({ id: agent.id });
	const folders = Container.get(FolderRepository);
	await folders.delete({ id: parent.id });
	await folders.delete({ id: empty.id });

	const imported = await service.importPackage(
		importPackageRequest({ user: owner, packageBuffer }),
	);

	for (const [folder, parentFolderId] of [
		[parent, null],
		[child, parent.id],
		[empty, null],
	] as const) {
		expect(await folders.findOneByOrFail({ id: folder.id })).toMatchObject({
			name: folder.name,
			resourceType: 'agent',
			parentFolderId,
		});
	}

	expect(await agents.findById(agent.id)).toMatchObject({
		name: agent.name,
		parentFolderId: child.id,
	});
	expect(imported.counts.agents).toMatchObject({ created: 1 });
});
