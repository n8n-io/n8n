import type { BuiltTool } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { AgentsConfig } from '@n8n/config';
import type { CredentialsFinderService } from '@n8n/backend-services';
import {
	CredentialAccessRepository,
	CredentialsRepository,
	type CredentialsEntity,
	type User,
	type WorkflowRepository,
} from '@n8n/db';
import nock from 'nock';
import { HttpRequest } from 'n8n-nodes-base/dist/nodes/HttpRequest/HttpRequest.node';
import { GoogleSheets } from 'n8n-nodes-base/dist/nodes/Google/Sheet/GoogleSheets.node';
import { Linear } from 'n8n-nodes-base/dist/nodes/Linear/Linear.node';
import { Slack } from 'n8n-nodes-base/dist/nodes/Slack/Slack.node';
import type {
	ICredentialDataDecryptedObject,
	ICredentialsHelper,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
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
import { TsAiGym } from '../gym/ts-ai-gym';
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

const GENERAL_CHANNEL = 'C01GENERAL1';
const SLACK_VERSION = 2.3;
const HTTP_REQUEST_VERSION = 4.2;
const LINEAR_VERSION = 1.1;
const SHEETS_VERSION = 4.7;
const MESSAGE = 'The release is out';
const ISSUE_TITLE = 'The login page does not load';

const slackChannel = { __rl: true, mode: 'id', value: GENERAL_CHANNEL };
const slackCredentials = { slackApi: { id: 'cred-1', name: 'Slack' } };
const linearCredentials = { linearApi: { id: 'cred-2', name: 'Linear' } };
const sheetsCredentials = { googleSheetsOAuth2Api: { id: 'cred-3', name: 'Google Sheets' } };
const nodeTools = {
	Send_Slack: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: SLACK_VERSION,
		nodeParameters: {
			authentication: 'accessToken',
			resource: 'message',
			operation: 'post',
			select: 'channel',
			channelId: slackChannel,
			messageType: 'text',
			text: MESSAGE,
			otherOptions: { includeLinkToWorkflow: false },
		},
		credentials: slackCredentials,
	},
	Read_Slack: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: SLACK_VERSION,
		nodeParameters: {
			authentication: 'accessToken',
			resource: 'channel',
			operation: 'history',
			channelId: slackChannel,
			returnAll: true,
			filters: {},
		},
		credentials: slackCredentials,
	},
	Create_Channel: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: SLACK_VERSION,
		nodeParameters: {
			authentication: 'accessToken',
			resource: 'channel',
			operation: 'create',
			channelId: 'launch',
			channelVisibility: 'public',
		},
		credentials: slackCredentials,
	},
	React_Slack: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: SLACK_VERSION,
		nodeParameters: {
			authentication: 'accessToken',
			resource: 'reaction',
			operation: 'add',
			channelId: slackChannel,
			timestamp: '1796841258.000100',
			name: 'tada',
		},
		credentials: slackCredentials,
	},
	Find_Linear_Team: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: {
			method: 'POST',
			url: 'https://api.linear.app/graphql',
			sendBody: true,
			specifyBody: 'json',
			jsonBody: '{"query": "{ teams { nodes { id name } } }"}',
			options: {},
		},
		credentials: undefined,
	},
	Create_Issue: {
		nodeType: 'n8n-nodes-base.linear',
		nodeTypeVersion: LINEAR_VERSION,
		nodeParameters: {
			authentication: 'apiToken',
			resource: 'issue',
			operation: 'create',
			teamId: '',
			title: ISSUE_TITLE,
			additionalFields: { description: 'Since the last release', priorityId: 2 },
		},
		credentials: linearCredentials,
	},
	Read_Issue: {
		nodeType: 'n8n-nodes-base.linear',
		nodeTypeVersion: LINEAR_VERSION,
		nodeParameters: {
			authentication: 'apiToken',
			resource: 'issue',
			operation: 'get',
			issueId: '',
		},
		credentials: linearCredentials,
	},
	Create_Spreadsheet: {
		nodeType: 'n8n-nodes-base.googleSheets',
		nodeTypeVersion: SHEETS_VERSION,
		nodeParameters: {
			authentication: 'oAuth2',
			resource: 'spreadsheet',
			operation: 'create',
			title: 'Release budget',
			options: {},
		},
		credentials: sheetsCredentials,
	},
	Find_Spreadsheet: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: {
			method: 'GET',
			url: "https://www.googleapis.com/drive/v3/files?q=name contains 'Release' and mimeType = 'application/vnd.google-apps.spreadsheet'&fields=files(id, name, webViewLink)",
			options: {},
		},
		credentials: undefined,
	},
	Append_Row: {
		nodeType: 'n8n-nodes-base.googleSheets',
		nodeTypeVersion: SHEETS_VERSION,
		nodeParameters: {
			authentication: 'oAuth2',
			resource: 'sheet',
			operation: 'append',
			documentId: { __rl: true, mode: 'id', value: '' },
			sheetName: { __rl: true, mode: 'name', value: 'Sheet1' },
			// On an empty sheet the node writes the keys of the input as the header row.
			columns: { mappingMode: 'autoMapInputData', value: {} },
			options: {},
		},
		credentials: sheetsCredentials,
	},
	Read_Rows: {
		nodeType: 'n8n-nodes-base.googleSheets',
		nodeTypeVersion: SHEETS_VERSION,
		nodeParameters: {
			authentication: 'oAuth2',
			resource: 'sheet',
			operation: 'read',
			documentId: { __rl: true, mode: 'id', value: '' },
			sheetName: { __rl: true, mode: 'name', value: 'Sheet1' },
			filtersUI: {},
			options: {},
		},
		credentials: sheetsCredentials,
	},
	Create_Deal: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: {
			method: 'POST',
			url: 'https://api.pipedrive.com/api/v2/deals',
			sendBody: true,
			specifyBody: 'json',
			jsonBody: '{"title": "New deal"}',
			options: {},
		},
		credentials: undefined,
	},
	Read_Gym_Admin: {
		nodeType: 'n8n-nodes-base.httpRequest',
		nodeTypeVersion: HTTP_REQUEST_VERSION,
		nodeParameters: { method: 'GET', url: 'https://slack.com/_sim/v1/manifest', options: {} },
		credentials: undefined,
	},
} as const;
type ToolName = keyof typeof nodeTools;

