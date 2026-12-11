import { NodeConnectionTypes, type INodeProperties, type INodeTypeDescription } from 'n8n-workflow';

import { createNodeType } from './helpers';
import { NodeTypeParser } from '../node-type-parser';
import { formatNodeResult, searchCodeBuilderNodes } from '../search';

const EXAMPLE_PREFIX = 'Pass the resource and operation (or mode) to get_node_types, e.g. ';
const HEADER_ONLY_NOTE = '  (search the exact node name for details)';

type Option = Extract<NonNullable<INodeProperties['options']>[number], { value: unknown }>;

const resourceProperty = (options: Option[]): INodeProperties => ({
	displayName: 'Resource',
	name: 'resource',
	type: 'options',
	noDataExpression: true,
	options,
	default: options[0].value,
});

const operationProperty = (options: Option[], resource?: string): INodeProperties => ({
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	...(resource ? { displayOptions: { show: { resource: [resource] } } } : {}),
	options,
	default: options[0].value,
});

const modeProperty = (options: Option[]): INodeProperties => ({
	displayName: 'Mode',
	name: 'mode',
	type: 'options',
	noDataExpression: true,
	options,
	default: options[0].value,
});

const gmailNode = createNodeType({
	name: 'n8n-nodes-base.gmail',
	displayName: 'Gmail',
	description: 'Consume the Gmail API',
	version: [2.1, 2.2],
	builderHint: {
		searchHint: 'To archive a message, use `removeLabels`.',
		relatedNodes: [
			{
				nodeType: 'n8n-nodes-base.gmailTrigger',
				relationHint: 'Use Gmail Trigger for scheduled email fetching',
			},
		],
	},
	properties: [
		resourceProperty([
			{ name: 'Message', value: 'message' },
			{ name: 'Label', value: 'label' },
		]),
		operationProperty(
			[
				{ name: 'Add Label', value: 'addLabels' },
				{ name: 'Send', value: 'send' },
			],
			'message',
		),
		operationProperty(
			[
				{ name: 'Create', value: 'create' },
				{ name: 'Get', value: 'get' },
			],
			'label',
		),
	],
});

const gmailTriggerNode = createNodeType({
	name: 'n8n-nodes-base.gmailTrigger',
	displayName: 'Gmail Trigger',
	description: 'Fetches emails from Gmail',
	group: ['trigger'],
	version: 1.4,
	builderHint: { searchHint: 'Make sure each email creates its record once.' },
});

const ifNode = createNodeType({
	name: 'n8n-nodes-base.if',
	displayName: 'If',
	description: 'Route items to different branches (true/false)',
	version: 2.4,
	builderHint: { searchHint: 'Wire both `.onTrue()` and `.onFalse()`.' },
});

const driftNode = createNodeType({
	name: 'n8n-nodes-base.drift',
	displayName: 'Drift',
	description: 'Consume Drift API',
	builderHint: {
		searchHint: 'Drift hint',
		relatedNodes: [{ nodeType: 'n8n-nodes-base.if', relationHint: 'Drift relation' }],
	},
	properties: [
		resourceProperty([{ name: 'Contact', value: 'contact' }]),
		operationProperty(
			[
				{ name: 'Create', value: 'create', description: 'Create a contact' },
				{ name: 'Get', value: 'get', description: 'Get a contact' },
			],
			'contact',
		),
	],
});

const httpRequestNode = createNodeType({
	name: 'n8n-nodes-base.httpRequest',
	displayName: 'HTTP Request',
	description: 'Makes an HTTP request and returns the response data',
	version: 4.5,
});

const httpRequestToolNode = createNodeType({
	name: '@n8n/n8n-nodes-langchain.toolHttpRequest',
	displayName: 'HTTP Request Tool',
	description: 'Makes an HTTP request and returns the response data',
	builderHint: { searchHint: 'Do not use this node.' },
});

