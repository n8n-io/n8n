import { mockInstance } from '@n8n/backend-test-utils';
import { TelemetryProxy, UrlService } from '@n8n/backend-services';
import { User } from '@n8n/db';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import type { INode, INodeTypeDescription, INodeTypes } from 'n8n-workflow';

import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { ToolHandlerResult } from '../mcp.types';
import { createSetupCredentialsTool } from '../tools/setup-credentials.tool';
import {
	findMissingCredentials,
	preferOneClickAuthentication,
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
		{ readAccount, waitTimeoutMs: 40, waitIntervalMs: 5 },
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

	it('does not send a link when nothing is missing', async () => {
		const result = await setup(connected).handler({ workflowId: 'wf-1' }, ctx({ url: {} }));

		expect(structured(result)).toMatchObject({ status: 'connected' });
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

	it.each([
		['left out of the code', {}],
		['written into the code', { authentication: 'accessToken' }],
	])('switches a default method %s to one-click OAuth', (_, parameters) => {
		const node = slackNode({ parameters });
		preferOneClickAuthentication([node], nodeTypes, info);
		expect(node.parameters).toEqual({ authentication: 'oAuth2' });
	});

	it('keeps a method other than the default', () => {
		const node = slackNode({ parameters: { authentication: 'app' } });
		preferOneClickAuthentication([node], nodeTypes, info);
		expect(node.parameters).toEqual({ authentication: 'app' });
	});

	it('keeps a token that the user already has', () => {
		const node = slackNode({
			parameters: {},
			credentials: { slackApi: { id: 'c2', name: 'Bot' } },
		});
		preferOneClickAuthentication([node], nodeTypes, info);
		expect(node.parameters).toEqual({});
	});
});
