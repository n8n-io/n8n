import { mockInstance } from '@n8n/backend-test-utils';
import { CredentialsFinderService, TelemetryProxy, UrlService } from '@n8n/backend-services';
import { CredentialsEntity, User } from '@n8n/db';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import {
	CREDENTIAL_BLANKING_VALUE,
	CREDENTIAL_EMPTY_VALUE,
	type INode,
	type INodeTypeDescription,
	type INodeTypes,
} from 'n8n-workflow';

import { CredentialsService } from '@/credentials/credentials.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { ToolHandlerResult } from '../mcp.types';
import { createAccountReader, createConnectionReader } from '../tools/credential-utils';
import { createSetupCredentialsTool } from '../tools/setup-credentials.tool';
import {
	findMissingCredentials,
	preferReadyAuthentication,
	type CredentialSetupInfo,
} from '../tools/workflow-builder/missing-credentials';

const CONNECT_URL = 'https://n8n.example.com/connect/wf-1?user=user-1';

const slackDescription = {
	name: 'slack',
	version: 1,
	defaults: {},
	inputs: ['main'],
	outputs: ['main'],
	properties: [
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			options: [
				{ name: 'Token', value: 'accessToken' },
				{ name: 'OAuth2', value: 'oAuth2' },
				{ name: 'App', value: 'app' },
			],
			default: 'accessToken',
		},
	],
	credentials: [
		{ name: 'slackApi', displayOptions: { show: { authentication: ['accessToken'] } } },
		{ name: 'slackOAuth2Api', displayOptions: { show: { authentication: ['oAuth2'] } } },
		{ name: 'slackAppApi', displayOptions: { show: { authentication: ['app'] } } },
	],
} as unknown as INodeTypeDescription;

const nodeTypes = {
	getByNameAndVersion: () => ({ description: slackDescription }),
} as unknown as INodeTypes;

const slackNode = (overrides: Partial<INode> = {}): INode => ({
	id: 'node-1',
	name: 'Send Agenda',
	type: 'n8n-nodes-base.slack',
	typeVersion: 1,
	position: [0, 0],
	parameters: { authentication: 'oAuth2' },
	...overrides,
});

const connected = slackNode({ credentials: { slackOAuth2Api: { id: 'c1', name: 'Slack' } } });

const info: CredentialSetupInfo = {
	getDisplayName: (type) => (type === 'slackOAuth2Api' ? 'Slack OAuth2 API' : type),
	isOneClick: (type) => type === 'slackOAuth2Api',
};

const user = Object.assign(new User(), { id: 'user-1' });

const workflowWith = (node: INode) => ({
	id: 'wf-1',
	name: 'Daily agenda',
	nodes: [node],
	isArchived: false,
	settings: { availableInMCP: true },
});

const readAccount = vi.fn();
const isConnected = vi.fn();

const setup = (...reads: INode[]) => {
	const findWorkflowForUser = vi.fn();
	for (const node of reads) findWorkflowForUser.mockResolvedValueOnce(workflowWith(node));
	findWorkflowForUser.mockResolvedValue(workflowWith(reads[reads.length - 1]));

	return createSetupCredentialsTool(
		user,
		mockInstance(WorkflowFinderService, { findWorkflowForUser }),
		nodeTypes,
		mockInstance(UrlService, {
			getInstanceBaseUrl: vi.fn().mockReturnValue('https://n8n.example.com'),
		}),
		mockInstance(TelemetryProxy, { track: vi.fn() }),
		info,
		{ readAccount, isConnected, waitTimeoutMs: 40, waitIntervalMs: 5 },
	);
};

const ctx = (elicitation?: Record<string, unknown>, action?: 'accept' | 'decline' | 'cancel') => ({
	mcpReq: {
		envelope: elicitation ? { [CLIENT_CAPABILITIES_META_KEY]: { elicitation } } : {},
		inputResponses: action ? { connect: { action } } : undefined,
	},
});

const structured = (result: ToolHandlerResult) => {
	if (!('structuredContent' in result)) throw new Error('expected a tool result');
	return result.structuredContent as Record<string, unknown>;
};