const setNode = createNodeType({
	name: 'n8n-nodes-base.set',
	displayName: 'Edit Fields (Set)',
	description: 'Modify, add, or remove item fields',
	version: 3.5,
	properties: [
		modeProperty([
			{ name: 'Manual Mapping', value: 'manual', description: 'Edit item fields one by one' },
			{ name: 'JSON', value: 'raw', description: 'Customize item output with JSON' },
		]),
	],
});

const seaTableNode = createNodeType({
	name: 'n8n-nodes-base.seaTable',
	displayName: 'SeaTable',
	description: 'Consume the SeaTable API',
	properties: [
		resourceProperty([{ name: 'Row', value: 'row' }]),
		operationProperty([{ name: 'Create', value: 'create' }], 'row'),
	],
});

const removeDuplicatesNode = createNodeType({
	name: 'n8n-nodes-base.removeDuplicates',
	displayName: 'Remove Duplicates',
	description: 'Delete items with matching field values',
	version: 2,
	properties: [
		operationProperty([
			{
				name: 'Remove Items Repeated Within Current Input',
				value: 'removeDuplicateInputItems',
				description: 'Remove duplicates from incoming items',
			},
			{
				name: 'Clear Deduplication History',
				value: 'clearDeduplicationHistory',
				description: 'Wipe the store of previous items',
				builderHint: { propertyHint: 'Run this operation before a full re-import.' },
			},
			{ name: 'Custom API Call', value: '__CUSTOM_API_CALL__' },
		]),
	],
});

const mergeNode = createNodeType({
	name: 'n8n-nodes-base.merge',
	displayName: 'Merge',
	description: 'Merges data of multiple streams',
	version: 3.2,
	properties: [
		modeProperty([
			{
				name: 'Append',
				value: 'append',
				description: 'Output items of each input, one after the other',
				builderHint: { propertyHint: 'Append items from multiple branches into a single list.' },
			},
			{ name: 'Choose Branch', value: 'chooseBranch' },
		]),
	],
});

const vectorStoreNode = createNodeType({
	name: '@n8n/n8n-nodes-langchain.vectorStorePinecone',
	displayName: 'Pinecone Vector Store',
	description: 'Work with your data in Pinecone Vector Store',
	version: 1.3,
	properties: [
		modeProperty([
			{ name: 'Get Many', value: 'load', description: 'Get many ranked documents' },
			{
				name: 'Retrieve Documents (As Vector Store for Chain/Tool)',
				value: 'retrieve',
				description: 'Retrieve documents as a vector store',
				outputConnectionType: NodeConnectionTypes.AiVectorStore,
			},
			{
				name: 'Retrieve Documents (As Tool for AI Agent)',
				value: 'retrieve-as-tool',
				outputConnectionType: NodeConnectionTypes.AiTool,
			},
		]),
	],
});

const crmNode = createNodeType({
	name: 'n8n-nodes-base.crm',
	displayName: 'CRM',
	description: 'Consume the CRM API',
	properties: [
		resourceProperty([
			{ name: 'Contact', value: 'contact', description: 'A contact' },
			{
				name: 'Deal',
				value: 'deal',
				description: 'A sales opportunity that moves through a pipeline',
				builderHint: { propertyHint: 'Use the deal resource for revenue reports.' },
			},
		]),
		operationProperty(
			[
				{ name: 'Create', value: 'create', description: 'Create a contact' },
				{
					name: 'Get',
					value: 'get',
					description: 'Get data of a contact by email or ID',
				},
				{ name: 'Get Many', value: 'getAll', description: 'Get a list of many contacts' },
				{ name: 'Archive', value: 'archive', description: 'Archives the information of a contact' },
			],
			'contact',
		),
		operationProperty(
			[
				{
					name: 'Close',
					value: 'close',
					description: 'Close a deal',
					builderHint: { propertyHint: 'Set the `won` flag when you close a deal.' },
				},
				{ name: 'Custom API Call', value: '__CUSTOM_API_CALL__' },
			],
			'deal',
		),
	],
});

