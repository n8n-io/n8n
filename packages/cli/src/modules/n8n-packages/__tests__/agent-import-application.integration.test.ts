import { ModuleRegistry, LicenseState, Logger } from '@n8n/backend-common';
import { AI_GATEWAY_MANAGED_TAG, ImportResultDto } from '@n8n/api-types';
import { UrlService, TelemetryProxy, ProjectScopeService } from '@n8n/backend-services';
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
import { Container } from '@n8n/di';
import { ConflictError, ForbiddenError } from '@n8n/errors';
import type { SecurityContext } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { DataSource } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';
import { ExecuteWorkflowTrigger } from 'n8n-nodes-base/nodes/ExecuteWorkflow/ExecuteWorkflowTrigger/ExecuteWorkflowTrigger.node';
import { ScheduleTrigger } from 'n8n-nodes-base/nodes/Schedule/ScheduleTrigger.node';

import { SkillService, getSkillHash } from '@n8n/backend-module-skills';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { CredentialTypes } from '@/credential-types';
import { AgentPublishService } from '@/modules/agents/agent-publish.service';
import { AgentSaveCompletionService } from '@/modules/agents/agent-save-completion.service';
import { AgentSetupCompletionService } from '@/modules/agents/agent-setup-completion.service';
import { AgentsService } from '@/modules/agents/agents.service';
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
	findSkillVersions,
	readSkillTables,
	moveSkill,
	linkSkill,
	createSkillVersion,
} from '@n8n/backend-module-skills/testing';
import { AgentImporter } from '../entities/agent/agent-importer';
import { SkillSnapshotPlanner } from '../entities/skill/skill-snapshot-plan';
import { planSelectedSkills, applySelectedSkills } from '../engine/package-skill-plan';
import { packagedModules } from '@/modules/modules.manifest';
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
import { PackageSkillSnapshots } from '../engine/package-skill-snapshots';
import { ImportOrchestrator } from '../engine/import-orchestrator';
import { N8nPackageParser } from '../engine/n8n-package-parser';
import { ProjectPackageImporter } from '../engine/project-package-importer';
import { WorkflowPackageImporter } from '../engine/workflow-package-importer';
import { TarPackageReader } from '../io/tar/tar-package-reader';
import { TarPackageWriter } from '../io/tar/tar-package-writer';
import { PackageImportConfig } from '../n8n-packages.config';
import { N8nPackagesService } from '../n8n-packages.service';
import type { ResolvedImportRequest } from '../n8n-packages.types';
import { serializedVersionedSkillSchema } from '../spec/serialized/skill-snapshot.schema';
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
const broadcaster = mockInstance(AgentUpdateBroadcaster);
const telemetry = mockInstance(TelemetryProxy);
let owner: User;
let project: Project;
let agents: AgentRepository;
let tasks: AgentTaskRepository;
let orchestrator: ImportOrchestrator;

beforeAll(async () => {
	await testModules.loadModules(['skills', 'agents', 'n8n-packages'], packagedModules);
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
	const skill = serializedVersionedSkillSchema.parse(fixture.files[file]);
	fixture.files[file] = skill;
	return skill;
}

function reviseSkill(skill: ReturnType<typeof packageSkill>, instructions: string) {
	const versionId = '33333333-3333-4333-8333-333333333333';
	const current = skill.snapshots.find(
		(snapshot) => snapshot.versionId === skill.currentVersionId,
	)!;
	skill.currentVersionId = versionId;
	current.versionId = versionId;
	current.skill.instructions = instructions;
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
	const { agents, skills } = await parser.getAgentsAndSkills(reader, input.manifest);
	const plan = await orchestrator.plan({
		context: {
			user: options.user,
			projectId: options.projectId!,
			folderId: null,
			publicApi: false,
		},
		agents,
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
	const skillPlan = await planSelectedSkills(options, input.manifest, skills, [plan], {
		destinationProjectId: options.projectId,
	});
	return { ...plan, skillPlan, options };
}

async function applyPlan(plan: Awaited<ReturnType<typeof planFor>>) {
	const { agentSkillRefs } = await applySelectedSkills(
		plan.options,
		plan.skillPlan,
		[plan],
		'writes',
	);
	return await orchestrator.apply(plan, undefined, agentSkillRefs);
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
	});
	const importedSkills = await Container.get(AgentSkillRefsService).readDraft(saved, {});
	expect(importedSkills.skillRefs).toEqual(first.config!.skills);
	expect(Object.values(importedSkills.skills)).toEqual([packageSkill(input).snapshots[0].skill]);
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
	expect(Object.values(childSkills.skills)).toEqual([packageSkill(input, 1).snapshots[0].skill]);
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
			expect.objectContaining({ agent_id: agent.id, event_version: '4' }),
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
		const { name, description, instructions } = packageSkill(input).snapshots[0].skill;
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
	if (scope === 'instance') {
		const entry = input.manifest.skills[0];
		delete input.files[`${entry.target}/skill.json`];
		entry.target = `skills/${entry.id}`;
		input.files[`${entry.target}/skill.json`] = skill;
	}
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
	reviseSkill(skill, 'Changed instructions');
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
	const modifications = telemetry.track.mock.calls.filter(([event]) =>
		Object.is(event, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT),
	);
	expect(modifications).toHaveLength(2);
	for (const id of ['support_source', 'research_source']) {
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
			expect.objectContaining({ agent_id: id, changed_parts: ['skills'] }),
		);
		const draft = await Container.get(AgentSkillRefsService).readDraft({ id }, {});
		expect(draft.skillRefs).toEqual([{ type: 'skill', id: skill.id }]);
		expect(draft.skills[skill.id].instructions).toBe('Changed instructions');
	}
	await agents.delete({});
	await deleteSkill(skill.id);
});

