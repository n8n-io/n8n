import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	type CredentialsEntity,
	ProjectRepository,
	type Project,
	ServiceAccountRepository,
	SharedCredentialsRepository,
	principalFromUser,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { Principal } from '@n8n/permissions';

import { AgentAccessService } from '@/modules/agents/agent-access.service';
import { AgentConfigService } from '@/modules/agents/agent-config.service';
import { getAgentConfigHash } from '@/modules/agents/utils/agent-config-hash';
import { AgentServiceAccountService } from '@/modules/agents/agent-service-account.service';
import { ServiceAccountProjects } from '@/services/service-account-projects';
import { AgentUpdateBroadcaster } from '@/modules/agents/agent-update-broadcaster';
import { AgentsService } from '@/modules/agents/agents.service';
import { AgentsSettingsService } from '@/modules/agents/agents-settings.service';
import { NodeToolAiGatewayService } from '@/modules/agents/json-config/node-tool-ai-gateway.service';
import { AgentsCredentialProvider } from '@/modules/agents/adapters/agents-credential-provider';
import { withAgentAccount } from '@/modules/agents/utils/run-operation-context';
import { CredentialsService } from '@/credentials/credentials.service';
import { AgentValidationService } from '@/modules/agents/agent-validation.service';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { userHasScopes } from '@/permissions.ee/check-access';
import { Telemetry } from '@/telemetry';

import { createCredentials, shareCredentialWithProjects } from '../shared/db/credentials';
import { createMember } from '../shared/db/users';
import * as utils from '../shared/utils';

const actor = { kind: 'user', user: { id: 'user-1' } } as const;

/**
 * The Support agent lives in the Support project. Alice is its admin and Bob
 * an editor. A run of the agent acts as the agent account.
 */