// A node with a newer opt-in version: the default version is not the latest one.
// A versioned node has one description for each group of versions.
const optInNode = createNodeType({
	name: 'test.optIn',
	displayName: 'Opt In',
	description: 'Ships a newer opt-in version',
	version: [3, 3.1],
	defaultVersion: 3.1,
	builderHint: { searchHint: 'Hint of the default version.' },
	properties: [modeProperty([{ name: 'Classic', value: 'classic' }])],
});

const optInNodeLatest = createNodeType({
	name: 'test.optIn',
	displayName: 'Opt In',
	description: 'Ships a newer opt-in version',
	version: 4,
	defaultVersion: 3.1,
	builderHint: { searchHint: 'Hint of the opt-in version.' },
	properties: [modeProperty([{ name: 'Review', value: 'review' }])],
});

const OPT_IN_DEFAULT_BLOCK = [
	'- test.optIn — Opt In v3.1: Ships a newer opt-in version',
	'  @builderHint Hint of the default version.',
	'  Discriminators:',
	'  mode classic: "Classic"',
];

function search(nodes: INodeTypeDescription[], queries: string[]): string {
	return searchCodeBuilderNodes(new NodeTypeParser(nodes), queries).results;
}

describe('searchCodeBuilderNodes', () => {
	describe('header line', () => {
		it('prints the node ID, display name, version and description on one line', () => {
			const result = search([httpRequestNode], ['http request']);

			expect(result).toBe(
				[
					'## "http request"',
					'Found 1 nodes:',
					'- n8n-nodes-base.httpRequest — HTTP Request v4.5: Makes an HTTP request and returns the response data',
					'  Discriminators: none',
				].join('\n'),
			);
		});

		it('marks trigger nodes', () => {
			const result = search([gmailTriggerNode], ['gmail trigger']);

			expect(result).toContain(
				'- n8n-nodes-base.gmailTrigger [TRIGGER] — Gmail Trigger v1.4: Fetches emails from Gmail',
			);
		});

		it('prints the latest version of a node with several versions', () => {
			const result = search([gmailNode], ['gmail']);

			expect(result).toContain('- n8n-nodes-base.gmail — Gmail v2.2: Consume the Gmail API');
		});

		it('prints the default version and its details when a newer version is opt-in', () => {
			const result = search([optInNode, optInNodeLatest], ['opt in']);

			expect(result).toBe(
				[
					'## "opt in"',
					'Found 1 nodes:',
					...OPT_IN_DEFAULT_BLOCK,
					'',
					`${EXAMPLE_PREFIX}{ nodeId: "test.optIn", mode: "classic" }`,
				].join('\n'),
			);
		});

		it('does not print the old multi-line fields', () => {
			const result = search([gmailNode, gmailTriggerNode], ['gmail']);

			expect(result).not.toContain('Display Name:');
			expect(result).not.toContain('Version:');
			expect(result).not.toContain('Description:');
			expect(result).not.toContain('use node directly');
			expect(result).not.toContain('Use get_node_types with discriminators');
		});
	});

	describe('discriminators', () => {
		it('prints one line for each resource with its operations', () => {
			const result = search([gmailNode], ['gmail']);

			expect(result).toBe(
				[
					'## "gmail"',
					'Found 1 nodes:',
					'- n8n-nodes-base.gmail — Gmail v2.2: Consume the Gmail API',
					'  @builderHint To archive a message, use `removeLabels`.',
					'  @relatedNodes',
					'    - n8n-nodes-base.gmailTrigger: "Use Gmail Trigger for scheduled email fetching"',
					'  Discriminators:',
					'  resource → operations:',
					'    message: addLabels, send',
					'    label: create, get',
					'',
					`${EXAMPLE_PREFIX}{ nodeId: "n8n-nodes-base.gmail", resource: "message", operation: "addLabels" }`,
				].join('\n'),
			);
		});

		it('prints the operations of an operation-only node on one line', () => {
			const result = search([removeDuplicatesNode], ['remove duplicates']);

			expect(result).toContain(
				[
					'  Discriminators:',
					'  operations: removeDuplicateInputItems (Remove duplicates from incoming items), clearDeduplicationHistory (Wipe the store of previous items)',
					'    @builderHint clearDeduplicationHistory: Run this operation before a full re-import.',
				].join('\n'),
			);
			expect(result).not.toContain('__CUSTOM_API_CALL__');
		});

		it('prints one line for each mode, without SDK mapping for plain modes', () => {
			const result = search([setNode], ['set']);

			expect(result).toContain(
				[
					'  Discriminators:',
					'  mode manual: "Manual Mapping" — Edit item fields one by one',
					'  mode raw: "JSON" — Customize item output with JSON',
				].join('\n'),
			);
			expect(result).not.toContain('→ use');
		});

		it('prints the SDK mapping and the display name override for sub-node modes', () => {
			const result = search([vectorStoreNode], ['pinecone']);

			expect(result).toContain(
				[
					'  mode load: "Get Many" → use node() — Get many ranked documents',
					'  mode retrieve: "Retrieve Documents (As Vector Store for Chain)" → use vectorStore({ mode: \'retrieve\' }) for subnodes.vectorStore — Retrieve documents as a vector store',
					'  mode retrieve-as-tool: "Retrieve Documents (As Tool for AI Agent)" → use tool({ mode: \'retrieve-as-tool\' }) for subnodes.tools',
				].join('\n'),
			);
			expect(result).not.toContain('Chain/Tool');
		});

		it('prints "none" for a node without discriminators', () => {
			const result = search([httpRequestNode], ['http request']);

			expect(result).toContain('  Discriminators: none');
			expect(result).not.toContain(EXAMPLE_PREFIX);
		});
	});

	describe('operation and resource descriptions', () => {
		const result = search([crmNode], ['crm']);

		it('keeps a description that adds information', () => {
			expect(result).toContain('get (Get data of a contact by email or ID)');
			expect(result).toContain(
				'    deal (A sales opportunity that moves through a pipeline): close',
			);
		});

		it('drops a description with four words or fewer', () => {
			expect(result).not.toContain('Create a contact');
			expect(result).not.toContain('Close a deal');
			expect(result).not.toContain('A contact');
		});

		it('drops a longer description that only restates the operation and resource names', () => {
			expect(result).not.toContain('Get a list of many contacts');
			expect(result).not.toContain('Archives the information of a contact');
			expect(result).toContain(
				'    contact: create, get (Get data of a contact by email or ID), getAll, archive',
			);
		});
	});

	describe('builder hints', () => {
		it('keeps the node hint and the related nodes', () => {
			const result = search([gmailNode], ['gmail']);

			expect(result).toContain('  @builderHint To archive a message, use `removeLabels`.');
			expect(result).toContain(
				'  @relatedNodes\n    - n8n-nodes-base.gmailTrigger: "Use Gmail Trigger for scheduled email fetching"',
			);
		});

		it('keeps resource and operation hints under the resource line', () => {
			const result = search([crmNode], ['crm']);

			expect(result).toContain(
				[
					'    deal (A sales opportunity that moves through a pipeline): close',
					'      @builderHint Use the deal resource for revenue reports.',
					'      @builderHint close: Set the `won` flag when you close a deal.',
				].join('\n'),
			);
		});

		it('keeps a mode hint under the mode line', () => {
			const result = search([mergeNode], ['merge']);

			expect(result).toContain(
				[
					'  mode append: "Append" — Output items of each input, one after the other',
					'    @builderHint Append items from multiple branches into a single list.',
					'  mode chooseBranch: "Choose Branch"',
				].join('\n'),
			);
		});

		it('applies the node filter to related nodes', () => {
			const parser = new NodeTypeParser([gmailNode, gmailTriggerNode]);

			const { results } = searchCodeBuilderNodes(parser, ['gmail'], {
				nodeFilter: (nodeId) => nodeId !== 'n8n-nodes-base.gmailTrigger',
			});

			expect(results).not.toContain('@relatedNodes');
			expect(results).not.toContain('gmailTrigger');
		});
	});

	describe('get_node_types example', () => {
		it('appends one example for the whole response, from the first node with discriminators', () => {
			const result = search(
				[httpRequestNode, setNode, gmailNode],
				['http request', 'set', 'gmail'],
			);

			expect(
				result.endsWith(`\n\n${EXAMPLE_PREFIX}{ nodeId: "n8n-nodes-base.set", mode: "manual" }`),
			).toBe(true);
			expect(result.split(EXAMPLE_PREFIX)).toHaveLength(2);
		});

		it('uses the operation form for an operation-only node', () => {
			const result = search([removeDuplicatesNode], ['remove duplicates']);

			expect(result).toContain(
				`${EXAMPLE_PREFIX}{ nodeId: "n8n-nodes-base.removeDuplicates", operation: "removeDuplicateInputItems" }`,
			);
		});

		it('does not build the example from a node that is printed as a header line only', () => {
			const result = search([ifNode, driftNode], ['if']);

			expect(result).not.toContain(EXAMPLE_PREFIX);
		});
	});

	describe('detail tiers', () => {
		it('prints a fuzzy match that the query does not name as a header line only', () => {
			const result = search([ifNode, driftNode], ['if']);

			expect(result).toBe(
				[
					'## "if"',
					'Found 2 nodes:',
					'- n8n-nodes-base.if — If v2.4: Route items to different branches (true/false)',
					'  @builderHint Wire both `.onTrue()` and `.onFalse()`.',
					'  Discriminators: none',
					'- n8n-nodes-base.drift — Drift v1: Consume Drift API',
					HEADER_ONLY_NOTE,
				].join('\n'),
			);
		});

		it('always prints the first result in full', () => {
			const result = search([driftNode], ['drft']);

			expect(result).toContain('- n8n-nodes-base.drift — Drift v1: Consume Drift API');
			expect(result).toContain('  @builderHint Drift hint');
			expect(result).toContain('  resource → operations:\n    contact: create, get');
			expect(result).not.toContain(HEADER_ONLY_NOTE);
		});

		it('prints a later result in full when its display name contains the query word', () => {
			const result = search([gmailNode, gmailTriggerNode], ['gmail']);

			expect(result).toContain('  @builderHint Make sure each email creates its record once.');
			expect(result).not.toContain(HEADER_ONLY_NOTE);
		});

		it('matches all the words of a query, in any letter case', () => {
			const result = search([httpRequestNode, httpRequestToolNode], ['http request']);

			expect(result).toContain('  @builderHint Do not use this node.');
			expect(result).not.toContain(HEADER_ONLY_NOTE);
		});

		it('matches a word in parentheses in the display name', () => {
			// The exact match takes the first place. The ID of the second node does not contain "set".
			const exactMatch = createNodeType({ name: 'test.assign', displayName: 'Set' });
			const editFields = createNodeType({ ...setNode, name: 'test.editFields' });

			const result = search([seaTableNode, editFields, exactMatch], ['set']);

			expect(result).toBe(
				[
					'## "set"',
					'Found 3 nodes:',
					'- test.assign — Set v1: Test node description',
					'  Discriminators: none',
					'- n8n-nodes-base.seaTable — SeaTable v1: Consume the SeaTable API',
					'- test.editFields — Edit Fields (Set) v3.5: Modify, add, or remove item fields',
					'  Discriminators:',
					'  mode manual: "Manual Mapping" — Edit item fields one by one',
					'  mode raw: "JSON" — Customize item output with JSON',
					HEADER_ONLY_NOTE,
					'',
					`${EXAMPLE_PREFIX}{ nodeId: "test.editFields", mode: "manual" }`,
				].join('\n'),
			);
		});

		it('matches the words of the node ID split on camelCase', () => {
			const renamedTrigger = createNodeType({
				...gmailTriggerNode,
				displayName: 'Mail Watcher (Gmail)',
			});

			const result = search([gmailNode, renamedTrigger], ['gmail trigger']);

			expect(result).toContain('  @builderHint Make sure each email creates its record once.');
		});

		it('adds the note after the last result of each query with header-only results', () => {
			const result = search([ifNode, driftNode, httpRequestNode], ['if', 'http request']);
			const [ifBlock, httpBlock] = result.split('\n\n---\n\n');

			expect(ifBlock.endsWith(`\n${HEADER_ONLY_NOTE}`)).toBe(true);
			expect(httpBlock).not.toContain(HEADER_ONLY_NOTE);
		});
	});

	describe('legacy related node expansion', () => {
		// The filter removes Beta, so Alpha has no related node to list. The search
		// then expands Gamma, which is reachable through Beta.
		const alpha = createNodeType({
			name: 'test.alpha',
			displayName: 'Alpha',
			description: 'First node',
			builderHint: { relatedNodes: [{ nodeType: 'test.beta', relationHint: 'Next step' }] },
		});
		const beta = createNodeType({
			name: 'test.beta',
			displayName: 'Beta',
			description: 'Second node',
			builderHint: { relatedNodes: [{ nodeType: 'test.gamma', relationHint: 'Last step' }] },
		});
		const gamma = createNodeType({
			name: 'test.gamma',
			displayName: 'Gamma',
			description: 'Third node',
			builderHint: { searchHint: 'Gamma hint' },
			properties: [modeProperty([{ name: 'Fast', value: 'fast' }])],
		});
		const nodeFilter = (nodeId: string) => nodeId !== 'test.beta';

		it('expands a related node in full when all direct related nodes are filtered out', () => {
			const parser = new NodeTypeParser([alpha, beta, gamma]);

			const { results } = searchCodeBuilderNodes(parser, ['alpha'], { nodeFilter });

			expect(results).toBe(
				[
					'## "alpha"',
					'Found 1 nodes (+ 1 related):',
					'- test.alpha — Alpha v1: First node',
					'  Discriminators: none',
					'- test.gamma [RELATED] — Gamma v1: Third node',
					'  @builderHint Gamma hint',
					'  Discriminators:',
					'  mode fast: "Fast"',
					'',
					`${EXAMPLE_PREFIX}{ nodeId: "test.gamma", mode: "fast" }`,
				].join('\n'),
			);
		});

		it('expands a related node with its default version when a newer version is opt-in', () => {
			const source = createNodeType({
				name: 'test.source',
				displayName: 'Source',
				description: 'First node',
				builderHint: { relatedNodes: [{ nodeType: 'test.beta', relationHint: 'Next step' }] },
			});
			const hidden = createNodeType({
				...beta,
				builderHint: { relatedNodes: [{ nodeType: 'test.optIn', relationHint: 'Last step' }] },
			});
			const parser = new NodeTypeParser([source, hidden, optInNodeLatest, optInNode]);

			const { results } = searchCodeBuilderNodes(parser, ['source'], { nodeFilter });

			expect(results).toContain(
				[
					'- test.optIn [RELATED] — Opt In v3.1: Ships a newer opt-in version',
					'  @builderHint Hint of the default version.',
					'  Discriminators:',
					'  mode classic: "Classic"',
				].join('\n'),
			);
			expect(results).not.toContain('v4');
		});

		it('does not expand the related nodes of a header-only result', () => {
			const bestMatch = createNodeType({
				name: 'test.alp',
				displayName: 'Alp',
				description: 'Best match',
			});
			const parser = new NodeTypeParser([bestMatch, alpha, beta, gamma]);

			const { results } = searchCodeBuilderNodes(parser, ['alp'], { nodeFilter });

			expect(results).toBe(
				[
					'## "alp"',
					'Found 2 nodes:',
					'- test.alp — Alp v1: Best match',
					'  Discriminators: none',
					'- test.alpha — Alpha v1: First node',
					HEADER_ONLY_NOTE,
				].join('\n'),
			);
		});
	});

	describe('queries', () => {
		it('separates queries and reports the queries with no results', () => {
			const parser = new NodeTypeParser([httpRequestNode]);

			const result = searchCodeBuilderNodes(parser, ['http request', 'zzzzqqq']);

			expect(result.results).toBe(
				[
					'## "http request"',
					'Found 1 nodes:',
					'- n8n-nodes-base.httpRequest — HTTP Request v4.5: Makes an HTTP request and returns the response data',
					'  Discriminators: none',
					'',
					'---',
					'',
					'## "zzzzqqq"',
					'No nodes found. Try a different search term.',
				].join('\n'),
			);
			expect(result.queriesWithNoResults).toEqual(['zzzzqqq']);
		});
	});
});

