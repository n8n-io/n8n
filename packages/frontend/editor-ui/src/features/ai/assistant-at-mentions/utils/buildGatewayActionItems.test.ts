import type { INodeTypeDescription } from 'n8n-workflow';

import { buildGatewayActionItems, buildGatewayActionMentionKey } from './buildGatewayActionItems';

function nodeType(overrides: Partial<INodeTypeDescription>): INodeTypeDescription {
	return {
		displayName: 'Node',
		name: 'node',
		group: [],
		version: 1,
		description: '',
		defaults: {},
		inputs: ['main'],
		outputs: ['main'],
		properties: [],
		...overrides,
	} as INodeTypeDescription;
}

const firecrawl = nodeType({
	displayName: 'Firecrawl',
	name: 'firecrawl.firecrawl',
	version: [1, 2],
	properties: [
		{
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			default: 'default',
			options: [{ name: 'Default', value: 'default' }],
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			default: 'scrape',
			displayOptions: { show: { resource: ['default'] } },
			options: [
				{ name: 'Scrape', value: 'scrape', action: 'Scrape a URL' },
				{ name: 'Crawl', value: 'crawl', action: 'Crawl a website' },
				{ name: 'Extract', value: 'extract', action: 'Extract data' },
			],
		},
	],
});

const pdfco = nodeType({
	displayName: 'PDF.co',
	name: 'pdfco.pdfco',
	properties: [
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			default: 'ocr',
			options: [
				{ name: 'OCR', value: 'ocr', action: 'Read text from a scan' },
				{ name: 'Merge', value: 'merge' },
			],
		},
	],
});

const chatModel = nodeType({
	displayName: 'OpenAI Chat Model',
	name: 'lmChatOpenAi',
	outputs: ['ai_languageModel'],
});

const nodeTypes: Record<string, INodeTypeDescription> = {
	[firecrawl.name]: firecrawl,
	[pdfco.name]: pdfco,
	[chatModel.name]: chatModel,
};
const getNodeType = (name: string) => nodeTypes[name] ?? null;

describe('buildGatewayActionItems', () => {
	it('lists only the actions that the gateway allows, with their action labels', () => {
		const items = buildGatewayActionItems(
			{
				nodes: [firecrawl.name],
				supportedActions: { [firecrawl.name]: { default: ['scrape', 'crawl'] } },
			},
			getNodeType,
		);

		expect(items.map(({ label }) => label)).toEqual(['Scrape a URL', 'Crawl a website']);
		expect(items[0]).toMatchObject({
			key: buildGatewayActionMentionKey(firecrawl.name, 'default', 'scrape'),
			kind: 'gatewayAction',
			source: 'gatewayActions',
			breadcrumbs: ['Firecrawl', 'Scrape a URL'],
			description: 'Firecrawl',
			nodeType: firecrawl.name,
			nodeTypeVersion: 2,
			resource: 'default',
			operation: 'scrape',
			serviceName: 'Firecrawl',
		});
	});

	it('reads the operations of a node without resources from the operation-only key', () => {
		const items = buildGatewayActionItems(
			{ nodes: [pdfco.name], supportedActions: { [pdfco.name]: { __operation_only__: ['ocr'] } } },
			getNodeType,
		);

		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ label: 'Read text from a scan', operation: 'ocr' });
		expect(items[0]).not.toHaveProperty('resource');
	});

	it('lists every operation of a node that has no action allowlist', () => {
		const items = buildGatewayActionItems({ nodes: [pdfco.name] }, getNodeType);

		// An option without an action label falls back to its name.
		expect(items.map(({ label }) => label)).toEqual(['Read text from a scan', 'Merge']);
	});

	it('skips sub-nodes, nodes that are not installed and operations the node does not describe', () => {
		const items = buildGatewayActionItems(
			{
				nodes: [chatModel.name, 'missing.node', firecrawl.name],
				supportedActions: { [firecrawl.name]: { default: ['scrape', 'unknown'] } },
			},
			getNodeType,
		);

		expect(items.map(({ operation }) => operation)).toEqual(['scrape']);
	});

	it('skips a node whose installed version is below the gateway minimum', () => {
		const items = buildGatewayActionItems(
			{ nodes: [pdfco.name], minNodeTypeVersion: { [pdfco.name]: 2 } },
			getNodeType,
		);

		expect(items).toEqual([]);
	});

	it('returns no actions without a gateway config', () => {
		expect(buildGatewayActionItems(null, getNodeType)).toEqual([]);
	});
});
