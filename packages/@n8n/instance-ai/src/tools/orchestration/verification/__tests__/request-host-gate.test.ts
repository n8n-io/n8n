import type { WorkflowJSON } from '@n8n/workflow-sdk';

import { createDomainAccessTracker } from '../../../../domain-access';
import type { NodeSimulationVerdict } from '../../../../workflow-loop/workflow-loop-state';
import {
	collectRequestNodes,
	gateRequestHosts,
	resolveStaticRequestHost,
	type RequestNode,
} from '../request-host-gate';

const verdict = (
	nodeName: string,
	value: NodeSimulationVerdict['verdict'] = 'execute',
): NodeSimulationVerdict => ({
	nodeName,
	verdict: value,
	reason: 'Reads data',
	confidence: 'high',
	source: 'deterministic',
});

function workflowWith(nodes: Array<Partial<WorkflowJSON['nodes'][number]>>): WorkflowJSON {
	return {
		name: 'Test',
		nodes: nodes.map((node, index) => ({
			id: `n${index}`,
			name: `Node ${index}`,
			type: 'n8n-nodes-base.set',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			...node,
		})),
		connections: {},
	} as WorkflowJSON;
}

describe('resolveStaticRequestHost', () => {
	it.each([
		['https://api.example.com/v1/items', 'api.example.com'],
		['http://API.Example.com:8080/x', 'api.example.com'],
		['=https://api.example.com/items/{{ $json.id }}', 'api.example.com'],
		['=https://api.example.com?id={{ $json.id }}', 'api.example.com'],
		['=https://api.example.com/{{ $json.path }}', 'api.example.com'],
	])('returns the host of %s', (value, host) => {
		expect(resolveStaticRequestHost(value)).toBe(host);
	});

	it.each([
		['=https://{{ $json.host }}/items'],
		['=https://api.example.com{{ $json.suffix }}'],
		['=https://api.example.com:{{ $json.port }}/x'],
		['=https://user:{{ $json.secret }}@api.example.com/x'],
		['={{ $json.url }}'],
		['ftp://files.example.com/a'],
		['not a url'],
		[''],
		[42],
		[undefined],
	])('returns undefined for %s', (value) => {
		expect(resolveStaticRequestHost(value)).toBeUndefined();
	});
});

