import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { ifElse, merge, node, switchCase, trigger } from './node-builder';
import {
	isObjectForm,
	looksLikeNodeConfig,
	resolveNodeInput,
	type NodeFactoryArgs,
} from './node-input';
import {
	documentLoader,
	embedding,
	embeddings,
	languageModel,
	memory,
	outputParser,
	reranker,
	retriever,
	textSplitter,
	tool,
	vectorStore,
} from './subnode-builders';
import {
	registerNodeVersions,
	resetNodeVersions,
	setNodeVersionResolver,
} from '../../node-versions';
import {
	getSchemaBaseDirs,
	setSchemaBaseDirs,
} from '../../validation/node-parameter-schema/schema-validator';
import type { NodeInput, NodeInstance } from '../../types/base';
import { splitInBatches } from '../control-flow-builders/split-in-batches';

describe('node factory input', () => {
	let originalSchemaDirs: string[];

	beforeEach(() => {
		// No definition dirs: a version default can come from this test only.
		originalSchemaDirs = getSchemaBaseDirs();
		setSchemaBaseDirs([]);
		resetNodeVersions();
	});

	afterEach(() => {
		setSchemaBaseDirs(originalSchemaDirs);
		resetNodeVersions();
	});

	describe('resolveNodeInput: compact form', () => {
		it('reads type, name, parameters and options', () => {
			const credentials = { httpHeaderAuth: { id: 'cred-1', name: 'API' } };

			const input = resolveNodeInput('node', [
				'httpRequest',
				'Fetch Data',
				{ method: 'GET', url: 'https://example.com' },
				{ version: 4.3, credentials, executeOnce: true, position: [10, 20] },
			]);

			expect(input).toEqual({
				type: 'n8n-nodes-base.httpRequest',
				version: 4.3,
				config: {
					name: 'Fetch Data',
					parameters: { method: 'GET', url: 'https://example.com' },
					credentials,
					executeOnce: true,
					position: [10, 20],
				},
			});
		});

		it('expands type shorthands and keeps a full type', () => {
			const version = { version: 1 };

			expect(resolveNodeInput('node', ['set', 'A', {}, version]).type).toBe('n8n-nodes-base.set');
			expect(resolveNodeInput('node', ['langchain.agent', 'A', {}, version]).type).toBe(
				'@n8n/n8n-nodes-langchain.agent',
			);
			expect(resolveNodeInput('node', ['n8n-nodes-base.set', 'A', {}, version]).type).toBe(
				'n8n-nodes-base.set',
			);
			expect(resolveNodeInput('node', ['n8n-nodes-community.thing', 'A', {}, version]).type).toBe(
				'n8n-nodes-community.thing',
			);
		});

		it('accepts a call without a name', () => {
			const input = resolveNodeInput('node', [
				'httpRequest',
				{ url: 'https://x.io' },
				{ version: 4 },
			]);

			expect(input).toEqual({
				type: 'n8n-nodes-base.httpRequest',
				version: 4,
				config: { parameters: { url: 'https://x.io' } },
			});
		});

		it('accepts a call with a type only, a name only, or no parameters', () => {
			registerNodeVersions({ 'n8n-nodes-base.noOp': 1 });

			expect(resolveNodeInput('node', ['noOp'])).toEqual({
				type: 'n8n-nodes-base.noOp',
				version: 1,
				config: {},
			});
			expect(resolveNodeInput('node', ['noOp', 'Nothing']).config).toEqual({ name: 'Nothing' });
			expect(resolveNodeInput('node', ['noOp', 'Nothing', undefined, { version: 2 }])).toEqual({
				type: 'n8n-nodes-base.noOp',
				version: 2,
				config: { name: 'Nothing' },
			});
		});

		it('reads a node config in the parameters position', () => {
			const credentials = { slackApi: { id: 'c1', name: 'Slack' } };

			const input = resolveNodeInput('node', [
				'slack',
				'Notify',
				{ parameters: { text: 'hi' }, credentials, version: 2.3 },
			]);

			expect(input).toEqual({
				type: 'n8n-nodes-base.slack',
				version: 2.3,
				config: { name: 'Notify', parameters: { text: 'hi' }, credentials },
			});
		});

		it('reads `subnodes` in the parameters position as a node config', () => {
			const model = languageModel('langchain.lmChatOpenAi', 'Model', {}, { version: 1 });

			// An explicit `undefined` for the options is the same as no options.
			const input = resolveNodeInput('node', [
				'langchain.agent',
				'Agent',
				{ subnodes: { model }, version: 3 },
				undefined,
			]);

			expect(input.version).toBe(3);
			expect(input.config).toEqual({ name: 'Agent', subnodes: { model } });
		});

		it('keeps a parameter that is named `parameters` when the call has options', () => {
			const input = resolveNodeInput('node', [
				'custom',
				'Custom',
				{ parameters: { a: 1 } },
				{ version: 1 },
			]);

			expect(input.config).toEqual({ name: 'Custom', parameters: { parameters: { a: 1 } } });
		});

		it('uses the registered latest version when the version is left out', () => {
			registerNodeVersions({ 'n8n-nodes-base.httpRequest': 4.3 });

			expect(resolveNodeInput('node', ['httpRequest', 'A']).version).toBe(4.3);
			expect(
				resolveNodeInput('node', ['httpRequest', 'A', {}, { onError: 'continueRegularOutput' }])
					.version,
			).toBe(4.3);
			// An explicit version wins.
			expect(resolveNodeInput('node', ['httpRequest', 'A', {}, { version: 4.1 }]).version).toBe(
				4.1,
			);
		});

		it('uses the node definition dirs when the version is left out', () => {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-input-test-'));
			try {
				const nodeDir = path.join(dir, 'nodes', 'n8n-nodes-base', 'gmail');
				fs.mkdirSync(nodeDir, { recursive: true });
				for (const file of ['v1.ts', 'v2.ts', 'v21.ts'])
					fs.writeFileSync(path.join(nodeDir, file), '');
				setSchemaBaseDirs([dir]);

				expect(resolveNodeInput('node', ['gmail', 'Mail']).version).toBe(2.1);
				// A tool variant has no definitions of its own. It follows the base node.
				expect(resolveNodeInput('tool', ['gmailTool', 'Mail Tool']).version).toBe(2.1);
				expect(() => resolveNodeInput('node', ['slack', 'Chat'])).toThrow(
					"cannot find the default version of node type 'n8n-nodes-base.slack'",
				);
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		});

		it('uses the host resolver when the version is left out', () => {
			setNodeVersionResolver((type) =>
				type === '@n8n/n8n-nodes-langchain.agent' ? 3.1 : undefined,
			);

			expect(resolveNodeInput('node', ['langchain.agent', 'Agent']).version).toBe(3.1);
		});

		it.each([
			['4.2', 4.2],
			['v4.2', 4.2],
			[' 3 ', 3],
		])('accepts the version as the string %j', (version, expected) => {
			const input = resolveNodeInput('node', ['httpRequest', 'A', {}, { version }]);

			expect(input.version).toBe(expected);
		});

		it.each([['latest'], [''], [Number.NaN], [null]])(
			'uses the latest version when the version is %j',
			(version) => {
				registerNodeVersions({ 'n8n-nodes-base.httpRequest': 4.3 });

				const input = resolveNodeInput('node', ['httpRequest', 'A', {}, { version }]);

				expect(input.version).toBe(4.3);
			},
		);

		it('throws a clear error when the latest version is unknown', () => {
			const call = () => resolveNodeInput('node', ['notARealNode', 'A', { a: 1 }]);

			expect(call).toThrow(
				"node(): cannot find the default version of node type 'n8n-nodes-base.notARealNode'",
			);
			expect(call).toThrow('{ version: 1 }');
		});

		it('expands parameter shorthands', () => {
			const input = resolveNodeInput('node', [
				'set',
				'Fields',
				{ assignments: [{ name: 'a', value: 1 }] },
				{ version: 3.4 },
			]);

			expect(input.config.parameters).toEqual({
				assignments: { assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }] },
			});
		});

		it('does not change the objects that the caller passed', () => {
			const parameters = { assignments: [{ name: 'a', value: 1 }] };
			const options = { version: 3.4, executeOnce: true };

			resolveNodeInput('node', ['set', 'Fields', parameters, options]);

			expect(parameters).toEqual({ assignments: [{ name: 'a', value: 1 }] });
			expect(options).toEqual({ version: 3.4, executeOnce: true });
		});
	});

	describe('resolveNodeInput: object form', () => {
		it('reads { type, version, config }', () => {
			const input = resolveNodeInput('node', [
				{
					type: 'n8n-nodes-base.httpRequest',
					version: 4.3,
					config: { name: 'Fetch Data', parameters: { url: 'https://x.io' } },
				},
			]);

			expect(input).toEqual({
				type: 'n8n-nodes-base.httpRequest',
				version: 4.3,
				config: { name: 'Fetch Data', parameters: { url: 'https://x.io' } },
			});
		});

		it('expands a type shorthand and uses the latest version by default', () => {
			registerNodeVersions({ '@n8n/n8n-nodes-langchain.agent': 3.1 });

			const input = resolveNodeInput('node', [
				{ type: 'langchain.agent', config: { name: 'Agent' } },
			]);

			expect(input).toEqual({
				type: '@n8n/n8n-nodes-langchain.agent',
				version: 3.1,
				config: { name: 'Agent' },
			});
		});

		it('accepts a missing config', () => {
			expect(
				resolveNodeInput('node', [{ type: 'n8n-nodes-base.noOp', version: 1 }]).config,
			).toEqual({});
		});

		it('copies a top-level output into the config', () => {
			const input = resolveNodeInput('node', [
				{ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'A' }, output: [{ id: 1 }] },
			]);

			expect(input.config).toEqual({ name: 'A', output: [{ id: 1 }] });
		});

		it('expands parameter shorthands', () => {
			const input = resolveNodeInput('node', [
				{
					type: 'n8n-nodes-base.if',
					version: 2.2,
					config: {
						parameters: {
							conditions: [
								{ leftValue: '={{ $json.a }}', operator: { type: 'string', operation: 'exists' } },
							],
						},
					},
				},
			]);

			expect(input.config.parameters).toEqual({
				conditions: {
					options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
					conditions: [
						{
							leftValue: '={{ $json.a }}',
							operator: { type: 'string', operation: 'exists', singleValue: true },
						},
					],
					combinator: 'and',
				},
			});
		});
	});

	describe('resolveNodeInput: invalid input', () => {
		it.each([
			['undefined', undefined, 'undefined'],
			['a number', 42, 'number'],
			['an array', [{ type: 'n8n-nodes-base.noOp', version: 1 }], 'an array'],
			['null', null, 'null'],
			['an empty string', '', 'string'],
			['a boolean', true, 'boolean'],
		])('rejects %s as the node type', (_label, first, received) => {
			const call = () => resolveNodeInput('node', [first]);

			expect(call).toThrow(TypeError);
			expect(call).toThrow(
				`node() needs a node type as its first argument, but received ${received}.`,
			);
			expect(call).toThrow("Example: node('httpRequest', 'Node Name', { /* parameters */ })");
		});

		it.each([
			['missing', { version: 1, config: {} }],
			['empty', { type: '', version: 1, config: {} }],
			['a number', { type: 5, version: 1, config: {} }],
		])('rejects an object form with a type that is %s', (_label, input) => {
			const call = () => resolveNodeInput('trigger', [input]);

			expect(call).toThrow(TypeError);
			expect(call).toThrow('trigger() needs a node type.');
		});

		it.each([
			['a string', 'oops', 'string'],
			['an array', [], 'an array'],
		])('rejects an object form with a config that is %s', (_label, config, received) => {
			const call = () =>
				resolveNodeInput('node', [{ type: 'n8n-nodes-base.noOp', version: 1, config }]);

			expect(call).toThrow(TypeError);
			expect(call).toThrow(`node() config must be an object, but received ${received}.`);
		});

		it.each([
			['a string after the name', ['noOp', 'Name', 'oops'], 'string'],
			['a number', ['noOp', 'Name', 5], 'number'],
			['an array', ['noOp', 'Name', [{ a: 1 }]], 'an array'],
			['null', ['noOp', 'Name', null], 'null'],
			['a number without a name', ['noOp', 5], 'number'],
		])('rejects parameters that are %s', (_label, args, received) => {
			const call = () => resolveNodeInput('node', args);

			expect(call).toThrow(TypeError);
			expect(call).toThrow(`node() parameters must be an object, but received ${received}.`);
			expect(call).toThrow(
				"Example: node('httpRequest', 'Fetch Data', { url: 'https://example.com' })",
			);
		});

		it.each([
			['a string', 'oops', 'string'],
			['an array', [], 'an array'],
			['a number', 4.3, 'number'],
			['null', null, 'null'],
		])('rejects options that are %s', (_label, options, received) => {
			const call = () => resolveNodeInput('node', ['noOp', 'Name', {}, options]);

			expect(call).toThrow(TypeError);
			expect(call).toThrow(`node() options must be an object, but received ${received}.`);
		});

		it('rejects arguments after the options', () => {
			const call = () =>
				resolveNodeInput('node', ['noOp', 'Name', {}, { version: 1 }, { credentials: {} }]);

			expect(call).toThrow(TypeError);
			expect(call).toThrow('node() takes a name, parameters and options.');
		});

		it('names the factory in the error message', () => {
			expect(() => resolveNodeInput('languageModel', [42])).toThrow(/^languageModel\(\) needs/);
		});

		it('shows an example without a node type for a factory with a fixed type', () => {
			const IF = 'n8n-nodes-base.if';

			expect(() => resolveNodeInput('ifElse', ['Name', 'oops'], IF)).toThrow(
				"ifElse() parameters must be an object, but received string. Example: ifElse('Node Name', { /* parameters */ })",
			);
			expect(() => resolveNodeInput('ifElse', ['Name', {}, {}, {}], IF)).toThrow(
				"Example: ifElse('Node Name', { /* parameters */ })",
			);
			expect(() => resolveNodeInput('ifElse', ['Name'], IF)).toThrow(
				"ifElse(): cannot find the default version of node type 'n8n-nodes-base.if'. Check that the node type is correct, or pass the version: ifElse(name, parameters, { version: 1 })",
			);
			expect(() => resolveNodeInput('node', ['if', 'Name'])).toThrow(
				"pass the version: node('n8n-nodes-base.if', name, parameters, { version: 1 })",
			);
		});

		it('rejects a node in the parameters position', () => {
			const existing = node('if', 'Existing', {}, { version: 2.2 });

			const wrapCall = () =>
				resolveNodeInput('ifElse', [existing, { true: null }], 'n8n-nodes-base.if');
			const parametersCall = () => resolveNodeInput('node', ['noOp', 'Name', existing]);

			expect(wrapCall).toThrow(TypeError);
			expect(wrapCall).toThrow('ifElse() parameters must be an object, but received a node.');
			expect(parametersCall).toThrow('node() parameters must be an object, but received a node.');
		});
	});

	describe('resolveNodeInput: fixed node type', () => {
		const IF = 'n8n-nodes-base.if';

		it('reads name, parameters and options', () => {
			const input = resolveNodeInput(
				'ifElse',
				['Check', { looseTypeValidation: true }, { version: 2.2 }],
				IF,
			);

			expect(input).toEqual({
				type: IF,
				version: 2.2,
				config: { name: 'Check', parameters: { looseTypeValidation: true } },
			});
		});

		it('reads parameters without a name', () => {
			const input = resolveNodeInput(
				'ifElse',
				[{ looseTypeValidation: true }, { version: 2.2 }],
				IF,
			);

			expect(input.config).toEqual({ parameters: { looseTypeValidation: true } });
		});

		it('accepts a call without arguments', () => {
			registerNodeVersions({ [IF]: 2.3 });

			expect(resolveNodeInput('ifElse', [], IF)).toEqual({ type: IF, version: 2.3, config: {} });
			expect(resolveNodeInput('ifElse', [undefined], IF)).toEqual({
				type: IF,
				version: 2.3,
				config: {},
			});
		});

		it('reads the object form { version, config }', () => {
			const input = resolveNodeInput('ifElse', [{ version: 2, config: { name: 'Check' } }], IF);

			expect(input).toEqual({ type: IF, version: 2, config: { name: 'Check' } });
		});

		it('reads an object form that has a version only, also as a string', () => {
			expect(resolveNodeInput('ifElse', [{ version: 2.1 }], IF)).toEqual({
				type: IF,
				version: 2.1,
				config: {},
			});
			expect(resolveNodeInput('ifElse', [{ version: '2.1' }], IF)).toEqual({
				type: IF,
				version: 2.1,
				config: {},
			});
		});

		it('reads an object form that has a config only', () => {
			registerNodeVersions({ [IF]: 2.3 });

			expect(resolveNodeInput('ifElse', [{ config: { name: 'Check' } }], IF)).toEqual({
				type: IF,
				version: 2.3,
				config: { name: 'Check' },
			});
		});

		it('reads any other object as parameters', () => {
			const input = resolveNodeInput(
				'merge',
				[{ mode: 'combine', version: 'x' }, { version: 3 }],
				'n8n-nodes-base.merge',
			);

			expect(input.config).toEqual({ parameters: { mode: 'combine', version: 'x' } });
		});

		it('ignores the type of an object form', () => {
			const input = resolveNodeInput(
				'ifElse',
				[{ type: 'n8n-nodes-base.set', version: 2, config: {} }],
				IF,
			);

			expect(input.type).toBe(IF);
		});
	});

	describe('isObjectForm and looksLikeNodeConfig', () => {
		it('reads every object as the object form for a factory with a type argument', () => {
			expect(isObjectForm({}, false)).toBe(true);
			expect(isObjectForm({ url: 'x' }, false)).toBe(true);
		});

		it('needs object-form keys only for a factory with a fixed type', () => {
			expect(isObjectForm({ version: 2, config: {} }, true)).toBe(true);
			expect(isObjectForm({ config: {} }, true)).toBe(true);
			expect(isObjectForm({ version: 2 }, true)).toBe(true);
			expect(isObjectForm({}, true)).toBe(false);
			expect(isObjectForm({ output: [] }, true)).toBe(false);
			expect(isObjectForm({ version: 2, mode: 'combine' }, true)).toBe(false);
		});

		it('finds a node config by its `parameters` or `subnodes` object', () => {
			expect(looksLikeNodeConfig({ parameters: {} })).toBe(true);
			expect(looksLikeNodeConfig({ subnodes: {} })).toBe(true);
			expect(looksLikeNodeConfig({ credentials: {} })).toBe(false);
			expect(looksLikeNodeConfig({ parameters: 'text' })).toBe(false);
		});
	});

	describe('node() and trigger()', () => {
		it('create the same node from the compact form and the object form', () => {
			const credentials = { httpHeaderAuth: { id: 'cred-1', name: 'API' } };
			const compact = node(
				'httpRequest',
				'Fetch Data',
				{ url: 'https://x.io' },
				{ version: 4.3, credentials, onError: 'continueErrorOutput' },
			);
			const object = node({
				type: 'n8n-nodes-base.httpRequest',
				version: 4.3,
				config: {
					name: 'Fetch Data',
					parameters: { url: 'https://x.io' },
					credentials,
					onError: 'continueErrorOutput',
				},
			});

			expect(compact.type).toBe('n8n-nodes-base.httpRequest');
			expect(compact.version).toBe('4.3');
			expect(compact.name).toBe('Fetch Data');
			expect(compact.config).toEqual(object.config);
			expect(compact.type).toBe(object.type);
			expect(compact.version).toBe(object.version);
		});

		it('give a node without a name the default name of its type', () => {
			const withoutName = node('httpRequest', { url: 'https://x.io' }, { version: 4.3 });
			const objectForm = node({ type: 'n8n-nodes-base.httpRequest', version: 4.3, config: {} });

			expect(withoutName.name).toBe(objectForm.name);
			expect(withoutName.config.parameters).toEqual({ url: 'https://x.io' });
		});

		it('create a trigger from both forms', () => {
			registerNodeVersions({ 'n8n-nodes-base.manualTrigger': 1 });
			const compact = trigger('manualTrigger', 'Start');
			const object = trigger({
				type: 'n8n-nodes-base.manualTrigger',
				version: 1,
				config: { name: 'Start' },
			});

			expect(compact.type).toBe('n8n-nodes-base.manualTrigger');
			expect(compact.version).toBe('1');
			expect(compact.name).toBe('Start');
			expect(compact.config).toEqual(object.config);
		});

		it('can be chained after a compact call', () => {
			const start = trigger('manualTrigger', 'Start', {}, { version: 1 });
			const next = node('noOp', 'Next', {}, { version: 1 });

			const chain = start.to(next);

			expect(chain.allNodes.map((n) => n.name)).toEqual(['Start', 'Next']);
		});
	});

	describe('subnode factories', () => {
		// One signature for the table: a call through a union of generic factories does not type-check.
		type SubnodeFactory = (
			...args: NodeFactoryArgs<NodeInput>
		) => NodeInstance<string, string, unknown>;
		const factories: Record<string, SubnodeFactory> = {
			tool,
			languageModel,
			memory,
			outputParser,
			embedding,
			embeddings,
			vectorStore,
			retriever,
			documentLoader,
			textSplitter,
			reranker,
		};

		it.each(Object.entries(factories))(
			'%s() accepts the compact and the object form',
			(name, factory) => {
				const credentials = { someApi: { id: 'c1', name: 'Cred' } };
				const compact = factory(
					'langchain.someSubnode',
					'Sub',
					{ option: 1 },
					{ version: 1.2, credentials },
				);
				const object = factory({
					type: '@n8n/n8n-nodes-langchain.someSubnode',
					version: 1.2,
					config: { name: 'Sub', parameters: { option: 1 }, credentials },
				});

				expect(compact.type).toBe('@n8n/n8n-nodes-langchain.someSubnode');
				expect(compact.version).toBe('1.2');
				expect(compact.name).toBe('Sub');
				expect(compact.config).toEqual(object.config);
				expect(compact.type).toBe(object.type);
				expect(compact.version).toBe(object.version);

				// The error message names the factory. `embeddings` is an alias of `embedding`.
				const factoryName = name === 'embeddings' ? 'embedding' : name;
				expect(() => factory(42 as unknown as string)).toThrow(
					`${factoryName}() needs a node type as its first argument, but received number.`,
				);
			},
		);

		it('use the latest version by default', () => {
			registerNodeVersions({ '@n8n/n8n-nodes-langchain.lmChatOpenAi': 1.3 });

			const model = languageModel('langchain.lmChatOpenAi', 'Model', { model: 'gpt-4.1-mini' });

			expect(model.version).toBe('1.3');
			expect(model.config.parameters).toEqual({ model: 'gpt-4.1-mini' });
		});

		it('give a tool variant the version of its base node', () => {
			registerNodeVersions({ 'n8n-nodes-base.gmail': 2.1 });

			expect(tool('gmailTool', 'Send Mail').version).toBe('2.1');
		});

		it('throw a clear error for an unknown type without a version', () => {
			expect(() => tool('notARealTool', 'Tool')).toThrow(
				"tool(): cannot find the default version of node type 'n8n-nodes-base.notARealTool'",
			);
		});

		it('attach to a parent through the `subnodes` option', () => {
			const model = languageModel('langchain.lmChatOpenAi', 'Model', {}, { version: 1.3 });
			const search = tool('langchain.toolCode', 'Search', {}, { version: 1.1 });

			const agent = node(
				'langchain.agent',
				'Agent',
				{ text: 'hi' },
				{ version: 3, subnodes: { model, tools: [search] } },
			);

			expect(agent.config.subnodes?.model).toBe(model);
			expect(agent.config.subnodes?.tools).toEqual([search]);
		});
	});

	describe('fixed-type factories', () => {
		it('ifElse() accepts the compact and the object form', () => {
			const conditions = {
				options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
				conditions: [
					{
						leftValue: '={{ $json.a }}',
						rightValue: 1,
						operator: { type: 'number', operation: 'equals' },
					},
				],
				combinator: 'and',
			};
			const compact = ifElse('Check', { conditions }, { version: 2.2 });
			const object = ifElse({
				version: 2.2,
				config: { name: 'Check', parameters: { conditions } },
			});

			expect(compact.type).toBe('n8n-nodes-base.if');
			expect(compact.version).toBe('2.2');
			expect(compact.name).toBe('Check');
			expect(compact.config).toEqual(object.config);
		});

		it('ifElse() expands a bare conditions array', () => {
			const check = ifElse(
				'Check',
				{
					conditions: [
						{
							leftValue: '={{ $json.a }}',
							rightValue: 1,
							operator: { type: 'number', operation: 'equals' },
						},
					],
				},
				{ version: 2.2 },
			);

			expect(check.config.parameters?.conditions).toEqual({
				options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
				conditions: [
					{
						leftValue: '={{ $json.a }}',
						rightValue: 1,
						operator: { type: 'number', operation: 'equals' },
					},
				],
				combinator: 'and',
			});
		});

		it('switchCase() accepts the compact and the object form', () => {
			const compact = switchCase(
				'Route',
				{ mode: 'expression', output: '={{ 0 }}' },
				{ version: 3.2 },
			);
			const object = switchCase({
				version: 3.2,
				config: { name: 'Route', parameters: { mode: 'expression', output: '={{ 0 }}' } },
			});

			expect(compact.type).toBe('n8n-nodes-base.switch');
			expect(compact.version).toBe('3.2');
			expect(compact.name).toBe('Route');
			expect(compact.config).toEqual(object.config);
		});

		it('merge() accepts the compact and the object form', () => {
			const compact = merge('Combine', { mode: 'combine' }, { version: 3.2, position: [10, 20] });
			const object = merge({
				version: 3.2,
				config: { name: 'Combine', parameters: { mode: 'combine' }, position: [10, 20] },
			});

			expect(compact.type).toBe('n8n-nodes-base.merge');
			expect(compact.version).toBe('3.2');
			expect(compact.name).toBe('Combine');
			expect(compact.config).toEqual(object.config);
		});

		it('merge() accepts parameters without a name, and no arguments', () => {
			registerNodeVersions({ 'n8n-nodes-base.merge': 3.2 });

			expect(merge({ mode: 'append' }).config.parameters).toEqual({ mode: 'append' });
			expect(merge({ mode: 'append' }).version).toBe('3.2');
			expect(merge().name).toBe(merge({ version: 3.2 }).name);
		});

		it('splitInBatches() accepts the compact and the object form', () => {
			const compact = splitInBatches('Loop', { batchSize: 10 }, { version: 3, executeOnce: true });
			const object = splitInBatches({
				version: 3,
				config: { name: 'Loop', parameters: { batchSize: 10 }, executeOnce: true },
			});

			expect(compact.sibNode.type).toBe('n8n-nodes-base.splitInBatches');
			expect(compact.sibNode.version).toBe('3');
			expect(compact.sibNode.name).toBe('Loop');
			expect(compact.sibNode.config).toEqual(object.sibNode.config);
		});

		it('splitInBatches() uses the latest version by default', () => {
			registerNodeVersions({ 'n8n-nodes-base.splitInBatches': 3 });

			expect(splitInBatches('Loop').sibNode.version).toBe('3');
			expect(splitInBatches().sibNode.version).toBe('3');
			expect(splitInBatches({ batchSize: 5 }).sibNode.config.parameters).toEqual({ batchSize: 5 });
		});

		it('splitInBatches() still wraps an existing Split In Batches node', () => {
			const loopNode = node('splitInBatches', 'Loop', { batchSize: 10 }, { version: 3 });

			expect(splitInBatches(loopNode).sibNode).toBe(loopNode);
			expect(() => splitInBatches(node('noOp', 'Other', {}, { version: 1 }) as never)).toThrow(
				"splitInBatches() needs a Split In Batches node, but received a 'n8n-nodes-base.noOp' node.",
			);
		});

		it.each([
			['ifElse', () => ifElse('Check', 'oops' as never)],
			['switchCase', () => switchCase('Route', [] as never)],
			['merge', () => merge('Combine', 5 as never)],
			['splitInBatches', () => splitInBatches('Loop', 'oops' as never)],
		])('%s() rejects parameters that are not an object', (name, call) => {
			expect(call).toThrow(TypeError);
			expect(call).toThrow(`${name}() parameters must be an object`);
		});

		it('throw a clear error when the latest version is unknown', () => {
			expect(() => ifElse('Check')).toThrow(
				"ifElse(): cannot find the default version of node type 'n8n-nodes-base.if'",
			);
		});
	});
});
