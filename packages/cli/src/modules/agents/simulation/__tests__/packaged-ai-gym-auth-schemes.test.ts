import type { BuiltTool } from '@n8n/agents';
import type { N8nRequestOptions, Tenant } from '@n8n/ai-gym';
import type { AgentJsonConfig } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsFinderService } from '@n8n/backend-services';
import {
	CredentialAccessRepository,
	CredentialsRepository,
	type CredentialsEntity,
	type User,
	type WorkflowRepository,
} from '@n8n/db';
import nock from 'nock';
import { JiraSoftwareCloudApi } from 'n8n-nodes-base/dist/credentials/JiraSoftwareCloudApi.credentials';
import { LinearApi } from 'n8n-nodes-base/dist/credentials/LinearApi.credentials';
import { StripeApi } from 'n8n-nodes-base/dist/credentials/StripeApi.credentials';
import { TelegramApi } from 'n8n-nodes-base/dist/credentials/TelegramApi.credentials';
import { TrelloApi } from 'n8n-nodes-base/dist/credentials/TrelloApi.credentials';
import { Jira } from 'n8n-nodes-base/dist/nodes/Jira/Jira.node';
import { Linear } from 'n8n-nodes-base/dist/nodes/Linear/Linear.node';
import { Stripe } from 'n8n-nodes-base/dist/nodes/Stripe/Stripe.node';
import { Telegram } from 'n8n-nodes-base/dist/nodes/Telegram/Telegram.node';
import { Trello } from 'n8n-nodes-base/dist/nodes/Trello/Trello.node';
import type {
	ICredentialsHelper,
	ICredentialType,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeParameterResourceLocator,
	INodeParameters,
	INodeType,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { NodeTypes } from '@/node-types';
import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import type { AgentSkillRefsService } from '../../agent-skill-refs.service';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { ChatIntegrationRegistry } from '../../integrations/agent-chat-integration';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import { AgentSimulationGymProvider } from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { PackagedAiGym } from '../gym/packaged-ai-gym';
import type { SafeTestingFlagGate } from '../safe-testing-flag-gate';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import type { SimulationSession } from '../simulation-session';
import { SimulationSessionService } from '../simulation-session.service';

const mockGetBase = vi.fn();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));
vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: AgentJsonConfig) => schema,
}));