describe('Agent credential routes', () => {
	mockInstance(Telemetry);
	mockInstance(AgentUpdateBroadcaster);
	mockInstance(NodeToolAiGatewayService);

	let alice: User;
	let bob: User;
	let support: Project;
	let agentId: string;
	let agentAccount: Principal;
	let agentPersonalProject: Project;
	let supportSlack: CredentialsEntity;
	let aliceGithub: CredentialsEntity;
	let salesHubspot: CredentialsEntity;
	let agentRun: OperationContext;

	const canUse = async (
		principal: User | Principal,
		credentialId: string,
		scope = 'credential:read' as const,
	) => await userHasScopes(principal, [scope], false, { credentialId });

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await utils.initNodeTypes({
			'n8n-nodes-base.githubTestNode': {
				type: {
					description: {
						displayName: 'GitHub test tool',
						name: 'githubTestNode',
						group: ['transform'],
						version: 1,
						description: '',
						defaults: {},
						inputs: ['main'],
						outputs: ['main'],
						credentials: [{ name: 'githubApi', required: true }],
						properties: [],
					},
				},
				sourcePath: '',
			},
		});
		await testDb.init();
		await Container.get(AgentsSettingsService).setEnabled(true);
		// The agents module registers this on init, which this test does not run.
		Container.get(ServiceAccountProjects).register(Container.get(AgentServiceAccountService));
	});

	beforeEach(async () => {
		await testDb.truncate(['SharedCredentials', 'CredentialsEntity']);
		alice = await createMember();
		bob = await createMember();
		support = await createTeamProject('Support', alice);
		await linkUserToProject(bob, support, 'project:editor');
		const sales = await createTeamProject('Sales', alice);

		const agent = await Container.get(AgentsService).create(support.id, 'Support bot', { actor });
		agentId = agent.id;
		const identityId = (await Container.get(AgentsService).findById(agent.id, support.id))!
			.identityId;
		const account = await Container.get(ServiceAccountRepository).findWithRoleById(identityId);
		agentAccount = principalFromUser(account!);
		agentPersonalProject =
			await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(identityId);

		supportSlack = await createCredentials(
			{ name: 'Support Slack', type: 'slackApi', data: '' },
			support,
		);
		aliceGithub = await createCredentials(
			{ name: 'Alice GitHub', type: 'githubApi', data: '' },
			await getPersonalProject(alice),
		);
		await shareCredentialWithProjects(aliceGithub, [agentPersonalProject]);
		salesHubspot = await createCredentials(
			{ name: 'Sales HubSpot', type: 'hubspotApi', data: '' },
			sales,
		);

		agentRun = withAgentAccount({}, agentAccount);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('owner route', () => {
		it('lets the agent account use a credential of its home project', async () => {
			expect(await canUse(agentAccount, supportSlack.id)).toBe(true);
		});

		it('gives only the listed scopes, not the scopes of a project member', async () => {
			expect(await canUse(agentAccount, supportSlack.id, 'credential:update' as never)).toBe(false);
		});

		it('refuses a credential of another project', async () => {
			expect(await canUse(agentAccount, salesHubspot.id)).toBe(false);
		});
	});

	describe('share route', () => {
		it('lets the agent account use a credential shared with it, but not Bob', async () => {
			expect(await canUse(agentAccount, aliceGithub.id)).toBe(true);
			expect(await canUse(bob, aliceGithub.id)).toBe(false);
		});

		it('refuses the credential after Alice unshares it', async () => {
			await Container.get(SharedCredentialsRepository).delete({
				credentialsId: aliceGithub.id,
				projectId: agentPersonalProject.id,
			});

			expect(await canUse(agentAccount, aliceGithub.id)).toBe(false);
		});
	});

	describe('credential provider', () => {
		const listNames = async (user?: User) => {
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				support.id,
				user,
				agentId,
				agentRun,
			);
			return (await provider.list()).map((c) => c.name).sort();
		};

		it('gives a run without a person the credentials of both routes', async () => {
			expect(await listNames()).toEqual(['Alice GitHub', 'Support Slack']);
		});

		it('keeps the shared credential only for a person who can use it too', async () => {
			expect(await listNames(alice)).toEqual(['Alice GitHub', 'Support Slack']);
			expect(await listNames(bob)).toEqual(['Support Slack']);
		});

		it('records the shared credentials it resolves, so the runtime cache can recheck them', async () => {
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				support.id,
				undefined,
				agentId,
				agentRun,
			);
			// The test credentials hold no data, so the decryption after the lookup can fail.
			await provider.resolve(aliceGithub.id).catch(() => undefined);
			await provider.resolve(supportSlack.id).catch(() => undefined);

			expect([...provider.withContext({}).sharedCredentialIdsInUse]).toEqual([aliceGithub.id]);
		});
	});

	describe('credential picker', () => {
		const pickerNames = async (user: User) =>
			(await Container.get(AgentAccessService).listUsableCredentials(user, agentId, support.id))
				.map((c) => c.name)
				.sort();

		it('offers the shared credential to a person who can use it, and not to Bob', async () => {
			expect(await pickerNames(alice)).toEqual(['Alice GitHub', 'Support Slack']);
			expect(await pickerNames(bob)).toEqual(['Support Slack']);
		});

		it('shows Bob the shared credential as blocked, with its owner, and Alice as usable', async () => {
			const service = Container.get(AgentAccessService);
			const forBob = await service.listCredentialsSharedWithAgent(bob, agentId, support.id);
			const forAlice = await service.listCredentialsSharedWithAgent(alice, agentId, support.id);

			expect(forBob).toEqual([
				expect.objectContaining({
					id: aliceGithub.id,
					name: 'Alice GitHub',
					type: 'githubApi',
					currentUserCanUse: false,
					homeProject: expect.objectContaining({ id: (await getPersonalProject(alice)).id }),
				}),
			]);
			expect(forAlice).toEqual([
				expect.objectContaining({ id: aliceGithub.id, currentUserCanUse: true }),
			]);
		});
	});

	describe('publish', () => {
		/** The issue that publish raises for the GitHub tool's credential, if any. */
		const githubCredentialIssue = async (user: User) => {
			const agent = (await Container.get(AgentRepository).findByIdAndProjectId(
				agentId,
				support.id,
			))!;
			const tool = {
				type: 'node' as const,
				name: 'GitHub',
				node: {
					nodeType: 'n8n-nodes-base.githubTestNode',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentials: { githubApi: { id: aliceGithub.id, name: 'Alice GitHub' } },
				},
			};
			const provider = new AgentsCredentialProvider(
				Container.get(CredentialsService),
				support.id,
				user,
				agentId,
			);
			const { issues } = await Container.get(
				AgentValidationService,
			).validateAgentEntityConfiguration(
				{ ...agent, schema: { ...agent.schema!, tools: [tool] } },
				undefined,
				support.id,
				new Map(),
				provider,
				'publish',
			);
			return issues.find((i) => i.path === 'tools.0.node.credentials.githubApi');
		};

		it('lets Alice publish a tool with her credential shared with the agent', async () => {
			expect(await githubCredentialIssue(alice)).toBeUndefined();
		});

		it('refuses Bob a publish of a tool with a shared credential he cannot use', async () => {
			expect(await githubCredentialIssue(bob)).toEqual(
				expect.objectContaining({ code: 'invalid_credential' }),
			);
		});
	});

	describe('config save', () => {
		/** Saves the GitHub tool with Alice's shared credential and returns the saved credential id. */
		const saveGithubTool = async (user: User) => {
			const service = Container.get(AgentConfigService);
			const config = await service.getConfig(agentId, support.id);
			const tool = {
				type: 'node' as const,
				name: 'GitHub',
				node: {
					nodeType: 'n8n-nodes-base.githubTestNode',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentials: { githubApi: { id: aliceGithub.id, name: 'Alice GitHub' } },
				},
			};
			await service.updateConfig(agentId, support.id, { ...config, tools: [tool] }, user, {
				baseConfigHash: getAgentConfigHash(config),
				modifiedBy: 'user',
			});
			const saved = await service.getConfig(agentId, support.id);
			const node = saved.tools?.[0] as { node?: { credentials?: Record<string, { id: string }> } };
			return node?.node?.credentials?.githubApi?.id;
		};

		it('keeps the credential shared with the agent when Alice saves the config', async () => {
			expect(await saveGithubTool(alice)).toBe(aliceGithub.id);
		});

		it('removes the shared credential when Bob saves the config', async () => {
			expect(await saveGithubTool(bob)).toBe('');
		});
	});

	describe('access view', () => {
		it('lists each credential with the route that gives it', async () => {
			const access = await Container.get(AgentAccessService).list(agentId, support.id);

			expect(access).toEqual({
				credentials: [
					{
						id: aliceGithub.id,
						name: 'Alice GitHub',
						type: 'githubApi',
						sources: ['sharedWithAgent'],
					},
					{
						id: supportSlack.id,
						name: 'Support Slack',
						type: 'slackApi',
						sources: ['homeProject'],
					},
				],
			});
		});
	});
});