describe('collectRequestNodes', () => {
	it('lists nodes with a request URL that verification runs for real', () => {
		const workflow = workflowWith([
			{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
			{
				name: 'Fetch',
				type: 'n8n-nodes-base.httpRequest',
				parameters: { url: 'https://api.example.com/a' },
			},
			{
				name: 'Query',
				type: 'n8n-nodes-base.graphql',
				parameters: { endpoint: '=https://gql.example.com/{{ $json.path }}' },
			},
			{
				name: 'Tool',
				type: 'n8n-nodes-base.httpRequestTool',
				parameters: { url: '={{ $fromAI("url") }}' },
			},
			{ name: 'Edit', type: 'n8n-nodes-base.set', parameters: {} },
		]);

		const nodes = collectRequestNodes({
			workflow,
			plan: ['Fetch', 'Query', 'Tool', 'Edit'].map((name) => verdict(name)),
			pinnedNodeNames: new Set(),
		});

		expect(nodes).toEqual([
			{ nodeName: 'Fetch', url: 'https://api.example.com/a', host: 'api.example.com' },
			{
				nodeName: 'Query',
				url: '=https://gql.example.com/{{ $json.path }}',
				host: 'gql.example.com',
			},
			{ nodeName: 'Tool', url: '={{ $fromAI("url") }}', host: undefined },
		]);
	});

	it('lists Code nodes that can make requests, without a host', () => {
		const workflow = workflowWith([
			{
				name: 'Code',
				type: 'n8n-nodes-base.code',
				parameters: { jsCode: 'return await this.helpers.httpRequest({ url })' },
			},
			{ name: 'Pure Code', type: 'n8n-nodes-base.code', parameters: { jsCode: 'return items' } },
		]);

		const nodes = collectRequestNodes({
			workflow,
			plan: [verdict('Code'), verdict('Pure Code')],
			pinnedNodeNames: new Set(),
		});

		expect(nodes).toEqual([{ nodeName: 'Code' }]);
	});

	it('skips simulated, pinned, disabled and out-of-scope nodes', () => {
		const http = (name: string, extra: Partial<WorkflowJSON['nodes'][number]> = {}) => ({
			name,
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url: 'https://api.example.com/a' },
			...extra,
		});
		const workflow = {
			...workflowWith([
				http('Simulated'),
				http('Saved Pin'),
				http('Workflow Pin'),
				http('Disabled', { disabled: true }),
				http('Other Branch'),
				http('Runs'),
			]),
			pinData: { 'Workflow Pin': [{ json: {} }] },
		} as WorkflowJSON;

		const nodes = collectRequestNodes({
			workflow,
			plan: [verdict('Simulated', 'simulate')],
			pinnedNodeNames: new Set(['Saved Pin']),
			scope: new Set(['Simulated', 'Saved Pin', 'Workflow Pin', 'Disabled', 'Runs']),
		});

		expect(nodes.map((node) => node.nodeName)).toEqual(['Runs']);
	});

	it('lists the proxy of an HTTP Request as a second destination', () => {
		const workflow = workflowWith([
			{
				name: 'Fetch',
				type: 'n8n-nodes-base.httpRequest',
				parameters: {
					url: 'https://api.example.com/a',
					options: { proxy: 'http://proxy.example.net:3128' },
				},
			},
			{
				name: 'Dynamic Proxy',
				type: 'n8n-nodes-base.httpRequest',
				parameters: { url: 'https://api.example.com/b', options: { proxy: '={{ $json.proxy }}' } },
			},
		]);

		const nodes = collectRequestNodes({
			workflow,
			plan: [verdict('Fetch'), verdict('Dynamic Proxy')],
			pinnedNodeNames: new Set(),
		});

		expect(nodes).toEqual([
			{ nodeName: 'Fetch', url: 'https://api.example.com/a', host: 'api.example.com' },
			{ nodeName: 'Fetch', url: 'http://proxy.example.net:3128', host: 'proxy.example.net' },
			{ nodeName: 'Dynamic Proxy', url: 'https://api.example.com/b', host: 'api.example.com' },
			{ nodeName: 'Dynamic Proxy', url: '={{ $json.proxy }}', host: undefined },
		]);
	});

	it('lists the server of an MCP Client node', () => {
		const workflow = workflowWith([
			{
				name: 'Call MCP',
				type: '@n8n/n8n-nodes-langchain.mcpClient',
				parameters: { endpointUrl: 'https://mcp.example.com/mcp' },
			},
		]);

		const nodes = collectRequestNodes({
			workflow,
			plan: [verdict('Call MCP')],
			pinnedNodeNames: new Set(),
		});

		expect(nodes).toEqual([
			{ nodeName: 'Call MCP', url: 'https://mcp.example.com/mcp', host: 'mcp.example.com' },
		]);
	});

	it('lists a polling URL trigger only when the run polls it', () => {
		const workflow = workflowWith([
			{
				name: 'Feed',
				type: 'n8n-nodes-base.rssFeedReadTrigger',
				parameters: { feedUrl: 'https://feeds.example.com/rss' },
			},
			{
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				parameters: { path: 'hook' },
			},
		]);
		const args = { workflow, plan: [], pinnedNodeNames: new Set<string>() };

		expect(collectRequestNodes(args)).toEqual([
			{ nodeName: 'Feed', url: 'https://feeds.example.com/rss', host: 'feeds.example.com' },
		]);
		expect(collectRequestNodes({ ...args, hasTriggerInput: true })).toEqual([]);
		expect(collectRequestNodes({ ...args, pinnedNodeNames: new Set(['Feed']) })).toEqual([]);
	});
});