it('fails the Agent save when a kept skill was deleted after planning', async () => {
	const input = fixture();
	input.manifest.agents.splice(1);
	const skill = packageSkill(input);
	const initial = await planFor(input);
	await applySelectedSkills(initial.options, initial.skillPlan, [initial], 'writes');
	const plan = await planFor(input);
	expect(plan.skillPlan?.outcomes).toMatchObject([{ status: 'unchanged' }]);
	await deleteSkill(skill.id);
	await expect(applyPlan(plan)).rejects.toThrow('changed after planning');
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
	await expect(applyPlan(plan)).rejects.toThrow('changed after planning');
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
	reviseSkill(skill, 'Promoted skill instructions');
	skill.snapshots[0].skill.references = [];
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
		await Container.get(AgentTaskSnapshotRepository).findByVersionId(promoted.versionId!, {}),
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
		expect.objectContaining({ agent_id: initial.id, event_version: '3' }),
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
			? await snapshots.findByVersionId(saved.activeVersionId, {})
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
		expect(await snapshots.findByVersionId(applied.versionId!, {})).toMatchObject([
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
		const content = await applyPlan(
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
		const content = await applyPlan(await planFor(input, { publishingPolicy: policy }));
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
		const content = await applyPlan(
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
		await expect(applyPlan(plan)).rejects.toThrow('Task write failed');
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
	await expect(applyPlan(plan)).rejects.toBeInstanceOf(ConflictError);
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
	const imported = await applyPlan(plan);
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
	await expect(applyPlan(plan)).rejects.toBeInstanceOf(ConflictError);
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
		await expect(applyPlan(plan)).rejects.toBeInstanceOf(ForbiddenError);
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
	await expect(applyPlan(plan)).rejects.toThrow(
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
		const apply = applyPlan(plan);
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

describe('Skill snapshot packages', () => {
	const oldVersionId = '11111111-1111-4111-8111-111111111111';
	const currentVersionId = '22222222-2222-4222-8222-222222222222';

	function snapshotsFixture(input = fixture(), scope: 'project' | 'instance' = 'project') {
		const projectTarget = input.manifest.projects?.[0]?.target ?? 'project';
		const target = scope === 'instance' ? 'skills/shared' : `${projectTarget}/skills/shared`;
		input.manifest.skills = [{ id: 'shared', name: 'Reference', target }];
		input.files[`${target}/skill.json`] = {
			id: 'shared',
			currentVersionId,
			snapshots: [oldVersionId, currentVersionId].map((versionId) => ({
				versionId,
				skill: {
					name: 'Reference',
					description: 'Reference information',
					instructions: versionId === oldVersionId ? 'Old instructions.' : 'Current instructions.',
				},
				frontmatter: null,
			})),
		};
		source(input, 0).config!.skills = [{ type: 'skill', id: 'shared', versionId: oldVersionId }];
		source(input, 1).config!.skills = [{ type: 'skill', id: 'shared' }];
		return input;
	}

	function twoSkillsFixture() {
		const input = snapshotsFixture();
		input.manifest.skills.push({ id: 'extra', name: 'Extra', target: 'project/skills/extra' });
		input.files['project/skills/extra/skill.json'] = {
			id: 'extra',
			currentVersionId: '44444444-4444-4444-8444-444444444444',
			snapshots: [
				{
					versionId: '44444444-4444-4444-8444-444444444444',
					skill: {
						name: 'Extra',
						description: 'Extra information',
						instructions: 'Extra instructions.',
					},
					frontmatter: null,
				},
			],
		};
		source(input, 1).config!.skills = [{ type: 'skill', id: 'extra' }];
		return input;
	}

	const existingAgent = async (name = 'Follower') =>
		await createAgent({ projectId: project.id, schema: { name, model: '', instructions: '' } });

	it.each([false, true])(
		'rejects missing format-1 Skills before writes (project: %s)',
		async (wholeProject) => {
			const input = snapshotsFixture(fixture(wholeProject));
			input.manifest.skills = [];
			const result = wholeProject
				? Container.get(ProjectPackageImporter).planImport(
						request(),
						await readerFor(input),
						input.manifest,
						'package-import',
						'check',
					)
				: importSelected(input);
			await expect(result).rejects.toMatchObject({
				httpStatusCode: 400,
				message: 'Agent "support_source" references missing Skill "shared".',
			});
			expect(await readSkillTables()).toEqual([[], [], []]);
			expect(await agents.count()).toBe(0);
		},
	);

	it.each(['whole', 'selection'])(
		'previews and applies format-1 Skills through the %s shared API',
		async (mode) => {
			const input = snapshotsFixture(fixture(true));
			input.manifest.agents = [];
			input.manifest.selectedSkillIds = ['shared'];
			const service = Container.get(N8nPackagesService);
			const planPackage = async (conflictPolicy: 'skip' | 'new-version' = 'new-version') =>
				mode === 'whole'
					? await service.planPackage(
							request({ projectId: undefined, conflictPolicy }),
							await readerFor(input),
							'check',
						)
					: await service.planPackageSelection(
							request({ projectId: undefined, conflictPolicy }),
							await readerFor(input),
							{
								selectedProjectId: input.manifest.projects![0].id,
								selectedWorkflowIds: [],
								selectedSkillIds: ['shared'],
							},
							'check',
						);
			const plan = await planPackage();
			expect(plan.issues).toEqual([]);
			expect(plan.skillPlan?.outcomes).toEqual([
				expect.objectContaining({ localId: 'shared', status: 'created', followingAgentCount: 0 }),
			]);
			expect(await readSkillTables()).toEqual([[], [], []]);
			const result = await service.applyPackagePlan(plan);
			expect(result.skills).toEqual([
				expect.objectContaining({ localId: 'shared', status: 'created', followingAgentCount: 0 }),
			]);
			expect(await findLatestSkillVersion('shared')).toMatchObject({
				version: 1,
				instructions: 'Current instructions.',
			});
			const follower = await createAgent({
				projectId: input.manifest.projects![0].id,
				schema: { name: 'Follower', model: '', instructions: '' },
			});
			await Container.get(AgentSkillRefsService).replaceDraftRefs(
				follower,
				[{ type: 'skill', id: 'shared' }],
				{},
			);
			const unchanged = await planPackage('skip');
			expect(unchanged.skillPlan?.outcomes).toEqual([
				expect.objectContaining({ localId: 'shared', status: 'unchanged', followingAgentCount: 0 }),
			]);
			expect((await service.applyPackagePlan(unchanged)).skills).toEqual([
				expect.objectContaining({ localId: 'shared', status: 'unchanged', followingAgentCount: 0 }),
			]);
			await createSkillVersion('shared', { name: 'Reference', instructions: 'Destination edit.' });
			const skipped = await planPackage('skip');
			expect(skipped.skillPlan?.outcomes).toEqual([
				expect.objectContaining({ status: 'skipped', followingAgentCount: 0 }),
			]);
			const kept = await service.applyPackagePlan(skipped);
			expect(kept.skills).toEqual([
				expect.objectContaining({ status: 'skipped', followingAgentCount: 0 }),
			]);
			expect(kept.counts.skills).toMatchObject({ skipped: 1, unchanged: 0, updated: 0 });
			const update = await planPackage();
			expect(update.skillPlan?.outcomes).toEqual([
				expect.objectContaining({ localId: 'shared', status: 'updated', followingAgentCount: 1 }),
			]);
			expect(await findLatestSkillVersion('shared')).toMatchObject({
				version: 2,
				instructions: 'Destination edit.',
			});
			const updated = await service.applyPackagePlan(update);
			expect(updated.counts.skills?.updated).toBe(1);
			expect(updated.skills).toEqual([
				expect.objectContaining({ localId: 'shared', status: 'updated', followingAgentCount: 1 }),
			]);
			expect(await findLatestSkillVersion('shared')).toMatchObject({
				version: 3,
				instructions: 'Current instructions.',
			});
		},
	);

	it('imports an Agent only into its own nested project', async () => {
		const input = fixture(true);
		input.manifest.skills = [];
		for (const index of [0, 1]) source(input, index).config!.skills = [];
		const nested = { id: 'nested_project', name: 'Nested', target: 'projects/operations/nested' };
		input.manifest.projects!.push(nested);
		input.files[`${nested.target}/project.json`] = { id: nested.id, name: nested.name };
		const agent = input.manifest.agents[1];
		const target = `${nested.target}/agents/research`;
		for (const file of ['agent.json', 'agent-metadata.json']) {
			input.files[`${target}/${file}`] = input.files[`${agent.target}/${file}`];
			delete input.files[`${agent.target}/${file}`];
		}
		agent.target = target;
		const service = Container.get(ProjectPackageImporter);

		const plan = await service.planImport(
			request({ projectId: undefined }),
			await readerFor(input),
			input.manifest,
			'package-import',
			'check',
		);
		expect(plan.issues).toEqual([]);
		expect(
			plan.scopes.map(({ plan: scope }) =>
				scope.agentPlan?.items.map(({ sourceAgentId }) => sourceAgentId),
			),
		).toEqual([['support_source'], ['research_source']]);
		const { result } = await service.applyPlan(plan);
		expect(result.counts.agents.created).toBe(2);
		expect(await agents.findById('support_source')).toMatchObject({ projectId: 'project_source' });
		expect(await agents.findById('research_source')).toMatchObject({ projectId: 'nested_project' });
	});

	it('omits Skill outcomes when a selection excludes all bundled Skills', async () => {
		const input = snapshotsFixture(fixture(true));
		input.manifest.agents = [];
		input.manifest.selectedSkillIds = ['shared'];
		const service = Container.get(N8nPackagesService);
		const plan = await service.planPackageSelection(
			request({ projectId: undefined }),
			await readerFor(input),
			{
				selectedProjectId: input.manifest.projects![0].id,
				selectedWorkflowIds: [],
				selectedSkillIds: [],
			},
			'check',
		);
		expect(plan.skillPlan).toBeUndefined();
		const result = await service.applyPackagePlan(plan);
		expect(result).not.toHaveProperty('skills');
		expect(result.counts).not.toHaveProperty('skills');
		expect(await readSkillTables()).toEqual([[], [], []]);
	});

	it('keeps the planned source pins unchanged after applying a project import', async () => {
		const input = snapshotsFixture(fixture(true));
		const importer = Container.get(ProjectPackageImporter);
		const reader = await readerFor(input);
		const readFile = vi.spyOn(reader, 'readFile');
		const plan = await importer.planImport(
			request({ projectId: undefined }),
			reader,
			input.manifest,
			'package-import',
			'check',
		);
		for (const entry of input.manifest.agents) {
			expect(
				readFile.mock.calls.filter(([path]) => path === `${entry.target}/agent.json`),
			).toHaveLength(1);
		}
		expect(plan.issues).toEqual([]);
		const plannedRefs = plan.scopes[0].plan.agentPlan!.items.map(({ config }) =>
			structuredClone(config!.skills),
		);
		const scope = plan.scopes[0].plan;
		await expect(
			Container.get(AgentImporter).apply(scope.input.context, scope.agentPlan!),
		).rejects.toThrow('Resolved Skill references are required');
		expect(await agents.count()).toBe(0);
		expect(await readSkillTables()).toEqual([[], [], []]);
		const { result } = await importer.applyPlan(plan);
		expect(result.agents[0].skillRefs).toEqual([
			{ type: 'skill', id: 'shared', versionId: expect.any(String) },
		]);
		expect(result.agents[0].skillRefs![0].versionId).not.toBe(oldVersionId);
		expect(plan.scopes[0].plan.agentPlan!.items.map(({ config }) => config!.skills)).toEqual(
			plannedRefs,
		);
	});

	it('matches multiple dependency identities in one batch before snapshot planning', async () => {
		const input = twoSkillsFixture();
		const scope = await planFor(input);
		const parser = Container.get(N8nPackageParser);
		const skills = await parser.getSkills(await readerFor(input));
		const lookups = vi.spyOn(Container.get(SkillService), 'findLatest');
		const plan = await Container.get(PackageSkillSnapshots).plan(
			request(),
			skills,
			[],
			[],
			[scope],
			{
				allowedProjectIds: new Set([project.id]),
			},
		);
		expect(plan.issues).toEqual([]);
		expect(plan.outcomes).toEqual([
			expect.objectContaining({ localId: 'shared', status: 'created' }),
			expect.objectContaining({ localId: 'extra', status: 'created' }),
		]);
		const identityLookups = lookups.mock.calls.filter(
			([ids]) => ids.includes('shared') || ids.includes('extra'),
		);
		expect(identityLookups).toHaveLength(2);
		for (const [ids] of identityLookups)
			expect(ids).toEqual(expect.arrayContaining(['shared', 'extra']));
		expect(await readSkillTables()).toEqual([[], [], []]);
	});

	it('does not replace a direct selection with an Agent dependency copy', async () => {
		const other = await createTeamProject('Other Skill owner', owner);
		await createSkill({ id: 'shared', projectId: other.id, content: { name: 'Reference' } });
		const before = await readSkillTables();
		await expect(
			importSelected(snapshotsFixture(), { skillIds: ['shared'] }),
		).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'skill-conflict',
						skillId: 'shared',
						message: 'The Skill identity belongs to another scope.',
					},
				],
			},
		});
		expect(await readSkillTables()).toEqual(before);
		expect(await agents.count()).toBe(0);
	});

	it('retains the original Agent error when all snapshots are unchanged', async () => {
		await importSelected(snapshotsFixture());
		const before = await readSkillTables();
		const error = new ConflictError('Agent changed after planning');
		vi.spyOn(Container.get(AgentImporter), 'apply').mockRejectedValueOnce(error);
		await expect(importSelected(snapshotsFixture())).rejects.toBe(error);
		expect(await readSkillTables()).toEqual(before);
	});

	it('reports a current Skill change only for the follower, once across retries', async () => {
		const input = snapshotsFixture();
		await importSelected(input);
		const skill = packageSkill(input);
		reviseSkill(skill, 'New current instructions.');
		telemetry.track.mockClear();
		await importSelected(input);
		await importSelected(input);
		expect(
			telemetry.track.mock.calls.filter(([event]) =>
				Object.is(event, TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT),
			),
		).toEqual([
			[
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.objectContaining({ agent_id: 'research_source', changed_parts: ['skills'] }),
			],
		]);
	});

	it('imports exact pins and followers with only the required saved snapshots', async () => {
		const { result } = await importSelected(snapshotsFixture());
		const refs = Container.get(AgentSkillRefsService);
		const pinned = await refs.refsForDraft({ id: 'support_source' }, {});
		const following = await refs.refsForDraft({ id: 'research_source' }, {});
		const service = Container.get(SkillService);
		const versions = await service.listVersions(owner, 'shared');
		expect(versions).toHaveLength(2);
		expect(await service.getVersion(owner, 'shared', 1)).toMatchObject({
			skill: { instructions: 'Old instructions.' },
		});
		expect(await service.getVersion(owner, 'shared', 2)).toMatchObject({
			skill: { instructions: 'Current instructions.' },
		});
		expect(pinned).toEqual([
			{ type: 'skill', id: 'shared', versionId: versions.find((v) => v.version === 1)!.id },
		]);
		expect(following).toEqual([{ type: 'skill', id: 'shared' }]);
		expect(ImportResultDto.schema.parse(result)).toMatchObject({
			agents: [{ skillRefs: pinned }, { skillRefs: following }],
			skills: result.skills,
		});
		expect(result.skills).toEqual([
			expect.objectContaining({
				sourceSkillId: 'shared',
				localId: 'shared',
				status: 'created',
				snapshots: expect.objectContaining({
					mappings: [
						{ originVersionId: oldVersionId, versionId: versions[1].id, version: 1 },
						{ originVersionId: currentVersionId, versionId: versions[0].id, version: 2 },
					],
					addedVersionIds: [versions[1].id, versions[0].id],
					currentVersionId: versions[0].id,
					preservationVersionId: null,
					copyPolicy: 'independent-unsynced',
				}),
			}),
		]);
	});

	it('imports distinct pins into one new Skill without a source current version', async () => {
		const input = snapshotsFixture();
		const skill = serializedVersionedSkillSchema.parse(
			input.files['project/skills/shared/skill.json'],
		);
		delete skill.currentVersionId;
		input.files['project/skills/shared/skill.json'] = skill;
		source(input, 1).config!.skills = [
			{ type: 'skill', id: 'shared', versionId: currentVersionId },
		];

		const { result } = await importSelected(input);
		const service = Container.get(SkillService);
		const first = await service.getVersion(owner, 'shared', 1);
		const second = await service.getVersion(owner, 'shared', 2);
		expect(first.skill.instructions).toBe('Old instructions.');
		expect(second.skill.instructions).toBe('Current instructions.');
		expect(result.agents.map(({ skillRefs }) => skillRefs)).toEqual([
			[{ type: 'skill', id: 'shared', versionId: first.id }],
			[{ type: 'skill', id: 'shared', versionId: second.id }],
		]);
		expect(result.skills?.[0].snapshots).toMatchObject({
			currentVersionId: second.id,
			preservationVersionId: null,
		});
		const before = await readSkillTables();
		const repeated = await importSelected(input);
		expect(repeated.result.skills?.[0].status).toBe('unchanged');
		expect(await readSkillTables()).toEqual(before);
	});

	it('keeps destination content current and reuses the imported pin on retry', async () => {
		const original = await createSkill({
			id: 'shared',
			projectId: project.id,
			content: { name: 'Reference', instructions: 'Production instructions.' },
		});
		const refs = Container.get(AgentSkillRefsService);
		const pinnedAgent = await existingAgent('Pinned');
		const follower = await existingAgent();
		await refs.replaceDraftRefs(
			pinnedAgent,
			[{ type: 'skill', id: 'shared', versionId: original.versionId }],
			{},
		);
		await refs.replaceDraftRefs(follower, [{ type: 'skill', id: 'shared' }], {});
		broadcaster.notify.mockClear();
		const { result } = await importSelected(snapshotsFixture(), { conflictPolicy: 'skip' });
		const service = Container.get(SkillService);
		const versions = await service.listVersions(owner, 'shared');
		expect(versions.map(({ version }) => version)).toEqual([3, 2, 1]);
		expect(broadcaster.notify).toHaveBeenCalledWith(
			expect.objectContaining({ agentId: follower.id }),
			undefined,
		);
		expect(broadcaster.notify).not.toHaveBeenCalledWith(
			expect.objectContaining({ agentId: pinnedAgent.id }),
			undefined,
		);
		expect(result.skills?.[0].followingAgentCount).toBe(1);
		expect(await refs.refsForDraft(pinnedAgent, {})).toEqual([
			{ type: 'skill', id: 'shared', versionId: original.versionId },
		]);
		expect(
			await refs.findSkillVersions(follower, await refs.refsForDraft(follower, {}), {}),
		).toMatchObject({ shared: { draft: 3, latest: 3, pinned: false } });
		expect(
			await refs.matchesDraftVersions(new Map([['shared', versions[0].id]]), { shared: 1 }, {}),
		).toBe(false);
		expect(
			await refs.matchesDraftVersions(new Map([['shared', versions[0].id]]), { shared: 3 }, {}),
		).toBe(true);
		expect(await service.getVersion(owner, 'shared', 1)).toMatchObject({
			id: original.versionId,
			skill: { instructions: 'Production instructions.' },
		});
		expect(await service.getVersion(owner, 'shared', 2)).toMatchObject({
			skill: { instructions: 'Old instructions.' },
		});
		expect(await service.getVersion(owner, 'shared', 3)).toMatchObject({
			skill: { instructions: 'Production instructions.' },
			versionNote: { system: { type: 'import-kept-current', previousVersion: 1 } },
		});
		expect(result.skills?.[0]).toMatchObject({
			status: 'updated',
			snapshots: {
				addedVersionIds: [versions[1].id, versions[0].id],
				preservationVersionId: versions[0].id,
				currentVersionId: versions[0].id,
			},
		});
		expect(
			await Container.get(AgentSkillRefsService).refsForDraft({ id: 'support_source' }, {}),
		).toEqual([{ type: 'skill', id: 'shared', versionId: versions[1].id }]);
		const before = await readSkillTables();
		await agents.delete({ id: 'support_source' });
		await agents.delete({ id: 'research_source' });
		const repeated = await importSelected(snapshotsFixture(), { conflictPolicy: 'skip' });
		expect(await readSkillTables()).toEqual(before);
		expect(repeated.result.skills?.[0]).toMatchObject({
			status: 'skipped',
			snapshots: {
				addedVersionIds: [],
				preservationVersionId: null,
				currentVersionId: versions[0].id,
			},
		});
	});

	it.each(['new', 'existing', 'created while planning'])(
		'keeps the correct current content for a single pin in a %s Skill',
		async (state) => {
			const input = snapshotsFixture();
			input.manifest.agents = input.manifest.agents.slice(0, 1);
			const skill = serializedVersionedSkillSchema.parse(
				input.files['project/skills/shared/skill.json'],
			);
			delete skill.currentVersionId;
			skill.snapshots = skill.snapshots.slice(0, 1);
			input.files['project/skills/shared/skill.json'] = skill;
			const createCurrent = async () =>
				await createSkill({
					id: 'shared',
					projectId: project.id,
					content: { name: 'Reference', instructions: 'Keep this.' },
				});
			if (state === 'existing') await createCurrent();
			if (state === 'created while planning') {
				const planner = Container.get(SkillSnapshotPlanner);
				const plan = planner.plan.bind(planner);
				vi.spyOn(planner, 'plan').mockImplementationOnce(async (...args) => {
					await createCurrent();
					return await plan(...args);
				});
			}
			const { result } = await importSelected(input, { conflictPolicy: 'skip' });
			expect(await findLatestSkillVersion('shared')).toMatchObject(
				state === 'new'
					? { version: 1, instructions: 'Old instructions.' }
					: { version: 3, instructions: 'Keep this.' },
			);
			const pin = await Container.get(SkillService).getVersion(
				owner,
				'shared',
				state === 'new' ? 1 : 2,
			);
			expect(pin.skill.instructions).toBe('Old instructions.');
			expect(result.agents[0].skillRefs).toEqual([
				{ type: 'skill', id: 'shared', versionId: pin.id },
			]);
		},
	);

	it.each(['project', 'instance'] as const)(
		'imports %s snapshots before capturing published Agent pins',
		async (scope) => {
			const input = snapshotsFixture(publishableFixture(true), scope);
			const entry = input.manifest.skills[0];
			const skill = serializedVersionedSkillSchema.parse(input.files[`${entry.target}/skill.json`]);
			input.manifest.projects!.push({
				id: 'other_project',
				name: 'Other',
				target: 'projects/other',
			});
			input.files['projects/other/project.json'] = { id: 'other_project', name: 'Other' };
			input.manifest.skills.unshift({ id: 'unused', name: 'Unused', target: 'skills/unused' });
			input.files['skills/unused/skill.json'] = { ...skill, id: 'unused' };

			const { result } = await Container.get(ProjectPackageImporter).import(
				request({ projectId: undefined, publishingPolicy: 'match-source' }),
				await readerFor(input),
				input.manifest,
				'package-import',
			);
			const versions = await Container.get(SkillService).listVersions(owner, 'shared');
			const refs = Container.get(AgentSkillRefsService);
			for (const [index, agent] of result.agents.entries()) {
				expect(agent.publishing.state).toBe('published');
				expect(
					await refs.matchesVersion(
						agent.activeVersionId!,
						new Map([['shared', versions[index === 0 ? 1 : 0].id]]),
						{},
					),
				).toBe(true);
			}
		},
	);

	it('copies a synced source into an editable independent Skill and reuses its identity', async () => {
		const sourceProject = await createTeamProject('Source', owner);
		await createSkill({
			id: 'shared',
			projectId: sourceProject.id,
			source: 'github',
			content: { name: 'Reference' },
		});
		await linkSkill('shared', { projectId: sourceProject.id, createdById: owner.id });
		const service = Container.get(SkillService);
		const { result } = await importSelected(snapshotsFixture());
		const copyId = result.skills![0].localId;
		expect(copyId).not.toBe('shared');
		expect(await service.isSourceManaged('shared')).toBe(true);
		expect(await service.isSourceManaged(copyId)).toBe(false);
		const latest = (await service.findLatest([copyId])).get(copyId)!;
		await service.update(owner, copyId, {
			instructions: 'Local edit.',
			baseSkillHash: getSkillHash(latest.skill),
		});
		expect(await findLatestSkillVersion(copyId)).toMatchObject({
			version: 3,
			instructions: 'Local edit.',
		});
		const again = await importSelected(snapshotsFixture(), {
			apiKeyScopes: ['agent:import', 'agent:read', 'agent:update', 'skill:update'],
		});
		expect(again.result.skills![0].localId).toBe(copyId);
		expect(await findLatestSkillVersion(copyId)).toMatchObject({
			version: 4,
			instructions: 'Current instructions.',
		});
		expect(again.result.agents[0].skillRefs).toEqual(result.agents[0].skillRefs);
		expect(await service.isSourceManaged('shared')).toBe(true);
		await moveSkill(copyId, (await createTeamProject('Other copy owner', owner)).id);
		const beforeCollision = await readSkillTables();
		await expect(importSelected(snapshotsFixture())).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'skill-conflict',
						skillId: 'shared',
						message: 'The destination Skill identity belongs to another scope.',
					},
				],
			},
		});
		expect(await readSkillTables()).toEqual(beforeCollision);
	});

	it.each(['permissions', 'update permission', 'synced destination', 'name collision'] as const)(
		'blocks %s before any snapshot write',
		async (reason) => {
			if (reason !== 'permissions') {
				const id = reason === 'name collision' ? 'unrelated' : 'shared';
				await createSkill({ id, projectId: project.id, content: { name: 'Reference' } });
				if (reason === 'synced destination')
					await linkSkill(id, { projectId: project.id, createdById: owner.id });
			}
			const before = await readSkillTables();
			const importing = importSelected(
				snapshotsFixture(),
				reason === 'permissions' || reason === 'update permission'
					? {
							apiKeyScopes: [
								'agent:import',
								'agent:read',
								'agent:create',
								...(reason === 'update permission' ? ['skill:create' as const] : []),
							],
						}
					: {},
			);
			if (reason === 'synced destination' || reason === 'name collision')
				await expect(importing).rejects.toMatchObject({
					meta: {
						issues: expect.arrayContaining([expect.objectContaining({ type: 'skill-conflict' })]),
					},
				});
			else await expect(importing).rejects.toThrow();
			expect(await readSkillTables()).toEqual(before);
			expect(await agents.count()).toBe(0);
		},
	);

	it('rolls back a failed snapshot batch before creating Agents', async () => {
		const service = Container.get(SkillService);
		const write = service.importSnapshots.bind(service);
		vi.spyOn(service, 'importSnapshots').mockImplementation(async (...args) => {
			const result = await write(...args);
			if (args[1].skillId === 'extra') throw new Error('Snapshot batch interrupted');
			return result;
		});
		const before = await readSkillTables();
		await expect(importSelected(twoSkillsFixture())).rejects.toThrow('Snapshot batch interrupted');
		expect(await readSkillTables()).toEqual(before);
		expect(await agents.count()).toBe(0);
	});

	it('imports a distinct Skill version with identical content only once across retries', async () => {
		const input = snapshotsFixture();
		source(input, 0).config!.skills = [
			{ type: 'skill', id: 'shared', versionId: currentVersionId },
		];
		const content = {
			name: 'Reference',
			description: 'Reference information',
			instructions: 'Current instructions.',
		};
		const original = await createSkill({ id: 'shared', projectId: project.id, content });
		vi.spyOn(tasks, 'replaceForAgent').mockRejectedValueOnce(new Error('Agent write failed'));
		await expect(importSelected(input)).rejects.toMatchObject({
			meta: {
				skills: [{ snapshots: { mappings: [{ originVersionId: currentVersionId, version: 2 }] } }],
			},
		});
		const history = await findSkillVersions('shared');
		expect(history).toMatchObject([
			{ id: original.versionId, version: 1, originVersionId: null },
			{ version: 2, originVersionId: currentVersionId, instructions: 'Current instructions.' },
		]);
		const versionId = history[1].id;

		const { result } = await importSelected(input);
		expect(await findSkillVersions('shared')).toEqual(history);
		expect(await findLatestSkillVersion('shared')).toMatchObject({ ...content, id: versionId });
		expect(result.skills).toMatchObject([
			{
				status: 'unchanged',
				snapshots: {
					mappings: [{ originVersionId: currentVersionId, versionId, version: 2 }],
					addedVersionIds: [],
					currentVersionId: versionId,
					preservationVersionId: null,
				},
			},
		]);
		expect(result.agents[0].skillRefs).toEqual([{ type: 'skill', id: 'shared', versionId }]);
	});

	it('reports committed snapshots when an Agent write fails and reuses them on retry', async () => {
		const failed = vi
			.spyOn(tasks, 'replaceForAgent')
			.mockRejectedValueOnce(new Error('Agent write failed'));
		await expect(importSelected(snapshotsFixture())).rejects.toMatchObject({
			meta: {
				skills: [
					expect.objectContaining({
						status: 'created',
						snapshots: expect.objectContaining({ addedVersionIds: expect.any(Array) }),
					}),
				],
				counts: { skills: { created: 1 } },
			},
		});
		const before = await readSkillTables();
		expect(await agents.count()).toBe(0);
		failed.mockRestore();
		const { result } = await importSelected(snapshotsFixture());
		expect(await readSkillTables()).toEqual(before);
		expect(result.skills![0]).toMatchObject({
			status: 'unchanged',
			snapshots: { addedVersionIds: [], preservationVersionId: null },
		});
		expect(result.agents).toHaveLength(2);
	});

	it('keeps a legacy Agent unchanged when its save fails after Skill imports commit', async () => {
		await createAgent({
			id: 'support_source',
			projectId: project.id,
			versionId: null,
			schema: { name: 'Support', model: '', instructions: 'Original instructions.' },
		});
		const before = await agents.findById('support_source');
		vi.spyOn(tasks, 'replaceForAgent').mockRejectedValueOnce(new Error('Agent write failed'));

		await expect(importSelected(snapshotsFixture())).rejects.toMatchObject({
			meta: { counts: { skills: { created: 1 } } },
		});

		expect(await agents.findById('support_source')).toEqual(before);
		expect(await Container.get(DataSource).getRepository(AgentHistory).count()).toBe(0);
		expect(await findLatestSkillVersion('shared')).toMatchObject({ version: 2 });
	});

	it('rejects a Skill changed after planning without replacing the concurrent edit', async () => {
		await createSkill({ id: 'shared', projectId: project.id, content: { name: 'Reference' } });
		const applier = Container.get(PackageSkillSnapshots);
		const apply = applier.apply.bind(applier);
		vi.spyOn(applier, 'apply').mockImplementationOnce(async (...args) => {
			await createSkillVersion('shared', { name: 'Reference', instructions: 'Concurrent edit.' });
			return await apply(...args);
		});
		await expect(importSelected(snapshotsFixture())).rejects.toThrow('changed after planning');
		expect(await findLatestSkillVersion('shared')).toMatchObject({
			version: 2,
			instructions: 'Concurrent edit.',
		});
		expect(await agents.count()).toBe(0);
	});

	it.each(['project', 'instance'] as const)(
		'imports a selected %s Skill through the archive service',
		async (scope) => {
			const input = snapshotsFixture(fixture(), scope);
			input.manifest.agents = [];
			input.manifest.selectedSkillIds = ['shared'];
			const writer = new TarPackageWriter();
			await writeAgentPackageFixture(writer, input);
			const inputRequest = importPackageRequest({
				user: owner,
				projectId: scope === 'instance' ? undefined : project.id,
				packageBuffer: await streamToBuffer(writer.finalize()),
				apiKeyScopes: ['skill:create'],
			});
			const service = Container.get(N8nPackagesService);
			await expect(service.importPackage(inputRequest)).rejects.toThrow();
			const result = await service.importPackage({
				...inputRequest,
				apiKeyScopes: ['skill:import', 'skill:create'],
			});
			expect(result.skills).toEqual([
				expect.objectContaining({
					projectId: scope === 'instance' ? null : project.id,
					status: 'created',
					snapshots: expect.objectContaining({
						mappings: [expect.objectContaining({ originVersionId: currentVersionId, version: 1 })],
					}),
				}),
			]);
			expect(await findLatestSkillVersion('shared')).toMatchObject({
				version: 1,
				instructions: 'Current instructions.',
			});
			expect(result.agents).toEqual([]);
		},
	);

	it('reuses snapshots with read access when Skill writes are disabled', async () => {
		const imported = await importSelected(twoSkillsFixture());
		const before = await readSkillTables();
		vi.spyOn(Container.get(SkillService), 'assertWritable').mockImplementation(() => {
			throw new ForbiddenError('Skill writes disabled');
		});
		const locks = vi.spyOn(Container.get(AgentsService), 'assertImportRevision');
		const refresh = vi.spyOn(Container.get(SkillService), 'refreshFollowingAgents');
		const { result } = await importSelected(twoSkillsFixture(), {
			apiKeyScopes: ['agent:import', 'agent:read', 'agent:update'],
		});
		expect(await readSkillTables()).toEqual(before);
		expect(result.skills?.map(({ status }) => status)).toEqual(['unchanged', 'unchanged']);
		expect(locks.mock.calls.map(([id]) => id)).toEqual(['research_source', 'support_source']);
		expect(refresh).not.toHaveBeenCalled();
		expect(result.agents[0].skillRefs).toEqual(imported.result.agents[0].skillRefs);
	});

	it.each(['revision', 'project', 'deletion'] as const)(
		'rejects an Agent %s change before adding Skill versions',
		async (change) => {
			await importSelected(snapshotsFixture());
			const before = await readSkillTables();
			const input = snapshotsFixture();
			const skill = serializedVersionedSkillSchema.parse(
				input.files['project/skills/shared/skill.json'],
			);
			skill.currentVersionId = skill.snapshots[1].versionId =
				'33333333-3333-4333-8333-333333333333';
			skill.snapshots[1].skill.instructions = 'New source instructions.';
			input.files['project/skills/shared/skill.json'] = skill;
			const applier = Container.get(PackageSkillSnapshots);
			const apply = applier.apply.bind(applier);
			vi.spyOn(applier, 'apply').mockImplementationOnce(async (...args) => {
				if (change === 'deletion') await agents.delete({ id: 'support_source' });
				else
					await agents.update(
						{ id: 'support_source' },
						change === 'revision'
							? { revision: 99 }
							: { projectId: (await createTeamProject('Moved', owner)).id },
					);
				return await apply(...args);
			});
			await expect(importSelected(input)).rejects.toThrow('Agent changed after import planning');
			expect(await readSkillTables()).toEqual(before);
		},
	);

	it('rechecks Agent permissions before saving snapshot dependencies', async () => {
		const applier = Container.get(PackageSkillSnapshots);
		const apply = applier.apply.bind(applier);
		vi.spyOn(applier, 'apply').mockImplementationOnce(async (...args) => {
			vi.spyOn(Container.get(ProjectScopeService), 'getProjectIds').mockResolvedValue([]);
			return await apply(...args);
		});
		const before = await readSkillTables();
		await expect(importSelected(snapshotsFixture())).rejects.toThrow('permission');
		expect(await readSkillTables()).toEqual(before);
		expect(await agents.count()).toBe(0);
	});

	it('does not import new snapshots referenced only by skipped Agents', async () => {
		await importSelected(snapshotsFixture());
		const before = await readSkillTables();
		const input = snapshotsFixture();
		const skill = serializedVersionedSkillSchema.parse(
			input.files['project/skills/shared/skill.json'],
		);
		const versionId = '33333333-3333-4333-8333-333333333333';
		skill.snapshots[0].versionId = versionId;
		input.files['project/skills/shared/skill.json'] = skill;
		source(input, 0).config!.skills = [{ type: 'skill', id: 'shared', versionId }];
		const { result } = await importSelected(input, { conflictPolicy: 'skip' });
		expect(await readSkillTables()).toEqual(before);
		expect(result).not.toHaveProperty('skills');
		expect(result.agents.map(({ status }) => status)).toEqual(['skipped', 'skipped']);
	});

	it('reports committed snapshots if notifying an existing follower fails', async () => {
		await createSkill({ id: 'shared', projectId: project.id, content: { name: 'Reference' } });
		const follower = await existingAgent();
		await Container.get(AgentSkillRefsService).replaceDraftRefs(
			follower,
			[{ type: 'skill', id: 'shared' }],
			{},
		);
		broadcaster.notify.mockImplementationOnce(() => {
			throw new Error('Notification failed');
		});
		await expect(importSelected(snapshotsFixture())).rejects.toMatchObject({
			meta: {
				skills: [
					expect.objectContaining({
						status: 'updated',
						snapshots: expect.objectContaining({ addedVersionIds: expect.any(Array) }),
					}),
				],
			},
		});
		expect(await findLatestSkillVersion('shared')).toMatchObject({
			version: 3,
			instructions: 'Current instructions.',
		});
		expect(broadcaster.notify).toHaveBeenCalledWith(
			expect.objectContaining({ agentId: follower.id }),
			undefined,
		);
		expect(await agents.count()).toBe(1);
	});

	it.each([
		{ workflow: false, fail: false },
		{ workflow: false, fail: true },
		{ workflow: true, fail: false },
		{ workflow: true, fail: true },
	])(
		'reports snapshot writes across removals (workflow: $workflow, failure: $fail)',
		async ({ workflow, fail }) => {
			const input = snapshotsFixture(fixture(), 'instance');
			if (workflow) addWorkflowTool(input);
			input.manifest.agents = [];
			input.manifest.selectedSkillIds = ['shared'];
			await createSkill({ id: 'removed', projectId: null, content: { name: 'Removed' } });
			if (fail)
				vi.spyOn(Container.get(SkillService), 'deleteChecked').mockRejectedValueOnce(
					new Error('Removal failed'),
				);
			const result = importSelected(input, {
				projectId: workflow ? project.id : undefined,
				skillIds: ['shared'],
				deletedSkillIds: ['removed'],
			});
			if (fail)
				await expect(result).rejects.toMatchObject({
					meta: { skills: [expect.objectContaining({ localId: 'shared', status: 'created' })] },
				});
			else
				expect((await result).result.skills?.map(({ status }) => status)).toEqual([
					'created',
					'deleted',
				]);
			expect(await findLatestSkillVersion('shared')).toMatchObject({
				version: 1,
				instructions: 'Current instructions.',
			});
			expect(await findSkill('removed')).toEqual(
				fail ? expect.objectContaining({ id: 'removed' }) : null,
			);
		},
	);

	it.each([false, true])(
		'rejects selecting and removing a Skill once (Agents: %s)',
		async (withAgents) => {
			await createSkill({ id: 'shared', projectId: project.id, content: { name: 'Reference' } });
			const input = snapshotsFixture();
			if (!withAgents) input.manifest.agents = [];
			input.manifest.selectedSkillIds = ['shared'];
			const before = await readSkillTables();
			await expect(
				importSelected(input, { skillIds: ['shared'], deletedSkillIds: ['shared'] }),
			).rejects.toMatchObject({
				meta: {
					issues: [
						{
							type: 'skill-conflict',
							skillId: 'shared',
							message: 'A Skill cannot be imported and removed in the same request.',
						},
					],
				},
			});
			expect(await readSkillTables()).toEqual(before);
		},
	);

	it('requires the Skill import scope for a removal-only request', async () => {
		const input = snapshotsFixture();
		input.manifest.agents = [];
		input.manifest.selectedSkillIds = [];
		await createSkill({ id: 'removed', projectId: null, content: { name: 'Removed' } });
		await expect(
			importSelected(input, {
				deletedSkillIds: ['removed'],
				apiKeyScopes: ['skill:delete'],
			}),
		).rejects.toThrow();
		const { result } = await importSelected(input, {
			deletedSkillIds: ['removed'],
			apiKeyScopes: ['skill:import', 'skill:delete'],
		});
		expect(result.skills?.map(({ status }) => status)).toEqual(['deleted']);
		expect(await findSkill('removed')).toBeNull();
	});

	it.each([true, false])('omits unused Skill results (bundled: %s)', async (bundled) => {
		const input = snapshotsFixture();
		if (!bundled) input.manifest.skills = [];
		for (let i = 0; i < input.manifest.agents.length; i++) source(input, i).config!.skills = [];
		const queries = vi.spyOn(Container.get(DataSource).logger, 'logQuery');
		const { result } = await importSelected(input);
		expect(result).not.toHaveProperty('skills');
		expect(result.counts).not.toHaveProperty('skills');
		expect(result.agents).toHaveLength(2);
		for (const agent of result.agents) expect(agent.skillRefs).toEqual([]);
		// Planning and saving use up to six dependency reads per Agent. Do not add a result lookup.
		const reads = queries.mock.calls.filter(([sql]) =>
			/^SELECT .*agent_skill_dependency/i.test(sql),
		);
		expect(reads.length).toBeLessThanOrEqual(6 * result.agents.length);
	});

	it('requires a current snapshot when the request directly selects a pinned-only Skill', async () => {
		const input = snapshotsFixture();
		input.manifest.agents = input.manifest.agents.slice(0, 1);
		const skill = serializedVersionedSkillSchema.parse(
			input.files['project/skills/shared/skill.json'],
		);
		delete skill.currentVersionId;
		input.files['project/skills/shared/skill.json'] = skill;
		await expect(importSelected(input, { skillIds: ['shared'] })).rejects.toThrow(
			'A selected Skill requires a current snapshot.',
		);
		expect(await readSkillTables()).toEqual([[], [], []]);
	});

	it.each(['loose', 'project', 'selection'] as const)(
		'limits %s removals to the requested project',
		async (mode) => {
			const input = snapshotsFixture(fixture(mode !== 'loose'));
			const entry = input.manifest.projects?.[0];
			if (entry) {
				entry.id = project.id;
				input.files[`${entry.target}/project.json`] = { id: project.id, name: 'Destination' };
			}
			const other = await createTeamProject('Other removal scope', owner);
			await createSkill({ id: 'removed', projectId: other.id, content: { name: 'Removed' } });
			const options = request({
				projectId: mode === 'loose' ? project.id : undefined,
				deletedSkillIds: ['removed'],
				...(mode === 'selection'
					? {
							selection: {
								selectedProjectId: project.id,
								selectedWorkflowIds: [],
								selectedSkillIds: [],
								deletedSkillIds: ['removed'],
							},
						}
					: {}),
			});
			const run = async () =>
				mode === 'loose'
					? await importSelected(input, options)
					: await Container.get(ProjectPackageImporter).import(
							options,
							await readerFor(input),
							input.manifest,
							'package-import',
						);
			await expect(run()).rejects.toThrow('Import blocked');
			expect(await findSkillIds()).toEqual(['removed']);
			await moveSkill('removed', project.id);
			expect((await run()).result.skills).toContainEqual(
				expect.objectContaining({ localId: 'removed', status: 'deleted' }),
			);
			expect(await findSkill('removed')).toBeNull();
		},
	);

	it.each([false, true])(
		'rejects a project Skill referenced from another package project (includes pins: %s)',
		async (includesPins) => {
			const input = includesPins ? snapshotsFixture(fixture(true)) : fixture(true);
			const entry = input.manifest.skills[0];
			const skill = input.files[`${entry.target}/skill.json`];
			input.manifest.projects!.push({ id: 'foreign', name: 'Foreign', target: 'projects/foreign' });
			input.files['projects/foreign/project.json'] = { id: 'foreign', name: 'Foreign' };
			delete input.files[`${entry.target}/skill.json`];
			entry.target = `projects/foreign/skills/${entry.id}`;
			input.files[`${entry.target}/skill.json`] = skill;
			await expect(
				Container.get(ProjectPackageImporter).import(
					request({ projectId: undefined }),
					await readerFor(input),
					input.manifest,
					'package-import',
				),
			).rejects.toThrow('another package project');
			expect(await findSkillIds()).toEqual([]);
		},
	);

	it.each([
		['pinned', 'missing snapshot'],
		['current', 'Inconsistent Skill'],
	] as const)('rejects an absent %s snapshot before writing', async (missing, message) => {
		const input = snapshotsFixture();
		const skill = serializedVersionedSkillSchema.parse(
			input.files['project/skills/shared/skill.json'],
		);
		if (missing === 'pinned') skill.snapshots.shift();
		else skill.snapshots.pop();
		input.files['project/skills/shared/skill.json'] = skill;
		const before = await readSkillTables();
		await expect(importSelected(input)).rejects.toThrow(message);
		expect(await readSkillTables()).toEqual(before);
		expect(await agents.count()).toBe(0);
	});
});