/** Why the Gym package cannot run here, or `undefined` when it can. */
async function gymLoadFailure(): Promise<string | undefined> {
	try {
		const { Gym } = await import('@n8n/ai-gym');
		const gym = await Gym.create();
		gym.close();
		return undefined;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

/** Values of a minted credential that name the site of a tenant that has a site of its own. */
const SITE_FIELDS = ['api_url', 'baseUrl', 'base_url', 'dc', 'domain', 'host'];

/** State that a vendor needs before its probe URL can answer with a 2xx. */
const seedFor: Record<string, Record<string, unknown>> = {
	// A new DHL tenant has no shipment, and an unknown tracking number gets 404.
	dhl: { shipments: [{ id: 'TRACK1', trackingNumber: 'TRACK1' }] },
};

/** The Telegram group that each new tenant of the Gym has. */
const TELEGRAM_GROUP = '-1001000001000';

const nodes: Record<string, INodeType> = {
	'n8n-nodes-base.trello': new Trello(),
	'n8n-nodes-base.jira': new Jira(),
	'n8n-nodes-base.telegram': new Telegram(),
	'n8n-nodes-base.linear': new Linear(),
	'n8n-nodes-base.stripe': new Stripe(),
};

const credentialTypes: Record<string, ICredentialType> = {
	trelloApi: new TrelloApi(),
	jiraSoftwareCloudApi: new JiraSoftwareCloudApi(),
	telegramApi: new TelegramApi(),
	linearApi: new LinearApi(),
	stripeApi: new StripeApi(),
};

const resourceId = (value: string): INodeParameterResourceLocator => ({
	__rl: true,
	mode: 'id',
	value,
});

interface NodeTool {
	nodeType: string;
	nodeTypeVersion: number;
	credentialType: string;
	nodeParameters: (input: Record<string, string>) => INodeParameters;
}

const nodeTools = {
	Create_Board: {
		nodeType: 'n8n-nodes-base.trello',
		nodeTypeVersion: 1,
		credentialType: 'trelloApi',
		nodeParameters: ({ name }) => ({
			resource: 'board',
			operation: 'create',
			name,
			description: '',
			additionalFields: {},
		}),
	},
	Read_Board: {
		nodeType: 'n8n-nodes-base.trello',
		nodeTypeVersion: 1,
		credentialType: 'trelloApi',
		nodeParameters: ({ id }) => ({
			resource: 'board',
			operation: 'get',
			id: resourceId(id),
			additionalFields: {},
		}),
	},
	Create_Jira_Issue: {
		nodeType: 'n8n-nodes-base.jira',
		nodeTypeVersion: 1,
		credentialType: 'jiraSoftwareCloudApi',
		nodeParameters: ({ project, issueType, summary }) => ({
			jiraVersion: 'cloud',
			resource: 'issue',
			operation: 'create',
			project: resourceId(project),
			issueType: resourceId(issueType),
			summary,
			additionalFields: {},
		}),
	},
	Read_Jira_Issue: {
		nodeType: 'n8n-nodes-base.jira',
		nodeTypeVersion: 1,
		credentialType: 'jiraSoftwareCloudApi',
		nodeParameters: ({ issueKey }) => ({
			jiraVersion: 'cloud',
			resource: 'issue',
			operation: 'get',
			issueKey,
			simplifyOutput: false,
			additionalFields: {},
		}),
	},
	Rename_Chat: {
		nodeType: 'n8n-nodes-base.telegram',
		nodeTypeVersion: 1.2,
		credentialType: 'telegramApi',
		nodeParameters: ({ title }) => ({
			resource: 'chat',
			operation: 'setTitle',
			chatId: TELEGRAM_GROUP,
			title,
		}),
	},
	Read_Chat: {
		nodeType: 'n8n-nodes-base.telegram',
		nodeTypeVersion: 1.2,
		credentialType: 'telegramApi',
		nodeParameters: () => ({ resource: 'chat', operation: 'get', chatId: TELEGRAM_GROUP }),
	},
	Create_Linear_Issue: {
		nodeType: 'n8n-nodes-base.linear',
		nodeTypeVersion: 1.1,
		credentialType: 'linearApi',
		nodeParameters: ({ teamId, title }) => ({
			authentication: 'apiToken',
			resource: 'issue',
			operation: 'create',
			teamId,
			title,
			additionalFields: {},
		}),
	},
	Read_Linear_Issue: {
		nodeType: 'n8n-nodes-base.linear',
		nodeTypeVersion: 1.1,
		credentialType: 'linearApi',
		nodeParameters: ({ issueId }) => ({
			authentication: 'apiToken',
			resource: 'issue',
			operation: 'get',
			issueId,
		}),
	},
	Create_Customer: {
		nodeType: 'n8n-nodes-base.stripe',
		nodeTypeVersion: 1,
		credentialType: 'stripeApi',
		nodeParameters: ({ name }) => ({
			resource: 'customer',
			operation: 'create',
			name,
			additionalFields: {},
		}),
	},
	Read_Customer: {
		nodeType: 'n8n-nodes-base.stripe',
		nodeTypeVersion: 1,
		credentialType: 'stripeApi',
		nodeParameters: ({ customerId }) => ({
			resource: 'customer',
			operation: 'get',
			customerId,
		}),
	},
} satisfies Record<string, NodeTool>;
type ToolName = keyof typeof nodeTools;

const agentConfig = {
	name: 'Ops bot',
	instructions: 'Keep the team tools up to date',
	model: 'anthropic/claude-sonnet-4-5',
	tools: Object.entries(nodeTools).map(([name, tool]) => ({
		type: 'node',
		name,
		node: {
			nodeType: tool.nodeType,
			nodeTypeVersion: tool.nodeTypeVersion,
			nodeParameters: {},
		},
	})),
} as unknown as AgentJsonConfig;

/** A request that the binder handed to the Gym, and the status of the Gym's reply. */
interface GymCall {
	method: string;
	url: string;
	headers: Record<string, string>;
	status: number | undefined;
}

/**
 * Each vendor's n8n node sends its credential in its own way. The binder puts the token that the
 * tenant minted in the same place, and the Gym accepts it there. The real nodes run through the
 * real node executor, with the network turned off.
 *
 * On a local machine the tests skip, and report the cause, where the addon of the package does
 * not load. In CI the tests fail there, so CI cannot pass without them.
 */
describe('auth schemes of a test chat on the packaged AI Gym', () => {
	const nodeTypes = mockInstance(NodeTypes);
	const logger = mockInstance(Logger);
	logger.scoped.mockReturnValue(logger);
	const credentialsRepository = mockInstance(CredentialsRepository);
	const executor = new EphemeralNodeExecutor(
		nodeTypes,
		credentialsRepository,
		logger,
		mockInstance(PolicyEnforcementService),
		mockInstance(CredentialAccessRepository),
		mockInstance(DeprecatedNodesValidationService),
	);
	const user = mock<User>({ id: 'user-1' });
	let service: SimulationSessionService;
	let gym: PackagedAiGym;
	let loadFailure: string | undefined;
	let toolCalls = 0;
	let chats = 0;
	const gymCalls: GymCall[] = [];
	const tenants: Tenant[] = [];

	beforeAll(async () => {
		loadFailure = await gymLoadFailure();
		if (loadFailure !== undefined) return;

		nock.disableNetConnect();
		nodeTypes.getByNameAndVersion.mockImplementation((type, version) =>
			NodeHelpers.getVersionedNodeType(nodes[type], version),
		);

		const gymProvider = new AgentSimulationGymProvider();
		gym = new PackagedAiGym(logger);
		gymProvider.bind(gym);
		const registry = new SimulationBackendRegistry();
		registry.register(new GymSimulationBackend(gymProvider, logger));

		const flagGate = mock<SafeTestingFlagGate>();
		flagGate.isEnabled.mockResolvedValue(true);
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			schema: agentConfig,
			tools: {},
			integrations: [],
		} as unknown as ProjectAgent);
		const skillRefs = mock<AgentSkillRefsService>();
		skillRefs.refsForDraft.mockResolvedValue([] as never);
		const threadRepository = mock<AgentExecutionThreadRepository>();
		threadRepository.findTestChatState.mockResolvedValue(undefined);
		threadRepository.markTestChat.mockResolvedValue(true);
		const executionRepository = mock<AgentExecutionRepository>();
		executionRepository.hasFinishedByThread.mockResolvedValue(false);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
		service = new SimulationSessionService(
			logger,
			flagGate,
			registry,
			agentRepository,
			skillRefs,
			threadRepository,
			executionRepository,
			workflowRepository,
			mock<ChatIntegrationRegistry>(),
			mock<CredentialsFinderService>(),
		);
	});

	afterAll(async () => {
		if (loadFailure !== undefined) return;
		await service.shutdown();
		nock.enableNetConnect();
	});

	/** Records each tenant, and each request that gets to the Gym as the binder signed it. */
	async function watchGym() {
		const { Gym, Tenant } = await import('@n8n/ai-gym');
		const requestHandler = Tenant.prototype.requestHandler;
		vi.spyOn(Tenant.prototype, 'requestHandler').mockImplementation(function (
			this: Tenant,
			options,
		) {
			const handler = requestHandler.call(this, options);
			return async (request: N8nRequestOptions) => {
				const reply = await handler(request);
				gymCalls.push({
					method: request.method ?? 'GET',
					url: request.url ?? '',
					headers: Object.fromEntries(
						Object.entries(request.headers ?? {}).map(([name, value]) => [
							name.toLowerCase(),
							String(value),
						]),
					),
					status: reply?.statusCode,
				});
				return reply;
			};
		});
		const createTenant = Gym.prototype.createTenant;
		vi.spyOn(Gym.prototype, 'createTenant').mockImplementation(async function (
			this: InstanceType<typeof Gym>,
			options,
		) {
			const tenant = await createTenant.call(this, options);
			tenants.push(tenant);
			return tenant;
		});
	}

	beforeEach(async (context) => {
		if (loadFailure !== undefined) {
			const reason = `The addon of @n8n/ai-gym did not load: ${loadFailure}`;
			if (process.env.CI) throw new Error(reason);
			context.skip(reason);
		}
		nock.cleanAll();
		gymCalls.length = 0;
		await watchGym();
		// The user's real credentials are attached, as in production.
		credentialsRepository.findCredentialsUsableInProject.mockImplementation(
			async (_projectId, ids) =>
				Object.keys(credentialTypes)
					.filter((type) => ids?.includes(`cred-${type}`))
					.map((type) => mock<CredentialsEntity>({ id: `cred-${type}`, name: type, type })),
		);
		const credentialsHelper = mock<ICredentialsHelper>();
		credentialsHelper.getParentTypes.mockReturnValue([]);
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
		credentialsHelper.getDecrypted.mockResolvedValue({ secret: 'a stored secret' });
		credentialsHelper.getCredentialsProperties.mockImplementation(
			(type) => credentialTypes[type]?.properties ?? [],
		);
		credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, options) => options as IHttpRequestOptions,
		);
		mockGetBase.mockResolvedValue({ credentialsHelper, variables: {}, restApiUrl: '' });
	});

	async function openTestChat(testChatId = `chat-${++chats}`): Promise<SimulationSession> {
		const session = await service.openForDraftRun({
			user,
			agentId: 'agent-1',
			projectId: 'project-1',
			testChatId,
			message: 'Update the tools',
			testRunRequested: true,
		});
		if (!session) throw new Error('The chat did not open as a test run');
		return session;
	}

	/** The Gym tenant of the test chat. Only the tests use it, to look up or seed data. */
	function tenantOf(session: SimulationSession): Tenant {
		const tenant = tenants.find(({ id }) => id === session.worldId);
		if (!tenant) throw new Error('The test chat has no Gym tenant');
		return tenant;
	}

	/** Runs one node tool as the agent runtime does, and returns its first output item. */
	async function callTool(
		session: SimulationSession,
		name: ToolName,
		input: Record<string, string> = {},
	) {
		const tool: NodeTool = nodeTools[name];
		const nodeParameters = tool.nodeParameters(input);
		const credential = { id: `cred-${tool.credentialType}`, name: tool.credentialType };
		const toolCallId = `tc-${++toolCalls}`;
		const builtTool: BuiltTool = {
			name,
			description: name,
			metadata: { kind: 'node', nodeType: tool.nodeType, nodeParameters },
			handler: async () => {
				const result = await executor.executeInline({
					nodeType: tool.nodeType,
					nodeTypeVersion: tool.nodeTypeVersion,
					nodeParameters,
					inputData: [{ json: {} }],
					projectId: 'project-1',
					nodeName: name,
					credentialDetails: { [tool.credentialType]: credential },
					configureAdditionalData: (additionalData: IWorkflowExecuteAdditionalData) =>
						session
							.instrumentation()
							.configureToolAdditionalData?.(additionalData, { toolName: name, toolKind: 'node' }),
				});
				if (result.status === 'error') throw new Error(result.error);
				return result.data;
			},
		};
		const output = (await session.interceptor(
			{ tool: builtTool, toolCallId, input: {} },
			async () => await builtTool.handler!({}, {}),
		)) as INodeExecutionData[];
		return { json: output[0].json, decision: session.takeDecision(toolCallId) };
	}

	const servedFromWorld = { route: 'simulated', reason: 'served_from_world' };

	/** Each request got to the Gym, and the Gym answered it with a 2xx. */
	function expectServedByGym() {
		expect(gymCalls.length).toBeGreaterThan(0);
		for (const call of gymCalls) expect(call.status).toBeGreaterThanOrEqual(200);
		for (const call of gymCalls) expect(call.status).toBeLessThan(300);
	}

	it('puts the Trello key and token in the query', async () => {
		const session = await openTestChat();
		const minted = await tenantOf(session).mintCredential('trello');

		const created = await callTool(session, 'Create_Board', { name: 'Launch plan' });
		const read = await callTool(session, 'Read_Board', { id: String(created.json.id) });

		expect(created.decision).toMatchObject(servedFromWorld);
		expect(read.decision).toMatchObject(servedFromWorld);
		expect(read.json).toMatchObject({ id: created.json.id, name: 'Launch plan' });
		expectServedByGym();
		for (const call of gymCalls) {
			const query = new URL(call.url).searchParams;
			expect(query.get('key')).toBe(minted.apiKey);
			expect(query.get('token')).toBe(minted.apiToken);
			expect(call.headers.authorization).toBeUndefined();
		}
	});

	it.each([
		['a plain chat ID', undefined],
		// Upper case, `_`, `.`, a space and a length that a host name label cannot have.
		['an awkward chat ID', `Chat_Ä 1.${'9f3a2c1e-7b4d-4e8f-a1b2-c3d4e5f6a7b8'.repeat(2)}`],
	])(
		'sends the Jira email and API token as basic auth, to the Jira site of the tenant, for %s',
		async (_case, testChatId) => {
			const session = await openTestChat(testChatId);
			const tenant = tenantOf(session);
			const minted = await tenant.mintCredential('jira');
			// The Gym names the site after the tenant, so the tenant ID must be a host name label.
			expect(tenant.id).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
			expect(new URL(String(minted.domain)).hostname).toBe(`${tenant.id}.atlassian.net`);
			const basic = Buffer.from(`${String(minted.email)}:${String(minted.apiToken)}`).toString(
				'base64',
			);
			const lookUp = async (path: string) => {
				const reply = await tenant.requestHandler({ services: ['jira'] })({
					method: 'GET',
					url: `${String(minted.domain)}/rest/api/2/${path}`,
					headers: { authorization: `Basic ${basic}` },
				});
				expect(reply?.statusCode).toBe(200);
				return reply?.body as Array<{ id: string; subtask?: boolean }>;
			};
			const [project] = await lookUp('project');
			const issueType = (await lookUp('issuetype')).find(({ subtask }) => !subtask);
			gymCalls.length = 0;

			const created = await callTool(session, 'Create_Jira_Issue', {
				project: project.id,
				issueType: issueType!.id,
				summary: 'Fix the login page',
			});
			const issueKey = String(created.json.key);
			const read = await callTool(session, 'Read_Jira_Issue', { issueKey });

			expect(created.decision).toMatchObject(servedFromWorld);
			expect(read.decision).toMatchObject(servedFromWorld);
			expect(read.json).toMatchObject({
				key: created.json.key,
				fields: { summary: 'Fix the login page' },
			});
			expectServedByGym();
			for (const call of gymCalls) {
				expect(new URL(call.url).origin).toBe(minted.domain);
				expect(call.headers.authorization).toBe(`Basic ${basic}`);
			}
		},
	);

	it('puts the Telegram bot token in the path', async () => {
		const session = await openTestChat();
		const minted = await tenantOf(session).mintCredential('telegram');

		const renamed = await callTool(session, 'Rename_Chat', { title: 'Release room' });
		const read = await callTool(session, 'Read_Chat');

		expect(renamed.decision).toMatchObject(servedFromWorld);
		expect(read.decision).toMatchObject(servedFromWorld);
		expect(read.json).toMatchObject({ ok: true, result: { title: 'Release room' } });
		expectServedByGym();
		expect(gymCalls.map(({ url }) => new URL(url).pathname)).toEqual([
			`/bot${minted.token}/setChatTitle`,
			`/bot${minted.token}/getChat`,
		]);
	});

	it('sends a Linear personal API key without Bearer', async () => {
		const session = await openTestChat();
		const tenant = tenantOf(session);
		const minted = await tenant.mintCredential('linear');
		// A new Linear tenant has no team, and an issue needs one.
		const { team_id: teamId } = await tenant.seed('linear', {
			teams: [{ id: 'team-1', key: 'ENG', name: 'Engineering' }],
		});

		const created = await callTool(session, 'Create_Linear_Issue', {
			teamId: String(teamId),
			title: 'Ship the release',
		});
		const issueId = String(created.json.id);
		const read = await callTool(session, 'Read_Linear_Issue', { issueId });

		expect(created.decision).toMatchObject(servedFromWorld);
		expect(read.decision).toMatchObject(servedFromWorld);
		expect(read.json).toMatchObject({ id: created.json.id, title: 'Ship the release' });
		expectServedByGym();
		for (const call of gymCalls) expect(call.headers.authorization).toBe(minted.apiKey);
	});

	/**
	 * The other vendors whose n8n credential sends a header that is not `Authorization: Bearer
	 * <token>`. Without auth the Gym refuses the request, and with the binder's auth it does not.
	 * The URL is a function of the values that the tenant minted, for a vendor with a site per tenant.
	 */
	it.each<[string, (minted: Record<string, string>) => string]>([
		['actionnetwork', () => 'https://actionnetwork.org/api/v2/events?per_page=1'],
		['activecampaign', ({ api_url }) => `${api_url}/api/3/contacts`],
		['autopilot', () => 'https://api2.autopilothq.com/v1/contacts'],
		['clickup', () => 'https://api.clickup.com/api/v2/team'],
		['clockify', () => 'https://api.clockify.me/api/v1/workspaces'],
		['cloudflare', () => 'https://api.cloudflare.com/client/v4/user/tokens/verify'],
		['deepl', () => 'https://api.deepl.com/v2/usage'],
		// The tenant has a seeded shipment with this number. See `seedFor`.
		['dhl', () => 'https://api-eu.dhl.com/track/shipments?trackingNumber=TRACK1'],
		['discord', () => 'https://discord.com/api/v10/users/@me/guilds'],
		['dropcontact', () => 'https://api.dropcontact.io/batch'],
		// The minted `baseUrl` ends in `/crm/sales/api`, as the URL of the n8n node does.
		['freshworks_crm', ({ baseUrl }) => `${baseUrl}/contacts/filters`],
		['getresponse', () => 'https://api.getresponse.com/v3/campaigns'],
		['github', () => 'https://api.github.com/user'],
		['gitlab', () => 'https://gitlab.com/api/v4/user'],
		['grafana', ({ base_url }) => `${base_url}/api/folders`],
		['invoiceninja', ({ base_url }) => `${base_url}/api/v1/clients`],
		['iterable', () => 'https://api.iterable.com/api/lists'],
		['mailchimp', ({ dc }) => `https://${dc}.api.mailchimp.com/3.0/lists`],
		['mailerlite', () => 'https://connect.mailerlite.com/api/subscribers'],
		['okta', ({ base_url }) => `${base_url}/api/v1/users/me`],
		['phantombuster', () => 'https://api.phantombuster.com/api/v2/agents/fetch-all'],
		['rocketchat', ({ domain }) => `${domain}/api/v1/me`],
		['sms77', () => 'https://gateway.seven.io/api/hooks'],
		['supabase', ({ host }) => `${host}/rest/v1/`],
	])('accepts the header that the n8n credential of %s sends', async (vendor, urlOf) => {
		const tenant = await gym.openTenant(`header-${vendor}-${++chats}`);
		const raw = tenants.find(({ id }) => id === tenant.id);
		const url = urlOf(await tenant.mintedValues(vendor, SITE_FIELDS));
		const seed = seedFor[vendor];
		if (seed) await raw?.seed(vendor, seed);

		const unsigned = await raw?.requestHandler({ services: [vendor] })({ method: 'GET', url });
		const signed = await tenant.handle(vendor, { method: 'GET', url });
		await tenant.close();

		expect([401, 403]).toContain(unsigned?.statusCode);
		expect(signed?.statusCode).toBeGreaterThanOrEqual(200);
		expect(signed?.statusCode).toBeLessThan(300);
	});

	it('sends the Stripe secret key as a Bearer token', async () => {
		const session = await openTestChat();
		const minted = await tenantOf(session).mintCredential('stripe');

		const created = await callTool(session, 'Create_Customer', { name: 'Acme Corp' });
		const customerId = String(created.json.id);
		const read = await callTool(session, 'Read_Customer', { customerId });

		expect(created.decision).toMatchObject(servedFromWorld);
		expect(read.decision).toMatchObject(servedFromWorld);
		expect(read.json).toMatchObject({ id: created.json.id, name: 'Acme Corp' });
		expectServedByGym();
		for (const call of gymCalls) {
			expect(call.headers.authorization).toBe(`Bearer ${String(minted.secretKey)}`);
		}
	});
});