describe('formatNodeResult', () => {
	it('returns the full form of a node', () => {
		const parser = new NodeTypeParser([gmailNode, gmailTriggerNode]);

		expect(formatNodeResult(parser, 'n8n-nodes-base.gmail')).toBe(
			[
				'- n8n-nodes-base.gmail — Gmail v2.2: Consume the Gmail API',
				'  @builderHint To archive a message, use `removeLabels`.',
				'  @relatedNodes',
				'    - n8n-nodes-base.gmailTrigger: "Use Gmail Trigger for scheduled email fetching"',
				'  Discriminators:',
				'  resource → operations:',
				'    message: addLabels, send',
				'    label: create, get',
			].join('\n'),
		);
	});

	it('uses the requested version and marks trigger nodes', () => {
		const parser = new NodeTypeParser([gmailNode, gmailTriggerNode]);

		expect(formatNodeResult(parser, 'n8n-nodes-base.gmail', 2.1)).toContain('Gmail v2.1:');
		expect(formatNodeResult(parser, 'n8n-nodes-base.gmailTrigger')).toBe(
			[
				'- n8n-nodes-base.gmailTrigger [TRIGGER] — Gmail Trigger v1.4: Fetches emails from Gmail',
				'  @builderHint Make sure each email creates its record once.',
				'  Discriminators: none',
			].join('\n'),
		);
	});

	it('uses the default version, not the latest, when no version is requested', () => {
		const parser = new NodeTypeParser([optInNodeLatest, optInNode]);

		expect(formatNodeResult(parser, 'test.optIn')).toBe(OPT_IN_DEFAULT_BLOCK.join('\n'));
	});

	it('uses a requested version that is newer than the default version', () => {
		const parser = new NodeTypeParser([optInNode, optInNodeLatest]);

		expect(formatNodeResult(parser, 'test.optIn', 4)).toBe(
			[
				'- test.optIn — Opt In v4: Ships a newer opt-in version',
				'  @builderHint Hint of the opt-in version.',
				'  Discriminators:',
				'  mode review: "Review"',
			].join('\n'),
		);
	});

	it('uses the default version of a single description with several versions', () => {
		const parser = new NodeTypeParser([
			createNodeType({
				name: 'test.single',
				displayName: 'Single',
				description: 'One description',
				version: [2, 3, 3.1, 4],
				defaultVersion: 3.1,
			}),
		]);

		expect(formatNodeResult(parser, 'test.single')).toContain('Single v3.1:');
	});

	it('uses the latest version when no description serves the default version', () => {
		const parser = new NodeTypeParser([
			createNodeType({
				name: 'test.stale',
				displayName: 'Stale',
				description: 'One description',
				version: [1, 2],
				defaultVersion: 5,
			}),
		]);

		expect(formatNodeResult(parser, 'test.stale')).toContain('Stale v2:');
	});

	it('returns undefined for an unknown node', () => {
		const parser = new NodeTypeParser([gmailNode]);

		expect(formatNodeResult(parser, 'n8n-nodes-base.unknown')).toBeUndefined();
	});
});
