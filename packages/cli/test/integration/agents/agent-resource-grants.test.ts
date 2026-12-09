import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { AgentsConfig } from '@n8n/config';
import {
	ProjectRepository,
	SharedCredentialsRepository,
	TransactionRunner,
	type Project,
	type User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { randomUUID } from 'node:crypto';

import { createAgent } from '@test-integration/db/agents';

import { CredentialsService } from '@/credentials/credentials.service';
import { AgentsCredentialProvider } from '@/modules/agents/adapters/agents-credential-provider';
import { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
import { AgentPublishService } from '@/modules/agents/agent-publish.service';
import { AgentResourceGrantService } from '@/modules/agents/agent-resource-grant.service';
import { AgentRuntimeCacheService } from '@/modules/agents/agent-runtime-cache.service';
import { AgentTaskService } from '@/modules/agents/agent-task.service';
import { AgentValidationService } from '@/modules/agents/agent-validation.service';
import type { Agent } from '@/modules/agents/entities/agent.entity';
import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { AgentResourceGrantRepository } from '@/modules/agents/repositories/agent-resource-grant.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import {
	markAgentDraftDirty,
	saveAgentDraftFenced,
} from '@/modules/agents/utils/agent-draft.utils';
import { Telemetry } from '@/telemetry';

import { saveCredential } from '../shared/db/credentials';
import { createMember, createOwner } from '../shared/db/users';

const emitter = { by: 'user', trigger: 'explicit' } as const;

const nodeTool = (name: string, credentialId: string) => ({
	type: 'node' as const,
	name,
	node: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: 2,
		nodeParameters: {},
		credentials: { slackApi: { id: credentialId, name: 'Slack' } },
	},
});

const subWorkflowTool = (name: string, workflowId: string) => ({
	type: 'node' as const,
	name,
	node: {
		nodeType: 'n8n-nodes-base.executeWorkflow',
		nodeTypeVersion: 1.2,
		nodeParameters: {
			source: 'database',
			workflowId: { __rl: true, mode: 'id', value: workflowId },
		},
	},
});

const schemaWith = (
	tools: Array<ReturnType<typeof nodeTool> | ReturnType<typeof subWorkflowTool>>,
) => ({
	name: 'Support',
	model: '',
	instructions: 'Help users.',
	tools,
});

