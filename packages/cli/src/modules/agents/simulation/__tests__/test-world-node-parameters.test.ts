import {
	AgentTestWorldOptionsRequestDto,
	AgentTestWorldResourceLocatorRequestDto,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CredentialsFinderService, TelemetryProxy } from '@n8n/backend-services';
import type { CredentialsRepository, SharedWorkflowRepository, User } from '@n8n/db';
import nock from 'nock';
import { DataTable } from 'n8n-nodes-base/dist/nodes/DataTable/DataTable.node';
import { GoogleCalendar } from 'n8n-nodes-base/dist/nodes/Google/Calendar/GoogleCalendar.node';
import { Linear } from 'n8n-nodes-base/dist/nodes/Linear/Linear.node';
import { Postgres } from 'n8n-nodes-base/dist/nodes/Postgres/Postgres.node';
import { Slack } from 'n8n-nodes-base/dist/nodes/Slack/Slack.node';
import type { DataTableProxyProvider, ICredentialsHelper, INodeType } from 'n8n-workflow';
import { Socket } from 'node:net';
import { mock } from 'vitest-mock-extended';

import type { NodeTypes } from '@/node-types';
import { DynamicNodeParametersService } from '@/services/dynamic-node-parameters.service';
import type { WorkflowLoaderService } from '@/services/workflow-loader.service';

import {
	type AgentSimulationGym,
	AgentSimulationGymProvider,
	type AgentSimulationGymTenant,
	type GymRequest,
} from '../gym/agent-simulation-gym';
import { GymSimulationBackend } from '../gym/gym-simulation-backend';
import { TsAiGym } from '../gym/ts-ai-gym';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { SimulationSession } from '../simulation-session';
import type { SimulationSessionService } from '../simulation-session.service';
import {
	NO_TEST_WORLD_HINT,
	TestWorldNodeParametersService,
} from '../test-world-node-parameters.service';
import type { SimulationBackend } from '../tool-simulation.contracts';
import { simulatorModel } from './simulator-model.fixture';

const mockGetBase = vi.fn();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));

const SLACK_TOOL = 'n8n-nodes-base.slackTool';
const LINEAR_TOOL = 'n8n-nodes-base.linearTool';
const POSTGRES_TOOL = 'n8n-nodes-base.postgresTool';
const CALENDAR_TOOL = 'n8n-nodes-base.googleCalendarTool';
const DATA_TABLE_TOOL = 'n8n-nodes-base.dataTableTool';

/**
 * The real Slack and Linear nodes load their dropdowns in a test chat. The test world answers,
 * and no request reaches Slack or Linear, also with a real credential selected.
 */