const agentConfig = {
	name: 'Release bot',
	instructions: 'Tell the team about each release',
	model: 'anthropic/claude-sonnet-4-5',
	tools: Object.entries(nodeTools).map(([name, node]) => ({
		type: 'node',
		name,
		node: {
			nodeType: node.nodeType,
			nodeTypeVersion: node.nodeTypeVersion,
			nodeParameters: node.nodeParameters,
		},
	})),
} as unknown as AgentJsonConfig;

const slackCredentialProperties: INodeProperties[] = [
	{
		displayName: 'Access Token',
		name: 'accessToken',
		type: 'string',
		typeOptions: { password: true },
		default: '',
	},
	{
		displayName: 'Signature Secret',
		name: 'signatureSecret',
		type: 'string',
		typeOptions: { password: true },
		default: '',
	},
];

const linearCredentialProperties: INodeProperties[] = [
	{
		displayName: 'API Key',
		name: 'apiKey',
		type: 'string',
		typeOptions: { password: true },
		default: '',
	},
];

/**
 * A test chat on the AI Gym (`@n8n/ai-gym-ts`). The real Slack, Linear, Google Sheets and HTTP
 * Request nodes run through the real node executor.
 */
describe('a test chat on the AI Gym', () => {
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
	const realSlack = { accessToken: 'xoxb-real-looking-token', signatureSecret: 'real-secret' };
	const realLinear = { apiKey: 'lin_api_real_looking_key' };
	const realSheets = {
		clientId: 'real-client',
		clientSecret: 'real-secret',
		accessTokenUrl: 'https://oauth2.googleapis.com/token',
		authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
		scope: 'https://www.googleapis.com/auth/spreadsheets',
		authentication: 'body',
		grantType: 'authorizationCode',
		oauthTokenData: { access_token: 'ya29.real-looking', refresh_token: 'real-refresh' },
	};
	let service: SimulationSessionService;
	let toolCalls = 0;

	beforeAll(() => {
		nock.disableNetConnect();
		const nodes: Record<string, Slack | Linear | GoogleSheets | HttpRequest> = {
			'n8n-nodes-base.slack': new Slack(),
			'n8n-nodes-base.linear': new Linear(),
			'n8n-nodes-base.googleSheets': new GoogleSheets(),
			'n8n-nodes-base.httpRequest': new HttpRequest(),
		};
		nodeTypes.getByNameAndVersion.mockImplementation((type, version) =>
			NodeHelpers.getVersionedNodeType(nodes[type], version),
		);

		const gymProvider = new AgentSimulationGymProvider();
		gymProvider.bind(new TsAiGym(logger, { simulationGymProviders: '' } as AgentsConfig));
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
		await service.shutdown();
		nock.enableNetConnect();
	});

	beforeEach(() => {
		nock.cleanAll();
		const stored = [
			mock<CredentialsEntity>({ id: 'cred-1', name: 'Slack', type: 'slackApi' }),
			mock<CredentialsEntity>({ id: 'cred-2', name: 'Linear', type: 'linearApi' }),
			mock<CredentialsEntity>({
				id: 'cred-3',
				name: 'Google Sheets',
				type: 'googleSheetsOAuth2Api',
			}),
		];
		credentialsRepository.findCredentialsUsableInProject.mockImplementation(
			async (_projectId, ids) => stored.filter((credential) => ids?.includes(credential.id)),
		);
		const credentialsHelper = mock<ICredentialsHelper>();
		credentialsHelper.getParentTypes.mockReturnValue([]);
		credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
		const decrypted: Record<string, ICredentialDataDecryptedObject> = {
			slackApi: realSlack,
			linearApi: realLinear,
			googleSheetsOAuth2Api: realSheets,
		};
		const properties: Record<string, INodeProperties[]> = {
			slackApi: slackCredentialProperties,
			linearApi: linearCredentialProperties,
			googleSheetsOAuth2Api: [],
		};
		credentialsHelper.getDecrypted.mockImplementation(
			async (_data, _details, type) => decrypted[type],
		);
		credentialsHelper.getCredentialsProperties.mockImplementation((type) => properties[type]);
		credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, options) => options as IHttpRequestOptions,
		);
		mockGetBase.mockResolvedValue({ credentialsHelper, variables: {}, restApiUrl: '' });
	});

	async function openTestChat(testChatId: string): Promise<SimulationSession> {
		const session = await service.openForDraftRun({
			user,
			agentId: 'agent-1',
			projectId: 'project-1',
			testChatId,
			message: 'Post the release note',
			testRunRequested: true,
		});
		if (!session) throw new Error('The chat did not open as a test run');
		return session;
	}

	/** `parameters` replaces node parameters, for example an ID that an earlier tool returned. */
	async function callTool(
		session: SimulationSession,
		name: ToolName,
		parameters: Record<string, unknown> = {},
		input: INodeExecutionData[] = [{ json: {} }],
	) {
		const node = nodeTools[name];
		const nodeParameters = { ...node.nodeParameters, ...parameters };
		const toolCallId = `tc-${++toolCalls}`;
		const tool: BuiltTool = {
			name,
			description: name,
			metadata: { kind: 'node', nodeType: node.nodeType, nodeParameters },
			handler: async () => {
				const result = await executor.executeInline({
					nodeType: node.nodeType,
					nodeTypeVersion: node.nodeTypeVersion,
					nodeParameters,
					inputData: input,
					projectId: 'project-1',
					nodeName: name,
					...(node.credentials ? { credentialDetails: node.credentials } : {}),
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
			{ tool, toolCallId, input: {} },
			async () => await tool.handler!({}, {}),
		)) as INodeExecutionData[];
		return { toolCallId, output };
	}

	const messageTexts = (history: INodeExecutionData[]) => history.map((item) => item.json.text);

	it('holds a Slack post, serves it from the tenant, and shows it to a later read', async () => {
		const slackApi = nock('https://slack.com').persist().post(/.*/).reply(200, { ok: true });
		const session = await openTestChat('chat-write-read');

		const post = await callTool(session, 'Send_Slack');

		expect(post.output[0].json).toMatchObject({
			ok: true,
			channel: GENERAL_CHANNEL,
			message: { text: MESSAGE },
		});
		expect(session.takeDecision(post.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_write'],
		});

		const read = await callTool(session, 'Read_Slack');

		expect(messageTexts(read.output)).toContain(MESSAGE);
		expect(session.takeDecision(read.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_read'],
		});
		expect(slackApi.isDone()).toBe(false);
	});

	it('creates a Slack channel in the tenant', async () => {
		const session = await openTestChat('chat-create-channel');

		const created = await callTool(session, 'Create_Channel');

		expect(created.output[0].json).toMatchObject({ name: 'launch', is_channel: true });
		expect(session.takeDecision(created.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});
	});

	it('blocks a Slack method that the Gym does not implement, as unsupported', async () => {
		const session = await openTestChat('chat-unsupported-method');

		await expect(callTool(session, 'React_Slack')).rejects.toThrow();

		expect(session.takeDecision(`tc-${toolCalls}`)).toEqual({
			route: 'blocked',
			reason: 'unsupported_by_simulator',
			detail:
				'Slack in the test world does not support reactions.add yet. It supports auth.test, chat.postMessage, chat.update, chat.delete, conversations.history, conversations.list, conversations.create, users.info and incoming webhooks.',
		});
	});

	it('creates a Linear issue with the Linear node and reads it back', async () => {
		const linearApi = nock('https://api.linear.app').persist().post(/.*/).reply(200, {});
		const session = await openTestChat('chat-linear');

		const teams = await callTool(session, 'Find_Linear_Team');
		const team = (teams.output[0].json as { data: { teams: { nodes: Array<{ id: string }> } } })
			.data.teams.nodes[0];

		const created = await callTool(session, 'Create_Issue', { teamId: team.id });

		expect(created.output[0].json).toMatchObject({
			identifier: 'ENG-1',
			title: ISSUE_TITLE,
			description: 'Since the last release',
			priority: 2,
			state: { name: 'Backlog' },
			team: { id: team.id, name: 'Engineering' },
			creator: { displayName: 'Mia Ops' },
		});
		expect(session.takeDecision(created.toolCallId)).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_write'],
		});

		const read = await callTool(session, 'Read_Issue', { issueId: 'ENG-1' });

		expect(read.output[0].json).toMatchObject({ identifier: 'ENG-1', title: ISSUE_TITLE });
		expect(session.takeDecision(read.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});
		expect(linearApi.isDone()).toBe(false);
	});

	it('creates a spreadsheet, finds it, appends a row and reads it with the Google Sheets node', async () => {
		const google = nock(/googleapis\.com/)
			.persist()
			.get(/.*/)
			.reply(200, {})
			.post(/.*/)
			.reply(200, {});
		const session = await openTestChat('chat-sheets');

		const created = await callTool(session, 'Create_Spreadsheet');
		const spreadsheet = created.output[0].json as { spreadsheetId: string; sheets: unknown[] };
		expect(spreadsheet).toMatchObject({
			spreadsheetId: expect.stringMatching(/^1[0-9A-Za-z]{32}$/),
			properties: { title: 'Release budget' },
			sheets: [{ properties: { title: 'Sheet1', sheetId: 0 } }],
		});
		expect(session.takeDecision(created.toolCallId)).toMatchObject({
			route: 'simulated',
			reason: 'served_from_world',
		});

		const found = await callTool(session, 'Find_Spreadsheet');
		expect(found.output[0].json).toEqual({
			files: [
				{
					id: spreadsheet.spreadsheetId,
					name: 'Release budget',
					webViewLink: `https://docs.google.com/spreadsheets/d/${spreadsheet.spreadsheetId}/edit`,
				},
			],
		});

		const documentId = { __rl: true, mode: 'id', value: spreadsheet.spreadsheetId };
		const appended = await callTool(session, 'Append_Row', { documentId }, [
			{ json: { item: 'Laptops', cost: '1200' } },
		]);
		expect(appended.output[0].json).toMatchObject({ item: 'Laptops', cost: '1200' });

		const read = await callTool(session, 'Read_Rows', { documentId });
		expect(read.output.map((row) => row.json)).toEqual([
			{ row_number: 2, item: 'Laptops', cost: '1200' },
		]);
		expect(google.isDone()).toBe(false);
	});

	it('appends to and reads a spreadsheet that the tool names and the test world does not have yet', async () => {
		const session = await openTestChat('chat-sheets-stand-in');
		// The ID of a real spreadsheet, as a tool that was set up against Google has it.
		const documentId = {
			__rl: true,
			mode: 'id',
			value: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
		};

		const appended = await callTool(session, 'Append_Row', { documentId }, [
			{ json: { item: 'Chairs', cost: '300' } },
		]);
		const read = await callTool(session, 'Read_Rows', { documentId });

		expect(appended.output[0].json).toMatchObject({ item: 'Chairs', cost: '300' });
		expect(read.output.map((row) => row.json)).toEqual([
			{ row_number: 2, item: 'Chairs', cost: '300' },
		]);
	});

	it('blocks a host that the Gym does not simulate', async () => {
		const session = await openTestChat('chat-pipedrive');

		await expect(callTool(session, 'Create_Deal')).rejects.toThrow();

		expect(session.takeDecision(`tc-${toolCalls}`)).toEqual({
			route: 'blocked',
			reason: 'unsupported_by_simulator',
			detail: 'The test world does not have api.pipedrive.com.',
		});
	});

	it('blocks a tool that asks for a service route', async () => {
		const session = await openTestChat('chat-admin');

		await expect(callTool(session, 'Read_Gym_Admin')).rejects.toThrow();

		expect(session.takeDecision(`tc-${toolCalls}`)).toMatchObject({
			route: 'blocked',
			reason: 'unsupported_by_simulator',
		});
	});

	it('keeps the tenants of two test chats apart', async () => {
		const one = await openTestChat('chat-one');
		const other = await openTestChat('chat-other');

		await callTool(one, 'Send_Slack');

		const read = await callTool(other, 'Read_Slack');
		expect(messageTexts(read.output)).not.toContain(MESSAGE);
	});

	it('gives a new test run a new tenant that has no data of the previous run', async () => {
		const first = await openTestChat('chat-new-run');
		await callTool(first, 'Send_Slack');

		service.resetForTestChat({
			userId: user.id,
			projectId: 'project-1',
			agentId: 'agent-1',
			testChatId: 'chat-new-run',
		});
		const second = await openTestChat('chat-new-run');

		expect(second.worldId).not.toBe(first.worldId);
		const read = await callTool(second, 'Read_Slack');
		expect(messageTexts(read.output)).not.toContain(MESSAGE);
	});

	it('gives the Slack credential the signing secret of the tenant, and no stored secret', async () => {
		const session = await openTestChat('chat-secret');
		const additionalData = (await mockGetBase()) as IWorkflowExecuteAdditionalData;
		session.instrumentation().configureToolAdditionalData?.(additionalData, {
			toolName: 'Send_Slack',
			toolKind: 'node',
		});

		const credentials = await additionalData.credentialsHelper.getDecrypted(
			additionalData,
			{ id: 'cred-1', name: 'Slack' },
			'slackApi',
			'manual',
		);

		expect(credentials.signatureSecret).toEqual(expect.any(String));
		expect(credentials.signatureSecret).not.toBe(realSlack.signatureSecret);
		expect(credentials.accessToken).not.toBe(realSlack.accessToken);
	});
});