describe('Agent resource grants', () => {
	let owner: User;
	let project: Project;
	let slackId: string;
	let gmailId: string;
	let agents: AgentRepository;
	let grants: AgentResourceGrantRepository;
	let grantService: AgentResourceGrantService;
	let publishService: AgentPublishService;
	let config: AgentsConfig;

	/** Save a draft as the builder UI does: write, then capture a version. */
	const saveDraft = async (agentId: string, schema: unknown, user: User) => {
		await Container.get(TransactionRunner).run({}, async (ctx) => {
			const draft = (await agents.findById(agentId)) as Agent;
			draft.schema = schema as Agent['schema'];
			markAgentDraftDirty(draft);
			await saveAgentDraftFenced(agents, draft, ctx);
			await Container.get(AgentDefinitionService).captureVersion(draft, user, ctx);
		});
	};

	const grantRows = async (agentId: string) =>
		(await grants.findForAgent(agentId)).map(({ resourceId, usageKey }) => ({
			resourceId,
			usageKey,
		}));

	beforeAll(async () => {
		mockInstance(Telemetry);
		mockInstance(AgentRuntimeCacheService);
		mockInstance(AgentTaskService).requestReconcile.mockResolvedValue(undefined);
		mockInstance(AgentValidationService).validateAgentHistoryConfiguration.mockResolvedValue({
			status: 'valid',
			issues: [],
		});
		await testModules.loadModules(['skills', 'agents']);
		await testDb.init();
		registerSkillUsage();

		owner = await createOwner();
		project = await createTeamProject('Support team', owner);
		slackId = (
			await saveCredential(
				{ name: 'Slack', type: 'slackApi', data: { accessToken: 'x' } },
				{ project, role: 'credential:owner' },
			)
		).id;
		gmailId = (
			await saveCredential(
				{ name: 'Gmail', type: 'gmailOAuth2', data: { accessToken: 'y' } },
				{ project, role: 'credential:owner' },
			)
		).id;

		agents = Container.get(AgentRepository);
		grants = Container.get(AgentResourceGrantRepository);
		grantService = Container.get(AgentResourceGrantService);
		publishService = Container.get(AgentPublishService);
		config = Container.get(AgentsConfig);
	});

	beforeEach(() => {
		config.serviceAccountsEnabled = true;
		config.resourceGrantsEnforced = true;
	});

	afterEach(async () => {
		await agents.delete({});
	});

	afterAll(async () => await testDb.terminate());

	const newAgent = async (projectId = project.id) =>
		await createAgent({
			id: randomUUID(),
			projectId,
			name: 'Support',
			schema: schemaWith([]),
			tools: {},
			integrations: [],
			versionId: randomUUID(),
		});

	it('gives a credential to each tool that uses it when the draft is saved', async () => {
		const agent = await newAgent();

		await saveDraft(
			agent.id,
			schemaWith([nodeTool('Post update', slackId), nodeTool('Reply in thread', slackId)]),
			owner,
		);

		expect(await grantRows(agent.id)).toEqual([
			{ resourceId: slackId, usageKey: 'tool:Post update' },
			{ resourceId: slackId, usageKey: 'tool:Reply in thread' },
		]);
	});

	it('keeps the grant of a removed tool until a publish without it, and keeps the other tool', async () => {
		const agent = await newAgent();
		await saveDraft(
			agent.id,
			schemaWith([nodeTool('Post update', slackId), nodeTool('Reply in thread', slackId)]),
			owner,
		);
		await publishService.publishAgent(agent.id, project.id, owner, emitter);

		// The published version still runs "Post update", so its grant stays.
		await saveDraft(agent.id, schemaWith([nodeTool('Reply in thread', slackId)]), owner);
		expect(await grantRows(agent.id)).toHaveLength(2);
		const view = await grantService.listForAgent((await agents.findById(agent.id)) as Agent);
		expect(view.find((g) => g.usageKey === 'tool:Post update')?.usedBy).toBe('published');

		await publishService.publishAgent(agent.id, project.id, owner, emitter);
		expect(await grantRows(agent.id)).toEqual([
			{ resourceId: slackId, usageKey: 'tool:Reply in thread' },
		]);
	});

	it('removes the grants of the published version on unpublish and keeps the draft grants', async () => {
		const agent = await newAgent();
		await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);
		await publishService.publishAgent(agent.id, project.id, owner, emitter);
		await saveDraft(agent.id, schemaWith([]), owner);
		expect(await grantRows(agent.id)).toHaveLength(1);

		await publishService.unpublishAgent(agent.id, project.id, owner, 'user');

		expect(await grantRows(agent.id)).toEqual([]);
	});

	describe('run-time checks', () => {
		it('lets a tool use only the credentials granted to that tool', async () => {
			const agent = await newAgent();
			await saveDraft(
				agent.id,
				schemaWith([nodeTool('Post update', slackId), nodeTool('Send email', gmailId)]),
				owner,
			);

			await expect(
				grantService.assertGrantedForUsage(agent.id, 'credential', [slackId], 'tool:Post update'),
			).resolves.toBeUndefined();
			// The Gmail credential is granted to another tool, so this tool cannot borrow it.
			await expect(
				grantService.assertGrantedForUsage(agent.id, 'credential', [gmailId], 'tool:Post update'),
			).rejects.toThrow('no access to credential');
		});

		it('allows everything when enforcement is off', async () => {
			config.resourceGrantsEnforced = false;
			const agent = await newAgent();

			await expect(
				grantService.assertGrantedForUsage(agent.id, 'credential', [gmailId], 'tool:Post update'),
			).resolves.toBeUndefined();
		});

		it('gives a new agent none of the project credentials', async () => {
			const agent = await newAgent();
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				project.id,
				undefined,
				agent.id,
				{},
				async () => await grantService.grantedCredentialIds(agent.id),
			);

			expect(await provider.list()).toEqual([]);
			await expect(provider.resolve(slackId)).rejects.toThrow('not found or not accessible');
		});

		it('lists only the granted credentials of the project', async () => {
			const agent = await newAgent();
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				project.id,
				undefined,
				agent.id,
				{},
				async () => await grantService.grantedCredentialIds(agent.id),
			);

			expect((await provider.list()).map((c) => c.id)).toEqual([slackId]);
		});
	});

	describe('builder access', () => {
		it('does not let a builder give a credential that the builder cannot use', async () => {
			const agent = await newAgent();
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);

			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');

			await expect(
				saveDraft(
					agent.id,
					schemaWith([nodeTool('Post update', slackId), nodeTool('Send email', gmailId)]),
					viewer,
				),
			).rejects.toThrow('you cannot use it');
			// The failed save leaves the grants as they were.
			expect(await grantRows(agent.id)).toEqual([
				{ resourceId: slackId, usageKey: 'tool:Post update' },
			]);
		});
	});

	it('shows what the agent can use, with names', async () => {
		const agent = await newAgent();
		await saveDraft(
			agent.id,
			schemaWith([nodeTool('Post update', slackId), nodeTool('Reply in thread', slackId)]),
			owner,
		);

		const access = await grantService.describeAccess((await agents.findById(agent.id)) as Agent);

		expect(access.enforced).toBe(true);
		expect(access.canUse).toEqual([
			expect.objectContaining({
				resourceType: 'credential',
				resourceId: slackId,
				name: 'Slack',
				usages: [
					expect.objectContaining({ usageKey: 'tool:Post update', usedBy: 'draft' }),
					expect.objectContaining({ usageKey: 'tool:Reply in thread', usedBy: 'draft' }),
				],
			}),
		]);
		expect(access.owns).toEqual([]);
	});

	describe('first save of a new agent', () => {
		it('checks the builder access on the first save too', async () => {
			const agent = await newAgent();
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');

			await expect(
				saveDraft(agent.id, schemaWith([nodeTool('Send email', gmailId)]), viewer),
			).rejects.toThrow('you cannot use it');
			expect(await grantRows(agent.id)).toEqual([]);
		});
	});

	describe('existing agents', () => {
		it('gives grants to agents saved before grants existed', async () => {
			const agent = await createAgent({
				id: randomUUID(),
				projectId: project.id,
				name: 'Legacy',
				schema: schemaWith([nodeTool('Post update', slackId)]) as Agent['schema'],
				tools: {},
				integrations: [],
				versionId: randomUUID(),
			});
			expect(await grantRows(agent.id)).toEqual([]);

			await grantService.backfillMissingGrants();

			expect(await grantRows(agent.id)).toEqual([
				{ resourceId: slackId, usageKey: 'tool:Post update' },
			]);
		});
	});

	describe('personal agents', () => {
		it('gives grants to an agent in a personal project, without the sharing license', async () => {
			const personal = await getPersonalProject(owner);
			const credentialId = (
				await saveCredential(
					{ name: 'Personal Slack', type: 'slackApi', data: { accessToken: 'z' } },
					{ project: personal, role: 'credential:owner' },
				)
			).id;
			const agent = await newAgent(personal.id);

			await saveDraft(agent.id, schemaWith([nodeTool('Post update', credentialId)]), owner);

			expect(await grantRows(agent.id)).toEqual([
				{ resourceId: credentialId, usageKey: 'tool:Post update' },
			]);
			await expect(
				grantService.assertGrantedForUsage(
					agent.id,
					'credential',
					[credentialId],
					'tool:Post update',
				),
			).resolves.toBeUndefined();
		});
	});

	describe('sub-workflows in node tools', () => {
		it('gives the sub-workflow of an Execute Workflow tool to that tool only', async () => {
			const workflow = await createWorkflow({ name: 'Refund' }, project);
			const agent = await newAgent();

			await saveDraft(agent.id, schemaWith([subWorkflowTool('Refund', workflow.id)]), owner);

			expect(await grantRows(agent.id)).toEqual([
				{ resourceId: workflow.id, usageKey: 'tool:Refund' },
			]);
			await expect(
				grantService.assertGrantedForUsage(agent.id, 'workflow', [workflow.id], 'tool:Other'),
			).rejects.toThrow('no access to workflow');
		});

		it('refuses a sub-workflow that an expression picks', () => {
			expect(() =>
				grantService.assertNoDynamicResource(randomUUID(), 'workflow', 'tool:Refund'),
			).toThrow('cannot pick a workflow at run time');
		});
	});

	describe('resources the agent owns', () => {
		const giveAgentACredential = async (agent: Agent) => {
			const personal = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				agent.identityId,
			);
			return (
				await saveCredential(
					{ name: 'Agent token', type: 'slackApi', data: { accessToken: 'a' } },
					{ project: personal, role: 'credential:owner' },
				)
			).id;
		};

		it('lists them and lets an admin of the agent project move them to the project', async () => {
			const agent = (await newAgent()) as Agent;
			const credentialId = await giveAgentACredential(agent);
			expect((await grantService.describeAccess(agent)).owns).toEqual([
				{ resourceType: 'credential', resourceId: credentialId, name: 'Agent token' },
			]);

			await grantService.moveOwnedToProject(owner, agent, 'credential', credentialId);

			expect((await grantService.describeAccess(agent)).owns).toEqual([]);
			const ownerProject = await Container.get(
				SharedCredentialsRepository,
			).findCredentialOwningProject(credentialId);
			expect(ownerProject?.id).toBe(project.id);
		});

		it('lets an admin of the agent project delete them', async () => {
			const agent = (await newAgent()) as Agent;
			const credentialId = await giveAgentACredential(agent);

			await grantService.deleteOwned(owner, agent, 'credential', credentialId);

			expect((await grantService.describeAccess(agent)).owns).toEqual([]);
			expect(
				await Container.get(SharedCredentialsRepository).findCredentialOwningProject(credentialId),
			).toBeUndefined();
		});

		it('does not let an editor of the agent project manage them', async () => {
			const agent = (await newAgent()) as Agent;
			const credentialId = await giveAgentACredential(agent);
			const editor = await createMember();
			await linkUserToProject(editor, project, 'project:editor');

			await expect(
				grantService.moveOwnedToProject(editor, agent, 'credential', credentialId),
			).rejects.toThrow('Only admins of the agent project');
		});
	});
});