describe('gateRequestHosts', () => {
	const fetchNode: RequestNode = {
		nodeName: 'Fetch',
		url: 'https://api.example.com/a',
		host: 'api.example.com',
	};
	const otherNode: RequestNode = {
		nodeName: 'Other',
		url: 'https://other.example.org/b',
		host: 'other.example.org',
	};

	it('asks about one host on a card of its own', async () => {
		const result = await gateRequestHosts({
			requestNodes: [fetchNode],
			tracker: createDomainAccessTracker(),
			runId: 'run-1',
			canAsk: true,
		});

		expect(result).toMatchObject({
			kind: 'suspend',
			payload: {
				severity: 'info',
				domainAccess: { url: 'https://api.example.com/a', host: 'api.example.com' },
				verificationHosts: { approved: [], approvedRuntime: [], pendingRuntime: [] },
			},
		});
		if (result.kind !== 'suspend') throw new Error('expected a card');
		expect(result.payload.domainAccess?.requests).toBeUndefined();
	});

	it('asks about every host the user has not allowed on one card', async () => {
		const sameHostNode: RequestNode = {
			nodeName: 'Fetch again',
			url: 'https://api.example.com/c',
			host: 'api.example.com',
		};
		const result = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode, sameHostNode],
			tracker: createDomainAccessTracker(),
			runId: 'run-1',
			canAsk: true,
		});

		if (result.kind !== 'suspend') throw new Error('expected a card');
		expect(result.payload.domainAccess).toEqual({
			url: 'https://api.example.com/a',
			host: 'api.example.com',
			requests: [
				{ url: 'https://api.example.com/a', host: 'api.example.com' },
				{ url: 'https://other.example.org/b', host: 'other.example.org' },
				{ url: 'https://api.example.com/c', host: 'api.example.com' },
			],
		});
		// The approval review reads the message, so it names every node and URL.
		expect(result.payload.message).toBe(
			[
				'Workflow verification wants to call api.example.com, other.example.org:',
				'- "Fetch" node: https://api.example.com/a',
				'- "Other" node: https://other.example.org/b',
				'- "Fetch again" node: https://api.example.com/c',
			].join('\n'),
		);
	});

	it('shortens long URLs on the card', async () => {
		const url = `https://api.example.com/${'a'.repeat(1000)}`;
		const result = await gateRequestHosts({
			requestNodes: [{ nodeName: 'Long', url, host: 'api.example.com' }],
			tracker: createDomainAccessTracker(),
			canAsk: true,
		});

		if (result.kind !== 'suspend') throw new Error('expected a card');
		expect(result.payload.domainAccess?.url).toHaveLength(501);
		expect(result.payload.message.length).toBeLessThan(600);
	});

	it('applies one approval to every host on the card and runs all nodes', async () => {
		const tracker = createDomainAccessTracker();
		const first = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			tracker,
			runId: 'run-1',
			canAsk: true,
		});
		if (first.kind !== 'suspend') throw new Error('expected a card');

		const second = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			tracker,
			runId: 'run-2',
			resumeData: { approved: true, domainAccessAction: 'allow_once' },
			suspendPayload: first.payload,
			canAsk: true,
		});

		expect(second).toEqual({ kind: 'ready' });
		// "Allow once" applies to this verification only.
		expect(tracker.isHostAllowed('api.example.com')).toBe(false);
		expect(tracker.isHostAllowed('other.example.org')).toBe(false);
	});

	it('stops verification when the user denies the card', async () => {
		const tracker = createDomainAccessTracker();
		const first = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			tracker,
			canAsk: true,
		});
		if (first.kind !== 'suspend') throw new Error('expected a card');

		const second = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			tracker,
			resumeData: { approved: false },
			suspendPayload: first.payload,
			canAsk: true,
		});

		expect(second).toEqual({
			kind: 'blocked',
			reason: 'request_host_denied',
			guidance: expect.stringContaining('did not allow'),
		});
	});

	it('keeps "Always allow" for every host on the card', async () => {
		const persistGrant = vi.fn(async () => await Promise.resolve());
		const tracker = createDomainAccessTracker({ persistGrant });
		const first = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			tracker,
			canAsk: true,
		});
		if (first.kind !== 'suspend') throw new Error('expected a card');

		await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			tracker,
			resumeData: { approved: true, domainAccessAction: 'allow_domain' },
			suspendPayload: first.payload,
			canAsk: true,
		});

		expect(persistGrant).toHaveBeenCalledWith('fetch-url:api.example.com');
		expect(persistGrant).toHaveBeenCalledWith('fetch-url:other.example.org');
	});

	it('runs nodes whose host the thread already allowed', async () => {
		const tracker = createDomainAccessTracker({
			grantedKeys: new Set(['fetch-url:api.example.com']),
		});

		const result = await gateRequestHosts({
			requestNodes: [fetchNode],
			tracker,
			canAsk: true,
		});

		expect(result).toEqual({ kind: 'ready' });
	});

	it('runs every node when web access is always allowed', async () => {
		const result = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			permissionMode: 'always_allow',
			canAsk: true,
		});

		expect(result).toEqual({ kind: 'ready' });
	});

	it('stops verification when web access is blocked, without asking', async () => {
		const result = await gateRequestHosts({
			requestNodes: [fetchNode],
			permissionMode: 'blocked',
			canAsk: true,
		});

		expect(result).toEqual({
			kind: 'blocked',
			reason: 'request_host_blocked',
			guidance: expect.stringContaining('admin blocked'),
		});
	});

	it('runs nodes whose destination is known only at runtime when web access is always allowed', async () => {
		const result = await gateRequestHosts({
			requestNodes: [{ nodeName: 'Dynamic', url: '={{ $json.url }}' }],
			permissionMode: 'always_allow',
			canAsk: true,
		});

		expect(result).toEqual({ kind: 'ready' });
	});

	it('stops verification when a host needs approval and the call cannot ask', async () => {
		const result = await gateRequestHosts({
			requestNodes: [fetchNode],
			tracker: createDomainAccessTracker(),
			canAsk: false,
		});

		expect(result).toEqual({
			kind: 'blocked',
			reason: 'request_host_needs_approval',
			guidance: expect.stringContaining('cannot ask'),
		});
	});

	it('carries earlier decisions forward and asks only about hosts that are new', async () => {
		const thirdNode: RequestNode = {
			nodeName: 'Third',
			url: 'https://third.example.net/c',
			host: 'third.example.net',
		};
		const tracker = createDomainAccessTracker();
		const first = await gateRequestHosts({
			requestNodes: [fetchNode],
			tracker,
			runId: 'run-1',
			canAsk: true,
		});
		if (first.kind !== 'suspend') throw new Error('expected a card');

		// The workflow gained nodes between the card and the answer.
		const second = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode, thirdNode],
			tracker,
			runId: 'run-2',
			resumeData: { approved: true, domainAccessAction: 'allow_once' },
			suspendPayload: first.payload,
			canAsk: true,
		});

		expect(second).toMatchObject({
			kind: 'suspend',
			payload: {
				domainAccess: {
					host: 'other.example.org',
					requests: [
						{ host: 'other.example.org', url: 'https://other.example.org/b' },
						{ host: 'third.example.net', url: 'https://third.example.net/c' },
					],
				},
				verificationHosts: { approved: ['api.example.com'], approvedRuntime: [] },
			},
		});
	});

	it('asks about a runtime destination on the same card', async () => {
		const dynamicNode: RequestNode = { nodeName: 'Dynamic', url: '={{ $json.url }}' };
		const result = await gateRequestHosts({
			requestNodes: [fetchNode, dynamicNode],
			tracker: createDomainAccessTracker(),
			canAsk: true,
		});

		if (result.kind !== 'suspend') throw new Error('expected a card');
		expect(result.payload.domainAccess).toEqual({
			url: 'https://api.example.com/a',
			host: 'api.example.com',
			requests: [
				{ url: 'https://api.example.com/a', host: 'api.example.com' },
				{ url: '={{ $json.url }}' },
			],
		});
		expect(result.payload.verificationHosts?.pendingRuntime).toEqual(['Dynamic\n={{ $json.url }}']);
		expect(result.payload.message).toContain('known only at runtime');
		expect(result.payload.message).toContain('- "Dynamic" node: ={{ $json.url }}');
	});

	it('describes a Code node that can reach the network on the card', async () => {
		const result = await gateRequestHosts({
			requestNodes: [{ nodeName: 'Run' }],
			tracker: createDomainAccessTracker(),
			canAsk: true,
		});

		if (result.kind !== 'suspend') throw new Error('expected a card');
		expect(result.payload.domainAccess).toEqual({
			url: 'Code node "Run" (any destination)',
			host: '',
			requests: [{ url: 'Code node "Run" (any destination)' }],
		});
	});

	it('approves a runtime destination for this call only', async () => {
		const dynamicNode: RequestNode = { nodeName: 'Dynamic', url: '={{ $json.url }}' };
		const tracker = createDomainAccessTracker();
		const first = await gateRequestHosts({
			requestNodes: [dynamicNode],
			tracker,
			runId: 'run-1',
			canAsk: true,
		});
		if (first.kind !== 'suspend') throw new Error('expected a card');

		const resumed = await gateRequestHosts({
			requestNodes: [dynamicNode],
			tracker,
			runId: 'run-1',
			resumeData: { approved: true, domainAccessAction: 'allow_domain' },
			suspendPayload: first.payload,
			canAsk: true,
		});
		expect(resumed).toEqual({ kind: 'ready' });

		const nextCall = await gateRequestHosts({
			requestNodes: [dynamicNode],
			tracker,
			runId: 'run-1',
			canAsk: true,
		});
		expect(nextCall.kind).toBe('suspend');
	});

	it('asks again when a runtime destination changed after the approval', async () => {
		const first = await gateRequestHosts({
			requestNodes: [{ nodeName: 'Dynamic', url: '={{ $json.url }}' }],
			tracker: createDomainAccessTracker(),
			canAsk: true,
		});
		if (first.kind !== 'suspend') throw new Error('expected a card');

		const resumed = await gateRequestHosts({
			requestNodes: [{ nodeName: 'Dynamic', url: '={{ $json.other }}' }],
			tracker: createDomainAccessTracker(),
			resumeData: { approved: true, domainAccessAction: 'allow_once' },
			suspendPayload: first.payload,
			canAsk: true,
		});

		expect(resumed).toMatchObject({
			kind: 'suspend',
			payload: { domainAccess: { requests: [{ url: '={{ $json.other }}' }] } },
		});
	});

	it('stops verification on a denial, even when earlier hosts were approved', async () => {
		const result = await gateRequestHosts({
			requestNodes: [fetchNode, otherNode],
			tracker: createDomainAccessTracker(),
			resumeData: { approved: false },
			suspendPayload: {
				requestId: 'r-2',
				message: 'card',
				severity: 'info',
				domainAccess: { url: otherNode.url!, host: 'other.example.org' },
				verificationHosts: { approved: ['api.example.com'] },
			},
			canAsk: true,
		});

		expect(result).toMatchObject({ kind: 'blocked', reason: 'request_host_denied' });
	});

	it('keeps an "Always allow" decision for the rest of the thread', async () => {
		const persistGrant = vi.fn(async () => await Promise.resolve());
		const tracker = createDomainAccessTracker({ persistGrant });

		const result = await gateRequestHosts({
			requestNodes: [fetchNode],
			tracker,
			resumeData: { approved: true, domainAccessAction: 'allow_domain' },
			suspendPayload: {
				requestId: 'r-1',
				message: 'card',
				severity: 'info',
				domainAccess: { url: fetchNode.url!, host: 'api.example.com' },
			},
			canAsk: true,
		});

		expect(result).toEqual({ kind: 'ready' });
		expect(persistGrant).toHaveBeenCalledWith('fetch-url:api.example.com');
		expect(tracker.isHostAllowed('api.example.com')).toBe(true);
	});
});
