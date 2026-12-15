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
	GLOBAL_AGENT_ROLE,
	GLOBAL_MEMBER_ROLE,
	ProjectRepository,
	ServiceAccountRepository,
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
import { WEB_SEARCH_USAGE_KEY } from '@/modules/agents/utils/credential-usage';
import { AgentConnectionService } from '@/modules/agents/agent-connection.service';
import { AgentRuntimeCacheService } from '@/modules/agents/agent-runtime-cache.service';
import { AgentServiceAccountService } from '@/modules/agents/agent-service-account.service';
import { AgentTaskService } from '@/modules/agents/agent-task.service';
import { AgentValidationService } from '@/modules/agents/agent-validation.service';
import { Agent } from '@/modules/agents/entities/agent.entity';
import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { AgentConnectionRepository } from '@/modules/agents/repositories/agent-connection.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { ServiceAccountOverviewService } from '@/modules/agents/service-account-overview.service';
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

const dynamicSubWorkflowTool = (name: string, allowAnyWorkflow: boolean) => ({
	type: 'node' as const,
	name,
	node: {
		nodeType: 'n8n-nodes-base.executeWorkflow',
		nodeTypeVersion: 1.2,
		nodeParameters: {
			source: 'database',
			workflowId: { __rl: true, mode: 'id', value: "={{ $fromAI('workflowId') }}" },
		},
	},
	...(allowAnyWorkflow ? { allowAnyWorkflow: true } : {}),
});

const schemaWith = (
	tools: Array<
		| ReturnType<typeof nodeTool>
		| ReturnType<typeof subWorkflowTool>
		| ReturnType<typeof dynamicSubWorkflowTool>
	>,
) => ({
	name: 'Support',
	model: '',
	instructions: 'Help users.',
	tools,
});