describe('setup_credentials MCP tool', () => {
	beforeEach(() => isConnected.mockReset().mockResolvedValue(true));

	it('sends a link request to a client that can open links', async () => {
		const result = await setup(slackNode()).handler({ workflowId: 'wf-1' }, ctx({ url: {} }));

		expect(result).toMatchObject({
			resultType: 'input_required',
			inputRequests: {
				connect: {
					params: {
						mode: 'url',
						url: CONNECT_URL,
						message: expect.stringContaining('Connect Slack to finish "Daily agenda"'),
					},
				},
			},
		});
	});

	// A bare `elicitation: {}` means forms only, and a form must not ask for secrets.
	it.each([
		['no elicitation', undefined],
		['forms only', {}],
	])('returns the link as text to a client with %s', async (_label, elicitation) => {
		const result = await setup(slackNode()).handler({ workflowId: 'wf-1' }, ctx(elicitation));

		expect(structured(result)).toMatchObject({ status: 'pending', connectUrl: CONNECT_URL });
	});

	it('waits for the user to finish after the link opens', async () => {
		vi.useFakeTimers();
		try {
			const tool = setup(slackNode(), slackNode(), connected);
			const pending = tool.handler({ workflowId: 'wf-1' }, ctx({ url: {} }, 'accept'));
			await vi.advanceTimersByTimeAsync(40);

			expect(structured(await pending)).toMatchObject({
				status: 'connected',
				missingCredentials: [],
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([['U123'], [undefined]])('reports the account that signed in as %s', async (account) => {
		readAccount.mockResolvedValue(account);
		const result = await setup(connected).handler({ workflowId: 'wf-1' }, ctx({ url: {} }));

		expect(structured(result).connectedAccounts).toEqual([
			{ credentialType: 'slackOAuth2Api', credentialId: 'c1', account },
		]);
	});

	it('stops waiting and reports what is still missing', async () => {
		const result = await setup(slackNode()).handler(
			{ workflowId: 'wf-1' },
			ctx({ url: {} }, 'accept'),
		);

		expect(structured(result)).toMatchObject({
			status: 'pending',
			missingCredentials: [{ credentialType: 'slackOAuth2Api', nodeNames: ['Send Agenda'] }],
		});
	});

	it.each([
		['decline', 'declined'],
		// A request that times out also arrives as `cancel`.
		['cancel', 'pending'],
	] as const)('after %s, returns %s without a new request', async (action, status) => {
		const result = await setup(slackNode()).handler(
			{ workflowId: 'wf-1' },
			ctx({ url: {} }, action),
		);

		expect(structured(result)).toMatchObject({ status });
	});

	it('stays pending while an assigned credential has no completed sign-in', async () => {
		isConnected.mockResolvedValue(false);
		const result = await setup(connected).handler({ workflowId: 'wf-1' }, ctx());

		expect(structured(result)).toMatchObject({
			status: 'pending',
			missingCredentials: [{ credentialType: 'slackOAuth2Api', nodeNames: ['Send Agenda'] }],
		});
	});

	it('does not send a link when nothing is missing', async () => {
		const result = await setup(connected).handler({ workflowId: 'wf-1' }, ctx({ url: {} }));

		expect(structured(result)).toMatchObject({ status: 'connected' });
	});
});

describe('createAccountReader', () => {
	const createReader = (accountIdentifier: string, allowedToolNames?: Set<string>) =>
		createAccountReader(
			user,
			allowedToolNames,
			mockInstance(CredentialsService, {
				decrypt: vi.fn().mockResolvedValue({ accountIdentifier }),
			}),
			mockInstance(CredentialsFinderService, {
				// The user can edit `own` and can only use `shared`.
				findCredentialForUser: vi.fn(async (id: string, _user: User, scopes: string[]) =>
					id === 'own' || !scopes.includes('credential:update') ? new CredentialsEntity() : null,
				),
			}),
		);

	it.each([
		['a service user ID', 'own', 'U123', 'U123'],
		['an email address', 'own', 'ada@example.com', undefined],
		['an account that the user cannot edit', 'shared', 'U123', undefined],
	])('handles %s', async (_label, id, identifier, expected) => {
		expect(await createReader(identifier)?.(id)).toBe(expected);
	});

	it('is not available to a grant that cannot read credentials', () => {
		expect(createReader('U123', new Set(['setup_credentials']))).toBeUndefined();
	});
});

describe('createConnectionReader', () => {
	const read = async (
		credential: Partial<CredentialsEntity> | null,
		{
			data = {},
			connectedByMe,
			exists = true,
		}: { data?: Record<string, string>; connectedByMe?: boolean; exists?: boolean } = {},
	) => {
		const entity = credential && Object.assign(new CredentialsEntity(), { id: 'c1' }, credential);
		const isConnectedNow = createConnectionReader(
			user,
			mockInstance(CredentialsService, {
				isOAuthCredentialType: (type: string) => type === 'slackOAuth2Api',
				decrypt: vi.fn().mockResolvedValue(data),
				populateConnectedByMe: vi.fn(async (credentials: object[]) => {
					for (const item of credentials) Object.assign(item, { connectedByMe });
				}),
			}),
			mockInstance(CredentialsFinderService, {
				findCredentialForUser: vi.fn().mockResolvedValue(entity),
				findById: vi.fn().mockResolvedValue(exists ? new CredentialsEntity() : null),
			}),
		);
		return await isConnectedNow('c1');
	};
	const slack = { type: 'slackOAuth2Api', isResolvable: false };

	it.each([
		['a completed sign-in', { oauthTokenData: CREDENTIAL_BLANKING_VALUE }, true],
		['a cancelled sign-in', {}, false],
		['an empty token', { oauthTokenData: CREDENTIAL_EMPTY_VALUE }, false],
		['a grant without a user sign-in', { grantType: 'clientCredentials' }, true],
	])('reads the state of an OAuth credential with %s', async (_label, data, expected) => {
		expect(await read(slack, { data })).toBe(expected);
	});

	it.each([true, false])('uses the own connection of the user: %s', async (connectedByMe) => {
		expect(await read({ ...slack, isResolvable: true }, { connectedByMe })).toBe(connectedByMe);
	});

	it('accepts a credential that needs no sign-in or that the user cannot read', async () => {
		expect(await read({ type: 'slackApi', isResolvable: false })).toBe(true);
		expect(await read(null)).toBe(true);
	});

	it('does not accept a deleted credential', async () => {
		expect(await read(null, { exists: false })).toBe(false);
	});
});

describe('missing credentials', () => {
	it('groups nodes by credential type and ignores disabled nodes', () => {
		const nodes = [
			slackNode({ name: 'A' }),
			slackNode({ name: 'B' }),
			slackNode({ name: 'C', disabled: true }),
		];

		expect(findMissingCredentials(nodes, nodeTypes, info)).toEqual([
			{
				credentialType: 'slackOAuth2Api',
				displayName: 'Slack OAuth2 API',
				nodeNames: ['A', 'B'],
				oneClick: true,
			},
		]);
	});

	it('ignores a credential that the node does not require', () => {
		const optional = {
			getByNameAndVersion: () => ({
				description: {
					...slackDescription,
					credentials: [{ name: 'slackOAuth2Api', required: false }],
				},
			}),
		} as unknown as INodeTypes;

		expect(findMissingCredentials([slackNode()], optional, info)).toEqual([]);
	});

	it('does not offer one-click sign-in for an HTTP Request node', () => {
		const nodes = [slackNode(), slackNode({ name: 'HTTP', type: 'n8n-nodes-base.httpRequest' })];

		expect(findMissingCredentials(nodes, nodeTypes, info)).toMatchObject([
			{ nodeNames: ['Send Agenda', 'HTTP'], oneClick: false },
		]);
	});

	it.each([
		['left out of the code', {}],
		['written into the code', { authentication: 'accessToken' }],
	])('switches a default method %s to one-click OAuth', (_, parameters) => {
		const node = slackNode({ parameters });
		expect(preferReadyAuthentication([node], nodeTypes, info, new Set())).toEqual([node]);
		expect(node.parameters).toEqual({ authentication: 'oAuth2' });
	});

	it('uses a method with a saved credential before one-click OAuth', () => {
		const node = slackNode({ parameters: {} });
		preferReadyAuthentication([node], nodeTypes, info, new Set(['slackAppApi']));
		expect(node.parameters).toEqual({ authentication: 'app' });
	});

	it('does not change a parameter that controls what the node does', () => {
		const ftp = {
			getByNameAndVersion: () => ({
				description: {
					...slackDescription,
					properties: [
						{
							displayName: 'Protocol',
							name: 'protocol',
							type: 'options',
							options: [
								{ name: 'FTP', value: 'ftp' },
								{ name: 'SFTP', value: 'sftp' },
							],
							default: 'ftp',
						},
					],
					credentials: [
						{ name: 'ftp', displayOptions: { show: { protocol: ['ftp'] } } },
						{ name: 'sftp', displayOptions: { show: { protocol: ['sftp'] } } },
					],
				},
			}),
		} as unknown as INodeTypes;
		const node = slackNode({ parameters: { protocol: 'ftp' } });

		expect(preferReadyAuthentication([node], ftp, info, new Set(['sftp']))).toEqual([]);
		expect(node.parameters).toEqual({ protocol: 'ftp' });
	});

	it('keeps a method other than the default', () => {
		const node = slackNode({ parameters: { authentication: 'app' } });
		preferReadyAuthentication([node], nodeTypes, info, new Set(['slackOAuth2Api']));
		expect(node.parameters).toEqual({ authentication: 'app' });
	});

	it('keeps a token that the user already has', () => {
		const node = slackNode({
			parameters: {},
			credentials: { slackApi: { id: 'c2', name: 'Bot' } },
		});
		preferReadyAuthentication([node], nodeTypes, info, new Set(['slackApi']));
		expect(node.parameters).toEqual({});
	});
});