describe('node setting lists of a test chat', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const user = mock<User>({ id: 'user-1' });
	const owner = { user, projectId: 'project-1', agentId: 'agent-1' };
	const nodeTypeByName: Record<string, INodeType> = {
		[SLACK_TOOL]: new Slack().getNodeType(2.3),
		[LINEAR_TOOL]: new Linear().getNodeType(1.1),
		[POSTGRES_TOOL]: new Postgres().getNodeType(2.6),
		[DATA_TABLE_TOOL]: new DataTable(),
		[CALENDAR_TOOL]: new GoogleCalendar(),
	};
	const nodeTypes = mock<NodeTypes>();
	nodeTypes.getByNameAndVersion.mockImplementation((name) => nodeTypeByName[name]);
	const credentialsFinder = mock<CredentialsFinderService>();
	const credentialsRepository = mock<CredentialsRepository>();
	const parameters = new DynamicNodeParametersService(
		logger,
		nodeTypes,
		mock<WorkflowLoaderService>(),
		mock<SharedWorkflowRepository>(),
		credentialsFinder,
		credentialsRepository,
	);
	const credentialsHelper = mock<ICredentialsHelper>();
	const telemetry = mock<TelemetryProxy>();
	const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });
	const dataTableProxyProvider = mock<DataTableProxyProvider>();
	let sessions: ReturnType<typeof mock<SimulationSessionService>>;
	let service: TestWorldNodeParametersService;

	beforeAll(() => nock.disableNetConnect());
	afterAll(() => nock.enableNetConnect());

	beforeEach(() => {
		nock.cleanAll();
		vi.clearAllMocks();
		credentialsFinder.findCredentialIdsWithScopeForUser.mockImplementation(
			async (ids) => new Set(ids),
		);
		credentialsRepository.getManyByIds.mockResolvedValue([]);
		credentialsHelper.getParentTypes.mockReturnValue([]);
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(false);
		credentialsHelper.getDecrypted.mockResolvedValue({ accessToken: 'xoxb-real-token' });
		credentialsHelper.getCredentialsProperties.mockReturnValue([
			{ displayName: 'Token', name: 'apiKey', type: 'string', default: '' },
		]);
		mockGetBase.mockResolvedValue({
			credentialsHelper,
			variables: {},
			restApiUrl: '',
			'data-table': { dataTableProxyProvider },
		});
		sessions = mock<SimulationSessionService>();
		service = new TestWorldNodeParametersService(sessions, parameters, logger);
	});

	afterEach(() => {
		// A real credential is never read: the test world gets placeholders.
		expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
	});

	/** A test chat on the Gym backend, with the LLM mock ready to answer what the Gym cannot. */
	async function openChat(gym: AgentSimulationGym, providers?: string[]) {
		const provider = new AgentSimulationGymProvider();
		provider.bind(gym);
		const registry = new SimulationBackendRegistry();
		const backend = new GymSimulationBackend(provider, logger, registry, telemetry);
		registry.register(backend);
		registry.register(llmMock);
		const agent = {
			agentId: 'agent-1',
			projectId: 'project-1',
			name: 'Bot',
			instructions: '',
			tools: [],
		};
		const session = new SimulationSession({
			testChatId: 'chat-1',
			world: await backend.openWorld({
				ownerId: 'user-1',
				model: simulatorModel(),
				testChatId: 'chat-1',
				agent,
				firstMessage: '',
				...(providers ? { providers } : {}),
			}),
			capabilities: [],
		});
		sessions.getSession.mockResolvedValue(session);
		return session;
	}

	/** A Gym that knows only Linear, with a tenant that answers each request. */
	function linearGym(handle: AgentSimulationGymTenant['handle']): AgentSimulationGym {
		return {
			ready: async () => {},
			vendorForNodeType: async (nodeType) => (nodeType === LINEAR_TOOL ? 'linear' : undefined),
			vendorForHost: async (host) => (host === 'api.linear.app' ? 'linear' : undefined),
			mcpServerForHost: async () => undefined,
			credentialFields: async () => undefined,
			openTenant: async (id) => ({
				id,
				handle,
				signingSecret: async () => undefined,
				close: async () => {},
			}),
		};
	}

	const slackChannels = AgentTestWorldResourceLocatorRequestDto.parse({
		path: 'parameters.channelId',
		nodeTypeAndVersion: { name: SLACK_TOOL, version: 2.3 },
		currentNodeParameters: { authentication: 'accessToken', resource: 'message' },
		methodName: 'getChannels',
		credentials: { slackApi: { id: 'cred-1', name: 'Slack' } },
		testChatId: 'chat-1',
	});

	const linearTeams = AgentTestWorldOptionsRequestDto.parse({
		path: 'parameters.teamId',
		nodeTypeAndVersion: { name: LINEAR_TOOL, version: 1.1 },
		currentNodeParameters: { authentication: 'apiToken', resource: 'issue' },
		methodName: 'getTeams',
		credentials: { linearApi: { id: 'cred-2', name: 'Linear' } },
		testChatId: 'chat-1',
	});

	it('lists the Slack channels of the test world, and Slack gets nothing', async () => {
		const slack = nock('https://slack.com').get(/.*/).reply(200, { ok: true, channels: [] });
		await openChat(new TsAiGym(logger));

		const { result, hint, fromTestWorld } = await service.getResourceLocatorResults(
			owner,
			slackChannels,
		);

		expect(hint).toBeUndefined();
		expect(fromTestWorld).toBe(true);
		expect(result.results).toEqual([
			{ name: 'general', value: 'C01GENERAL1' },
			{ name: 'random', value: 'C01RANDOM01' },
		]);
		expect(slack.isDone()).toBe(false);
		expect(sessions.getSession).toHaveBeenCalledWith({ ...owner, testChatId: 'chat-1' });
		// A dropdown is not a request of the agent.
		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('lists the Linear teams of the test world, and Linear gets nothing', async () => {
		const linear = nock('https://api.linear.app').post(/.*/).reply(200, {});
		const handle = vi.fn<AgentSimulationGymTenant['handle']>(async () => ({
			statusCode: 200,
			headers: { 'content-type': 'application/json' },
			body: {
				data: {
					teams: {
						nodes: [{ id: 'team-1', name: 'Engineering' }],
						pageInfo: { hasNextPage: false, endCursor: null },
					},
				},
			},
		}));
		await openChat(linearGym(handle));

		const { result, hint } = await service.getOptions(owner, linearTeams);

		expect(hint).toBeUndefined();
		expect(result).toEqual([{ name: 'Engineering', value: 'team-1' }]);
		const [vendor, request] = handle.mock.calls[0] as [string, GymRequest];
		expect(vendor).toBe('linear');
		expect(request).toMatchObject({ method: 'POST', url: 'https://api.linear.app/graphql' });
		expect(linear.isDone()).toBe(false);
		// The Gym answered, so the LLM mock had nothing to do.
		expect(llmMock.openWorld).not.toHaveBeenCalled();
	});

	it('does not report a list as test world values when the node has the list itself', async () => {
		await openChat(new TsAiGym(logger));
		const timezones = AgentTestWorldResourceLocatorRequestDto.parse({
			path: 'parameters.timezone',
			nodeTypeAndVersion: { name: CALENDAR_TOOL, version: 1.3 },
			currentNodeParameters: { resource: 'calendar', operation: 'availability' },
			methodName: 'getTimezones',
			filter: 'Europe/Berlin',
			testChatId: 'chat-1',
		});

		await expect(service.getResourceLocatorResults(owner, timezones)).resolves.toEqual({
			result: { results: [{ name: 'Europe/Berlin', value: 'Europe/Berlin' }] },
		});
	});

	it('opens no database connection for a lookup of a database node', async () => {
		// The node connects with its own client, not with a request that the world sees.
		const connect = vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
			this: Socket,
		) {
			process.nextTick(() => this.destroy(new Error('The test opened a connection.')));
			return this;
		});
		// The credential fits the node, so only the check of the test chat can stop the lookup.
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
		try {
			await openChat(new TsAiGym(logger));
			const postgresTables = AgentTestWorldResourceLocatorRequestDto.parse({
				path: 'parameters.table',
				nodeTypeAndVersion: { name: POSTGRES_TOOL, version: 2.6 },
				currentNodeParameters: {
					operation: 'select',
					schema: { __rl: true, mode: 'list', value: 'public' },
				},
				methodName: 'tableSearch',
				credentials: { postgres: { id: 'cred-3', name: 'Postgres' } },
				testChatId: 'chat-1',
			});

			const { result, hint } = await service.getResourceLocatorResults(owner, postgresTables);

			expect(result).toEqual({ results: [] });
			expect(hint).toBe(
				'The test world cannot fill this list. This node does not use HTTP, so the simulator cannot answer it.',
			);
			expect(connect).not.toHaveBeenCalled();
			expect(mockGetBase).not.toHaveBeenCalled();
		} finally {
			connect.mockRestore();
		}
	});

	it('reads no Data Table of the instance for a lookup of a Data Table node', async () => {
		// The Data Tables of the instance, which the lookup must not list.
		dataTableProxyProvider.getDataTableAggregateProxy.mockResolvedValue(
			mock<Awaited<ReturnType<DataTableProxyProvider['getDataTableAggregateProxy']>>>({
				getProjectId: () => 'project-1',
				getManyAndCount: async () => ({
					count: 1,
					data: [mock({ id: 'dt-1', name: 'Customers' })],
				}),
			}),
		);
		await openChat(new TsAiGym(logger));
		const dataTables = AgentTestWorldResourceLocatorRequestDto.parse({
			path: 'parameters.dataTableId',
			nodeTypeAndVersion: { name: DATA_TABLE_TOOL, version: 1 },
			currentNodeParameters: { resource: 'row', operation: 'get' },
			methodName: 'tableSearch',
			testChatId: 'chat-1',
		});

		const { result, hint } = await service.getResourceLocatorResults(owner, dataTables);

		expect(result).toEqual({ results: [] });
		expect(hint).toBe(
			'The test world cannot fill this list. This node reads or changes data stored in n8n, which the simulator cannot see.',
		);
		expect(dataTableProxyProvider.getDataTableAggregateProxy).not.toHaveBeenCalled();
		expect(dataTableProxyProvider.getDataTableProxy).not.toHaveBeenCalled();
		expect(mockGetBase).not.toHaveBeenCalled();
	});

	it('gives an empty list and a hint when the test world does not have the service', async () => {
		const linear = nock('https://api.linear.app').post(/.*/).reply(200, {});
		// The test world of this chat has only the Slack provider.
		await openChat(new TsAiGym(logger), ['slack']);

		const { result, hint } = await service.getOptions(owner, linearTeams);

		expect(result).toEqual([]);
		expect(hint).toBe(
			'The test world cannot fill this list. The test world does not have api.linear.app.',
		);
		expect(linear.isDone()).toBe(false);
		// A list is never made up.
		expect(llmMock.openWorld).not.toHaveBeenCalled();
	});

	it('gives an empty list and a hint when the test world fails the request', async () => {
		await openChat(linearGym(async () => ({ statusCode: 501, headers: {}, body: {} })));

		const { result, hint } = await service.getOptions(owner, linearTeams);

		expect(result).toEqual([]);
		expect(hint).toContain('The test world does not support POST api.linear.app/graphql yet.');
		expect(llmMock.openWorld).not.toHaveBeenCalled();
	});

	it('gives an empty list and a hint before the test chat has a world', async () => {
		sessions.getSession.mockResolvedValue(undefined);

		await expect(service.getOptions(owner, linearTeams)).resolves.toEqual({
			result: [],
			hint: NO_TEST_WORLD_HINT,
		});
		await expect(
			service.getResourceLocatorResults(owner, { ...slackChannels, testChatId: undefined }),
		).resolves.toEqual({ result: { results: [] }, hint: NO_TEST_WORLD_HINT });
		expect(sessions.getSession).toHaveBeenCalledTimes(1);
		expect(mockGetBase).not.toHaveBeenCalled();
	});
});