describe('Agent connections', () => {
	let owner: User;
	let project: Project;
	let slackId: string;
	let gmailId: string;
	let agents: AgentRepository;
	let connections: AgentConnectionRepository;
	let connectionService: AgentConnectionService;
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

	/** The account of an agent and the personal project that owns its connections. */
	const accountOf = async (agentId: string) => {
		const accountId = ((await agents.findById(agentId)) as Agent).identityId;
		if (!accountId) throw new Error('Agent has no account');
		const project =
			await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(accountId);
		return { accountId, projectId: project.id };
	};

	const connectionRows = async (agentId: string) =>
		(await connections.findForProject((await accountOf(agentId)).projectId)).map(
			({ resourceId, usageKey }) => ({ resourceId, usageKey }),
		);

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
		connections = Container.get(AgentConnectionRepository);
		connectionService = Container.get(AgentConnectionService);
		publishService = Container.get(AgentPublishService);
		config = Container.get(AgentsConfig);
	});

	beforeEach(() => {
		config.connectionsEnforced = true;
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

		expect(await connectionRows(agent.id)).toEqual([
			{ resourceId: slackId, usageKey: 'tool:Post update' },
			{ resourceId: slackId, usageKey: 'tool:Reply in thread' },
		]);
	});

	it('saves the connections of a new agent in the transaction that creates its account', async () => {
		const agentId = randomUUID();

		await Container.get(TransactionRunner).run({}, async (ctx) => {
			const agent = Object.assign(new Agent(), {
				id: agentId,
				projectId: project.id,
				name: 'Support',
				schema: schemaWith([nodeTool('Post update', slackId)]),
				tools: {},
				integrations: [],
				versionId: randomUUID(),
			});
			await Container.get(AgentServiceAccountService).assignToNewAgent(agent, ctx);
			await agents.insertNew(agent, ctx);
			await Container.get(AgentDefinitionService).captureVersion(agent, owner, ctx);
		});

		expect(await connectionRows(agentId)).toEqual([
			{ resourceId: slackId, usageKey: 'tool:Post update' },
		]);
	});

	it('keeps the connection of a removed tool until a publish without it, and keeps the other tool', async () => {
		const agent = await newAgent();
		await saveDraft(
			agent.id,
			schemaWith([nodeTool('Post update', slackId), nodeTool('Reply in thread', slackId)]),
			owner,
		);
		await publishService.publishAgent(agent.id, project.id, owner, emitter);

		// The published version still runs "Post update", so its connection stays.
		await saveDraft(agent.id, schemaWith([nodeTool('Reply in thread', slackId)]), owner);
		expect(await connectionRows(agent.id)).toHaveLength(2);
		const view = await connectionService.listForAgent((await agents.findById(agent.id)) as Agent);
		expect(view.find((g) => g.usageKey === 'tool:Post update')?.usedBy).toBe('published');

		await publishService.publishAgent(agent.id, project.id, owner, emitter);
		expect(await connectionRows(agent.id)).toEqual([
			{ resourceId: slackId, usageKey: 'tool:Reply in thread' },
		]);
	});

	it('marks a channel credential of a published agent as used by both, because channels have no version', async () => {
		const agent = await newAgent();
		await saveDraft(agent.id, schemaWith([nodeTool('Post update', gmailId)]), owner);
		await publishService.publishAgent(agent.id, project.id, owner, emitter);

		await Container.get(TransactionRunner).run({}, async (ctx) => {
			const draft = (await agents.findById(agent.id)) as Agent;
			draft.integrations = [{ type: 'slack', credentialId: slackId }];
			await saveAgentDraftFenced(agents, draft, ctx);
			await Container.get(AgentDefinitionService).captureVersion(draft, owner, ctx);
		});

		const view = await connectionService.listForAgent((await agents.findById(agent.id)) as Agent);
		expect(view.map(({ usageKey, usedBy }) => ({ usageKey, usedBy }))).toEqual(
			expect.arrayContaining([
				{ usageKey: 'integration:slack', usedBy: 'both' },
				{ usageKey: 'tool:Post update', usedBy: 'both' },
			]),
		);
	});

	it('removes the connections of the published version on unpublish and keeps the draft connections', async () => {
		const agent = await newAgent();
		await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);
		await publishService.publishAgent(agent.id, project.id, owner, emitter);
		await saveDraft(agent.id, schemaWith([]), owner);
		expect(await connectionRows(agent.id)).toHaveLength(1);

		await publishService.unpublishAgent(agent.id, project.id, owner, 'user');

		expect(await connectionRows(agent.id)).toEqual([]);
	});

	describe('run-time checks', () => {
		it('lets a tool use only the credentials connected to that tool', async () => {
			const agent = await newAgent();
			await saveDraft(
				agent.id,
				schemaWith([nodeTool('Post update', slackId), nodeTool('Send email', gmailId)]),
				owner,
			);

			await expect(
				connectionService.clear((await accountOf(agent.id)).accountId, {
					resourceType: 'credential',
					resourceIds: [slackId],
					usageKey: 'tool:Post update',
				}),
			).resolves.toMatchObject({ resourceType: 'credential', resourceIds: [slackId] });
			// The Gmail credential is connected to another tool, so this tool cannot borrow it.
			await expect(
				connectionService.clear((await accountOf(agent.id)).accountId, {
					resourceType: 'credential',
					resourceIds: [gmailId],
					usageKey: 'tool:Post update',
				}),
			).rejects.toThrow('no access to credential');
		});

		it('allows everything when enforcement is off', async () => {
			config.connectionsEnforced = false;
			const agent = await newAgent();

			await expect(
				connectionService.clear((await accountOf(agent.id)).accountId, {
					resourceType: 'credential',
					resourceIds: [gmailId],
					usageKey: 'tool:Post update',
				}),
			).resolves.toMatchObject({ resourceIds: [gmailId] });
		});

		it('gives a new agent none of the project credentials', async () => {
			const agent = await newAgent();
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				project.id,
				undefined,
				agent.id,
				{},
				(await accountOf(agent.id)).accountId,
			);

			expect(await provider.list()).toEqual([]);
			await expect(provider.resolve(slackId)).rejects.toThrow('no access to credential');
		});

		it('lists only the connected credentials of the project', async () => {
			const agent = await newAgent();
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				project.id,
				undefined,
				agent.id,
				{},
				(await accountOf(agent.id)).accountId,
			);

			expect((await provider.list()).map((c) => c.id)).toEqual([slackId]);
		});
	});

	describe('reach of the agent account', () => {
		const providerFor = async (agentId: string) =>
			new AgentsCredentialProvider(
				Container.get(CredentialsService),
				project.id,
				undefined,
				agentId,
				{},
				(await accountOf(agentId)).accountId,
			);

		const agentOnlyCredential = async (agentId: string) => {
			const { accountId } = await accountOf(agentId);
			const personalProject =
				await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(accountId);
			return (
				await saveCredential(
					{ name: 'Agent only', type: 'slackApi', data: { accessToken: 'z' } },
					{ project: personalProject, role: 'credential:owner' },
				)
			).id;
		};

		it('does not let a run reach a credential outside the project of the agent, also with a connection', async () => {
			const agent = await newAgent();
			const ownId = await agentOnlyCredential(agent.id);
			// A connection alone is not reach: the credential must be in the project of the agent.
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', ownId)]), owner);

			const provider = await providerFor(agent.id);

			expect(await provider.list()).toEqual([]);
			await expect(provider.resolve(ownId)).rejects.toThrow('not found or not accessible');
		});

		it('takes the reach from the account of the run, not from the project that the caller names', async () => {
			const agent = await newAgent();
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);
			const otherProject = await createTeamProject('Sales team', owner);
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				otherProject.id,
				undefined,
				agent.id,
				{},
				(await accountOf(agent.id)).accountId,
			);

			expect((await provider.list()).map((c) => c.id)).toEqual([slackId]);
		});

		it('gives a config entry only the credentials given for that entry', async () => {
			const agent = await newAgent();
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);
			const provider = await providerFor(agent.id);

			expect((await provider.forUsage('tool:Post update').list()).map((c) => c.id)).toEqual([
				slackId,
			]);
			expect(await provider.forUsage('mcp:github').list()).toEqual([]);
			await expect(provider.forUsage('mcp:github').resolve(slackId)).rejects.toThrow(
				'no access to credential',
			);
		});

		it('uses the same key for the model, an MCP server and web search as the connections do', async () => {
			const agent = await newAgent();
			await saveDraft(
				agent.id,
				{
					...schemaWith([]),
					credential: gmailId,
					mcpServers: [{ name: 'github', url: 'https://example.com/mcp', credential: slackId }],
					config: { webSearch: { provider: 'brave', credential: slackId } },
				},
				owner,
			);
			const provider = await providerFor(agent.id);
			const idsFor = async (usageKey: string) =>
				(await provider.forUsage(usageKey).list()).map((c) => c.id);

			expect(await idsFor('model')).toEqual([gmailId]);
			expect(await idsFor('mcp:github')).toEqual([slackId]);
			expect(await idsFor(WEB_SEARCH_USAGE_KEY)).toEqual([slackId]);
		});

		it('stops a grant when the project of the agent no longer has the credential', async () => {
			const agent = await newAgent();
			const leavingId = (
				await saveCredential(
					{ name: 'Leaving', type: 'slackApi', data: { accessToken: 'q' } },
					{ project, role: 'credential:owner' },
				)
			).id;
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', leavingId)]), owner);
			const provider = await providerFor(agent.id);
			expect((await provider.list()).map((c) => c.id)).toEqual([leavingId]);

			await Container.get(SharedCredentialsRepository).delete({
				credentialsId: leavingId,
				projectId: project.id,
			});

			// The grant stays, and it is not valid.
			expect(await connectionRows(agent.id)).toEqual([
				{ resourceId: leavingId, usageKey: 'tool:Post update' },
			]);
			expect(await provider.list()).toEqual([]);
			await expect(provider.resolve(leavingId)).rejects.toThrow('not found or not accessible');
		});

		it('gives a draft run only what both the agent account and the builder can use', async () => {
			const agent = await newAgent();
			await saveDraft(agent.id, schemaWith([nodeTool('Post update', slackId)]), owner);
			const { accountId } = await accountOf(agent.id);
			// Not in the project, so this user cannot read its credentials.
			const outsider = await createMember();
			const draftRunOf = (user: User) =>
				new AgentsCredentialProvider(
					Container.get(CredentialsService),
					project.id,
					user,
					agent.id,
					{},
					accountId,
				);

			expect((await draftRunOf(owner).list()).map((c) => c.id)).toEqual([slackId]);
			expect(await draftRunOf(outsider).list()).toEqual([]);
			await expect(draftRunOf(outsider).resolve(slackId)).rejects.toThrow(
				'not found or not accessible',
			);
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
			// The failed save leaves the connections as they were.
			expect(await connectionRows(agent.id)).toEqual([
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

		const access = await connectionService.describeAccess(
			(await agents.findById(agent.id)) as Agent,
		);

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

	it('names a channel capability by the capability', async () => {
		const agent = await newAgent();
		await Container.get(TransactionRunner).run({}, async (ctx) => {
			const draft = (await agents.findById(agent.id)) as Agent;
			draft.integrations = [
				{ type: 'slack', credentialId: slackId, enabledCapabilities: ['send_dm'] },
			];
			await saveAgentDraftFenced(agents, draft, ctx);
			await Container.get(AgentDefinitionService).captureVersion(draft, owner, ctx);
		});

		const access = await connectionService.describeAccess(
			(await agents.findById(agent.id)) as Agent,
		);

		expect(
			access.canUse
				.filter((entry) => entry.resourceType === 'integration')
				.map(({ resourceId, name }) => ({ resourceId, name })),
		).toEqual([{ resourceId: 'slack:send_dm', name: 'send_dm' }]);
	});

	describe('first save of a new agent', () => {
		it('checks the builder access on the first save too', async () => {
			const agent = await newAgent();
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');

			await expect(
				saveDraft(agent.id, schemaWith([nodeTool('Send email', gmailId)]), viewer),
			).rejects.toThrow('you cannot use it');
			expect(await connectionRows(agent.id)).toEqual([]);
		});
	});

	describe('existing agents', () => {
		it('gives connections to agents saved before connections existed', async () => {
			const agent = await createAgent({
				id: randomUUID(),
				projectId: project.id,
				name: 'Legacy',
				schema: schemaWith([nodeTool('Post update', slackId)]) as Agent['schema'],
				tools: {},
				integrations: [],
				versionId: randomUUID(),
			});
			expect(await connectionRows(agent.id)).toEqual([]);

			await connectionService.backfillMissingConnections();

			expect(await connectionRows(agent.id)).toEqual([
				{ resourceId: slackId, usageKey: 'tool:Post update' },
			]);
		});
	});

	describe('personal agents', () => {
		it('gives connections to an agent in a personal project, without the sharing license', async () => {
			const personal = await getPersonalProject(owner);
			const credentialId = (
				await saveCredential(
					{ name: 'Personal Slack', type: 'slackApi', data: { accessToken: 'z' } },
					{ project: personal, role: 'credential:owner' },
				)
			).id;
			const agent = await newAgent(personal.id);

			await saveDraft(agent.id, schemaWith([nodeTool('Post update', credentialId)]), owner);

			expect(await connectionRows(agent.id)).toEqual([
				{ resourceId: credentialId, usageKey: 'tool:Post update' },
			]);
			await expect(
				connectionService.clear((await accountOf(agent.id)).accountId, {
					resourceType: 'credential',
					resourceIds: [credentialId],
					usageKey: 'tool:Post update',
				}),
			).resolves.toMatchObject({ resourceIds: [credentialId], usageKey: 'tool:Post update' });
		});
	});

	describe('sub-agents', () => {
		it('gives a sub-agent to the parent that delegates to it, and not the other way', async () => {
			const child = await newAgent();
			const parent = await newAgent();
			const usageKey = `subAgent:${child.id}`;

			await saveDraft(
				parent.id,
				{ ...schemaWith([]), subAgents: { agents: [{ agentId: child.id }] } },
				owner,
			);

			expect(await connectionRows(parent.id)).toEqual([{ resourceId: child.id, usageKey }]);
			await expect(
				connectionService.clear((await accountOf(parent.id)).accountId, {
					resourceType: 'agent',
					resourceIds: [child.id],
					usageKey,
				}),
			).resolves.toMatchObject({ resourceType: 'agent', resourceIds: [child.id], usageKey });
			await expect(
				connectionService.clear((await accountOf(child.id)).accountId, {
					resourceType: 'agent',
					resourceIds: [parent.id],
					usageKey: `subAgent:${parent.id}`,
				}),
			).rejects.toThrow('no access to agent');
		});
	});

	describe('sub-workflows in node tools', () => {
		it('gives the sub-workflow of an Execute Workflow tool to that tool only', async () => {
			const workflow = await createWorkflow({ name: 'Refund' }, project);
			const agent = await newAgent();

			await saveDraft(agent.id, schemaWith([subWorkflowTool('Refund', workflow.id)]), owner);

			expect(await connectionRows(agent.id)).toEqual([
				{ resourceId: workflow.id, usageKey: 'tool:Refund' },
			]);
			await expect(
				connectionService.clear((await accountOf(agent.id)).accountId, {
					resourceType: 'workflow',
					resourceIds: [workflow.id],
					usageKey: 'tool:Other',
				}),
			).rejects.toThrow('no access to workflow');
		});

		it('refuses a sub-workflow that an expression picks unless the tool allows any workflow', async () => {
			const agent = await newAgent();
			const { accountId } = await accountOf(agent.id);
			await saveDraft(agent.id, schemaWith([dynamicSubWorkflowTool('Refund', false)]), owner);

			expect(await connectionRows(agent.id)).toEqual([]);
			await expect(
				connectionService.clear(accountId, {
					resourceType: 'workflow',
					resourceIds: 'any',
					usageKey: 'tool:Refund',
				}),
			).rejects.toThrow('cannot pick a workflow at run time');

			await saveDraft(agent.id, schemaWith([dynamicSubWorkflowTool('Refund', true)]), owner);

			expect(await connectionRows(agent.id)).toEqual([
				{ resourceId: '*', usageKey: 'tool:Refund' },
			]);
			await expect(
				connectionService.clear(accountId, {
					resourceType: 'workflow',
					resourceIds: 'any',
					usageKey: 'tool:Refund',
				}),
			).resolves.toMatchObject({ resourceIds: ['*'], usageKey: 'tool:Refund' });
			await expect(
				connectionService.clear(accountId, {
					resourceType: 'workflow',
					resourceIds: 'any',
					usageKey: 'tool:Other',
				}),
			).rejects.toThrow('cannot pick a workflow at run time');
		});

		it('does not let a builder allow any workflow when the builder cannot run every workflow', async () => {
			const agent = await newAgent();
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');

			await expect(
				saveDraft(agent.id, schemaWith([dynamicSubWorkflowTool('Refund', true)]), viewer),
			).rejects.toThrow('cannot run every workflow');
			expect(await connectionRows(agent.id)).toEqual([]);
		});
	});

	describe('service accounts overview', () => {
		it('lists the account of an agent with its agent, and a standalone account with its projects', async () => {
			const agent = await newAgent();
			const { serviceAccount: bot } = await Container.get(
				ServiceAccountRepository,
			).createWithPersonalProject({
				name: 'Deploy bot',
				role: GLOBAL_MEMBER_ROLE,
				description: 'Imports packages on every release',
			});
			await linkUserToProject(bot, project, 'project:editor');
			const overview = Container.get(ServiceAccountOverviewService);

			const { items } = await overview.list({ skip: 0, take: 100 });

			expect(items).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						accountId: (await accountOf(agent.id)).accountId,
						name: 'Support',
						kind: 'agent',
						role: 'global:agent',
						agent: {
							id: agent.id,
							name: 'Support',
							project: { id: project.id, name: project.name },
						},
						projects: [],
					}),
					expect.objectContaining({
						accountId: bot.id,
						name: 'Deploy bot',
						description: 'Imports packages on every release',
						kind: 'service',
						role: 'global:member',
						agent: null,
						projects: [{ id: project.id, name: project.name }],
					}),
				]),
			);
			expect(
				(await overview.list({ skip: 0, take: 100, search: 'DEPLOY' })).items.map(
					({ name }) => name,
				),
			).toEqual(['Deploy bot']);
		});

		it('leaves out the account of an instance agent', async () => {
			const { serviceAccount: assistant } = await Container.get(
				ServiceAccountRepository,
			).createWithPersonalProject({ name: 'Assistant', role: GLOBAL_AGENT_ROLE });
			expect(await agents.insertInstanceAgent(randomUUID(), 'Assistant', assistant.id, {})).toBe(
				true,
			);

			const { items, count } = await Container.get(ServiceAccountOverviewService).list({
				skip: 0,
				take: 100,
				search: 'Assistant',
			});

			expect(items).toEqual([]);
			expect(count).toBe(0);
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
			expect((await connectionService.describeAccess(agent)).owns).toEqual([
				{ resourceType: 'credential', resourceId: credentialId, name: 'Agent token' },
			]);

			await connectionService.moveOwnedToProject(owner, agent, 'credential', credentialId);

			expect((await connectionService.describeAccess(agent)).owns).toEqual([]);
			const ownerProject = await Container.get(
				SharedCredentialsRepository,
			).findCredentialOwningProject(credentialId);
			expect(ownerProject?.id).toBe(project.id);
		});

		it('lets an admin of the agent project delete them', async () => {
			const agent = (await newAgent()) as Agent;
			const credentialId = await giveAgentACredential(agent);

			await connectionService.deleteOwned(owner, agent, 'credential', credentialId);

			expect((await connectionService.describeAccess(agent)).owns).toEqual([]);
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
				connectionService.moveOwnedToProject(editor, agent, 'credential', credentialId),
			).rejects.toThrow('Only admins of the agent project');
		});
	});
});
