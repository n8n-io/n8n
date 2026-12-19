import type { NodeJSON, WorkflowJSON } from '@n8n/workflow-sdk';
import type { INodeProperties, INodeTypeDescription, INodeTypes } from 'n8n-workflow';

import {
	KAFKA_TYPE,
	createNodeTypes,
	describeNodeType,
	kafkaNodeTypes,
	versionedNodeType,
} from './fixtures/node-version-types';
import { collectNodeVersionChanges } from '../node-version-changes';

const TEST_TYPE = 'n8n-nodes-base.test';

const makeWorkflow = (...nodes: NodeJSON[]): WorkflowJSON => ({
	name: 'Test',
	nodes,
	connections: {},
});

const node = (
	typeVersion: number,
	parameters: NodeJSON['parameters'],
	overrides: Partial<NodeJSON> = {},
): NodeJSON => ({
	id: 'node-1',
	name: 'Node',
	type: TEST_TYPE,
	typeVersion,
	position: [0, 0],
	parameters,
	...overrides,
});

const kafka = (
	typeVersion: number,
	parameters: NodeJSON['parameters'],
	overrides: Partial<NodeJSON> = {},
): NodeJSON => node(typeVersion, parameters, { name: 'Kafka', type: KAFKA_TYPE, ...overrides });

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

const contextWith = (nodeTypesProvider: INodeTypes | undefined) => ({ nodeTypesProvider, logger });

const kafkaContext = contextWith(kafkaNodeTypes);

/** The context for a test node type with one description for each version. */
const contextFor = (...descriptions: INodeTypeDescription[]) =>
	contextWith(createNodeTypes({ [TEST_TYPE]: versionedNodeType(...descriptions) }));

/** Version 1 and version 2 of a test node type, with the given parameters. */
const versions = (v1: INodeProperties[], v2: INodeProperties[]) =>
	contextFor(describeNodeType(1, v1), describeNodeType(2, v2));

const text = (name: string, extra: Partial<INodeProperties> = {}): INodeProperties => ({
	displayName: name.toUpperCase(),
	name,
	type: 'string',
	default: '',
	...extra,
});

const toggle = (name: string, defaultValue: boolean): INodeProperties => ({
	displayName: name.toUpperCase(),
	name,
	type: 'boolean',
	default: defaultValue,
});

const numeric = (name: string, extra: Partial<INodeProperties> = {}): INodeProperties => ({
	displayName: name.toUpperCase(),
	name,
	type: 'number',
	default: 0,
	...extra,
});

const locator = (name: string, value: string): INodeProperties => ({
	displayName: name.toUpperCase(),
	name,
	type: 'resourceLocator',
	default: { mode: 'list', value },
});

const collection = (name: string, options: INodeProperties[]): INodeProperties => ({
	displayName: name.toUpperCase(),
	name,
	type: 'collection',
	default: {},
	options,
});

/** A list of rows, as the header list of the HTTP Request node. */
const headers = (...values: INodeProperties[]): INodeProperties => ({
	displayName: 'Headers',
	name: 'headers',
	type: 'fixedCollection',
	typeOptions: { multipleValues: true },
	default: {},
	options: [{ displayName: 'Parameter', name: 'parameter', values }],
});

const password = { typeOptions: { password: true } };

/** The outcomes of the one node of the save. */
const outcomesOf = (result: ReturnType<typeof collectNodeVersionChanges>) =>
	result.nodeVersionChanges?.[0]?.outcomes;

/** The outcomes of a test node that changes from version 1 to version 2. */
const upgrade = (
	context: ReturnType<typeof contextWith>,
	stored: NodeJSON['parameters'],
	built: NodeJSON['parameters'] = {},
) =>
	outcomesOf(
		collectNodeVersionChanges(makeWorkflow(node(2, built)), makeWorkflow(node(1, stored)), context),
	);

describe('collectNodeVersionChanges', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('outcomes', () => {
		it('reports a value that the model wrote in place of a set-aside value as mapped (Kafka 1 to 2)', () => {
			const saved = makeWorkflow(
				kafka(1, { topic: 'orders', options: { compression: true, acks: true } }),
			);
			const built = makeWorkflow(
				kafka(2, { topic: 'orders', options: { compression: 'gzip', acks: true } }),
			);

			expect(collectNodeVersionChanges(built, saved, kafkaContext)).toEqual({
				nodeVersionChanges: [
					{
						nodeName: 'Kafka',
						fromVersion: 1,
						toVersion: 2,
						outcomes: [
							{
								kind: 'mapped',
								parameter: 'options.compression',
								label: 'Options > Compression',
								oldValue: true,
								newValue: 'gzip',
							},
						],
					},
				],
			});
		});

		it('reports a mapped value on a downgrade (Kafka 2 to 1)', () => {
			const saved = makeWorkflow(kafka(2, { options: { compression: 'gzip' } }));
			const built = makeWorkflow(kafka(1, { options: { compression: false } }));

			expect(collectNodeVersionChanges(built, saved, kafkaContext)).toEqual({
				nodeVersionChanges: [
					{
						nodeName: 'Kafka',
						fromVersion: 2,
						toVersion: 1,
						outcomes: [
							{
								kind: 'mapped',
								parameter: 'options.compression',
								label: 'Options > Compression',
								oldValue: 'gzip',
								newValue: false,
							},
						],
					},
				],
			});
		});

		it('returns an entry with no outcomes when every value carries over', () => {
			const parameters = { topic: 'orders', options: { acks: true } };

			expect(
				collectNodeVersionChanges(
					makeWorkflow(kafka(2, parameters)),
					makeWorkflow(kafka(1, parameters)),
					kafkaContext,
				),
			).toStrictEqual({
				nodeVersionChanges: [{ nodeName: 'Kafka', fromVersion: 1, toVersion: 2, outcomes: [] }],
			});
		});

		it('omits a blank set-aside value', () => {
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, {})),
				makeWorkflow(node(1, { legacy: '' })),
				versions([text('legacy', { default: 'x' })], []),
			);

			expect(outcomesOf(result)).toEqual([]);
		});

		it.each([
			['omits a set-aside resource locator with no value', '', []],
			[
				'reports the value of a set-aside resource locator',
				'db1',
				[
					{
						kind: 'setAside',
						parameter: 'databaseId',
						label: 'DATABASEID',
						oldValue: 'db1',
					},
				],
			],
		])('%s', (_, value, outcomes) => {
			expect(
				upgrade(versions([locator('databaseId', '')], []), {
					databaseId: { __rl: true, mode: 'list', value },
				}),
			).toStrictEqual(outcomes);
		});

		describe('a value at a parameter that the new version shows for another mode', () => {
			const mode = text('mode', { default: 'a' });
			const conditional = [mode, text('extra', { displayOptions: { show: { mode: ['b'] } } })];
			const setAside = { kind: 'setAside', parameter: 'extra', label: 'EXTRA', oldValue: 'keep' };

			it.each<[string, INodeProperties[], NodeJSON['parameters'], object]>([
				[
					'mapped when the model wrote it again and the new version shows its parameter',
					conditional,
					{ mode: 'b', extra: 'keep' },
					{ ...setAside, kind: 'mapped', newValue: 'keep' },
				],
				[
					'set aside when the model wrote it again and the new version hides its parameter',
					conditional,
					{ extra: 'keep' },
					setAside,
				],
				[
					'set aside when the model wrote it again and the new version does not have its parameter',
					[mode],
					{ extra: 'keep' },
					setAside,
				],
				[
					'set aside when the model did not write it and the new version shows its parameter',
					conditional,
					{ mode: 'b' },
					setAside,
				],
			])('reports it as %s', (_, v2, built, outcome) => {
				expect(
					upgrade(versions([mode, text('extra')], v2), { extra: 'keep' }, built),
				).toStrictEqual([outcome]);
			});
		});

		describe('a parameter that changes between text and a resource locator', () => {
			const asText = [text('table')];
			const asLocator = [locator('table', '')];
			const rl = (value: string) => ({ __rl: true, mode: 'name', value });

			it.each<
				[
					string,
					INodeProperties[],
					INodeProperties[],
					NodeJSON['parameters'],
					NodeJSON['parameters'],
				]
			>([
				[
					'text becomes a resource locator',
					asText,
					asLocator,
					{ table: 'users' },
					{ table: rl('users') },
				],
				[
					'a resource locator becomes text',
					asLocator,
					asText,
					{ table: rl('users') },
					{ table: 'users' },
				],
			])('omits a value that the model kept when %s', (_, v1, v2, stored, built) => {
				expect(upgrade(versions(v1, v2), stored, built)).toStrictEqual([]);
			});

			it('reports a value that the model changed', () => {
				expect(
					upgrade(versions(asText, asLocator), { table: 'users' }, { table: rl('orders') }),
				).toStrictEqual([
					{
						kind: 'mapped',
						parameter: 'table',
						label: 'TABLE',
						oldValue: 'users',
						newValue: 'orders',
					},
				]);
			});

			it('reports a kept value as set aside when the new version hides its parameter', () => {
				const hidden = { ...locator('table', ''), displayOptions: { show: { mode: ['b'] } } };
				const context = versions(asText, [text('mode', { default: 'a' }), hidden]);

				expect(upgrade(context, { table: 'users' }, { table: rl('users') })).toStrictEqual([
					{ kind: 'setAside', parameter: 'table', label: 'TABLE', oldValue: 'users' },
				]);
			});
		});

		it.each([
			['undefined', undefined],
			['an empty text', ''],
			['null', null],
			['an empty object', {}],
			['a resource locator with no value', { __rl: true, mode: 'list', value: '' }],
		])('reports a written value that is %s as set aside', (_, written) => {
			const result = collectNodeVersionChanges(
				makeWorkflow(kafka(2, { options: { compression: written } })),
				makeWorkflow(kafka(1, { options: { compression: true } })),
				kafkaContext,
			);

			expect(outcomesOf(result)).toStrictEqual([
				{
					kind: 'setAside',
					parameter: 'options.compression',
					label: 'Options > Compression',
					oldValue: true,
				},
			]);
		});

		describe('changed default', () => {
			const context = versions([toggle('b', false)], [toggle('b', true)]);
			const changedDefault = {
				kind: 'changedDefault',
				parameter: 'b',
				label: 'B',
				oldValue: false,
				newValue: true,
			};

			it.each([
				['holds no value', {}],
				['holds the old default', { b: false }],
			])('reports a changed default when the stored node %s', (_, stored) => {
				const result = collectNodeVersionChanges(
					makeWorkflow(node(2, {})),
					makeWorkflow(node(1, stored)),
					context,
				);

				expect(outcomesOf(result)).toEqual([changedDefault]);
			});

			it('omits a changed default when the built node keeps the old default', () => {
				const result = collectNodeVersionChanges(
					makeWorkflow(node(2, { b: false })),
					makeWorkflow(node(1, {})),
					context,
				);

				expect(outcomesOf(result)).toEqual([]);
			});

			it('reads a built parameter that is undefined as not set', () => {
				const result = collectNodeVersionChanges(
					makeWorkflow(node(2, { b: undefined })),
					makeWorkflow(node(1, {})),
					context,
				);

				expect(outcomesOf(result)).toEqual([changedDefault]);
			});

			it.each<[string, INodeProperties, INodeProperties, NodeJSON['parameters']]>([
				[
					'the new version makes the parameter a resource locator',
					text('schema', { default: 'public' }),
					locator('schema', 'public'),
					{},
				],
				[
					'the built node writes the value as a resource locator',
					text('schema', { default: 'public' }),
					locator('schema', 'public'),
					{ schema: { __rl: true, mode: 'list', value: 'public' } },
				],
				[
					'the new version makes the parameter a text',
					locator('schema', 'public'),
					text('schema', { default: 'public' }),
					{},
				],
			])('omits a changed default that keeps its value when %s', (_, v1, v2, built) => {
				expect(upgrade(versions([v1], [v2]), {}, built)).toEqual([]);
			});

			it('reports the values of a resource locator whose default changed', () => {
				expect(
					upgrade(versions([locator('schema', 'public')], [locator('schema', 'sales')]), {}),
				).toEqual([
					{
						kind: 'changedDefault',
						parameter: 'schema',
						label: 'SCHEMA',
						oldValue: 'public',
						newValue: 'sales',
					},
				]);
			});

			it('reports the written value when the built node sets a different value for a changed default', () => {
				const result = collectNodeVersionChanges(
					makeWorkflow(node(2, { mode: 'c' })),
					makeWorkflow(node(1, {})),
					versions([text('mode', { default: 'a' })], [text('mode', { default: 'b' })]),
				);

				expect(outcomesOf(result)).toEqual([
					{
						kind: 'changedDefault',
						parameter: 'mode',
						label: 'MODE',
						oldValue: 'a',
						newValue: 'c',
					},
				]);
			});
		});

		it('reports a set-aside value for a node type with one description for both versions', () => {
			const description = describeNodeType(
				[1, 2],
				[text('legacy', { displayOptions: { show: { '@version': [1] } } })],
			);
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, {})),
				makeWorkflow(node(1, { legacy: 'x' })),
				contextWith(createNodeTypes({ [TEST_TYPE]: { description } })),
			);

			expect(result).toStrictEqual({
				nodeVersionChanges: [
					{
						nodeName: 'Node',
						fromVersion: 1,
						toVersion: 2,
						outcomes: [{ kind: 'setAside', parameter: 'legacy', label: 'LEGACY', oldValue: 'x' }],
					},
				],
			});
		});

		it('reports a mapped value for a node type with one description for both versions', () => {
			const description = describeNodeType(
				[1, 2],
				[
					text('mode', { displayOptions: { show: { '@version': [1] } } }),
					numeric('mode', { displayOptions: { show: { '@version': [2] } } }),
				],
			);
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, { mode: 3 })),
				makeWorkflow(node(1, { mode: 'fast' })),
				contextWith(createNodeTypes({ [TEST_TYPE]: { description } })),
			);

			expect(outcomesOf(result)).toStrictEqual([
				{ kind: 'mapped', parameter: 'mode', label: 'MODE', oldValue: 'fast', newValue: '3' },
			]);
		});

		it('reports a mapped value in a fixedCollection row', () => {
			const rules = (...kinds: string[]): INodeProperties => ({
				displayName: 'Rules',
				name: 'rules',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				options: [
					{
						displayName: 'Values',
						name: 'values',
						values: [
							{
								displayName: 'Kind',
								name: 'kind',
								type: 'options',
								options: kinds.map((value) => ({ name: value, value })),
								default: kinds[0],
							},
						],
					},
				],
			});
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, { rules: { values: [{ kind: 'c' }] } })),
				makeWorkflow(node(1, { rules: { values: [{ kind: 'b' }] } })),
				versions([rules('a', 'b')], [rules('c', 'd')]),
			);

			expect(outcomesOf(result)).toEqual([
				{
					kind: 'mapped',
					parameter: 'rules.values[0].kind',
					label: 'Rules > Values 1 > Kind',
					oldValue: 'b',
					newValue: 'c',
				},
			]);
		});

		it('reads a parameter name that contains a dot as one key', () => {
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, { a: { b: 'x' } })),
				makeWorkflow(node(1, { 'a.b': 'legacy' })),
				versions(
					[text('a.b')],
					[
						{
							displayName: 'A',
							name: 'a',
							type: 'collection',
							default: {},
							options: [text('b')],
						},
					],
				),
			);

			expect(outcomesOf(result)).toStrictEqual([
				{ kind: 'setAside', parameter: 'a.b', label: 'A.B', oldValue: 'legacy' },
			]);
		});

		it.each<
			[
				string,
				INodeProperties[],
				INodeProperties[],
				NodeJSON['parameters'],
				NodeJSON['parameters'],
				object,
			]
		>([
			[
				'an object method',
				[text('toString')],
				[],
				{ toString: 'x' },
				{},
				{ kind: 'setAside', parameter: 'toString', label: 'TOSTRING', oldValue: 'x' },
			],
			[
				'the length of a list',
				[collection('options', [text('length')])],
				[collection('options', [])],
				{ options: { length: 'x' } },
				{ options: [] },
				{ kind: 'setAside', parameter: 'options.length', label: 'OPTIONS > LENGTH', oldValue: 'x' },
			],
		])('does not read %s as a written value', (_, v1, v2, stored, built, outcome) => {
			expect(upgrade(versions(v1, v2), stored, built)).toStrictEqual([outcome]);
		});

		it('omits a stored value of a parameter that the stored version does not show', () => {
			const context = versions(
				[
					text('mode', { default: 'a' }),
					text('extra', { displayOptions: { show: { mode: ['b'] } } }),
				],
				[text('mode', { default: 'a' })],
			);

			expect(upgrade(context, { mode: 'a', extra: 'stale' })).toEqual([]);
		});
	});

	describe('node pairing and versions', () => {
		const kafkaChange = (nodeName: string) => ({
			nodeVersionChanges: [{ nodeName, fromVersion: 1, toVersion: 2, outcomes: [] }],
		});

		it('pairs a built node with the first saved node of a duplicated id', () => {
			const result = collectNodeVersionChanges(
				makeWorkflow(kafka(2, {}), kafka(1, {}, { id: 'node-2', name: 'Copy' })),
				makeWorkflow(kafka(1, { options: { compression: true } }), kafka(1, {}, { name: 'Copy' })),
				kafkaContext,
			);

			expect(outcomesOf(result)).toStrictEqual([
				{
					kind: 'setAside',
					parameter: 'options.compression',
					label: 'Options > Compression',
					oldValue: true,
				},
			]);
		});

		it('lists a node when an earlier built node holds the id that it shared', () => {
			expect(
				collectNodeVersionChanges(
					makeWorkflow(kafka(1, {}), kafka(2, {}, { id: 'node-2', name: 'Copy' })),
					makeWorkflow(kafka(1, {}), kafka(1, {}, { name: 'Copy' })),
					kafkaContext,
				),
			).toEqual(kafkaChange('Copy'));
		});

		it('pairs a node by name when its id changed', () => {
			expect(
				collectNodeVersionChanges(
					makeWorkflow(kafka(2, {}, { id: 'node-9' })),
					makeWorkflow(kafka(1, {})),
					kafkaContext,
				),
			).toEqual(kafkaChange('Kafka'));
		});

		it('reports a renamed node under its new name', () => {
			expect(
				collectNodeVersionChanges(
					makeWorkflow(kafka(2, {}, { name: 'Kafka Producer' })),
					makeWorkflow(kafka(1, {})),
					kafkaContext,
				),
			).toEqual(kafkaChange('Kafka Producer'));
		});

		it('gives no entry to a new node that takes the name of a renamed node', () => {
			expect(
				collectNodeVersionChanges(
					makeWorkflow(
						kafka(2, {}, { id: '2', name: 'Kafka' }),
						kafka(1, {}, { id: '1', name: 'Kafka Old' }),
					),
					makeWorkflow(kafka(1, {}, { id: '1', name: 'Kafka' })),
					kafkaContext,
				),
			).toEqual({});
		});

		it('pairs a saved node with the first of two built nodes that have its name', () => {
			expect(
				collectNodeVersionChanges(
					makeWorkflow(kafka(1, {}, { id: 'node-2' }), kafka(2, {}, { id: 'node-3' })),
					makeWorkflow(kafka(1, {})),
					kafkaContext,
				),
			).toEqual({});
		});

		it('pairs a saved node with the first built node, also when that node has another type', () => {
			expect(
				collectNodeVersionChanges(
					makeWorkflow(node(1, {}, { name: 'Other' }), kafka(2, {})),
					makeWorkflow(kafka(1, {})),
					kafkaContext,
				),
			).toEqual({});
		});

		it.each([
			['absent', undefined],
			['the text 1', '1'],
		])('reads a stored typeVersion that is %s as version 1', (_, typeVersion) => {
			const saved = makeWorkflow(kafka(1, {}, { typeVersion: typeVersion as unknown as number }));

			expect(collectNodeVersionChanges(makeWorkflow(kafka(2, {})), saved, kafkaContext)).toEqual(
				kafkaChange('Kafka'),
			);
		});

		it.each<[string, WorkflowJSON | undefined, NodeJSON, INodeTypes | undefined]>([
			['there is no saved workflow', undefined, kafka(2, {}), kafkaNodeTypes],
			['there is no node types provider', makeWorkflow(kafka(1, {})), kafka(2, {}), undefined],
			[
				'the stored version is not installed',
				makeWorkflow(kafka(3, {})),
				kafka(2, {}),
				kafkaNodeTypes,
			],
			[
				'the description does not include the stored version',
				makeWorkflow(node(1, {})),
				node(2, {}),
				createNodeTypes({ [TEST_TYPE]: { description: describeNodeType(2, []) } }),
			],
			[
				'the description does not include the target version',
				makeWorkflow(node(2, {})),
				node(1, {}),
				createNodeTypes({ [TEST_TYPE]: { description: describeNodeType(2, []) } }),
			],
			[
				'the description has no parameter list',
				makeWorkflow(node(1, {})),
				node(2, {}),
				createNodeTypes({
					[TEST_TYPE]: {
						description: { ...describeNodeType([1, 2], []), properties: undefined as never },
					},
				}),
			],
			[
				'the node type changed',
				makeWorkflow(node(1, {})),
				kafka(2, {}, { name: 'Node' }),
				kafkaNodeTypes,
			],
			['the version did not change', makeWorkflow(kafka(1, {})), kafka(1, {}), kafkaNodeTypes],
			[
				'the node has no counterpart',
				makeWorkflow(kafka(1, {}, { id: 'node-9', name: 'Other' })),
				kafka(2, {}),
				kafkaNodeTypes,
			],
		])('returns no changes when %s', (_, saved, built, nodeTypesProvider) => {
			expect(
				collectNodeVersionChanges(makeWorkflow(built), saved, contextWith(nodeTypesProvider)),
			).toEqual({});
		});

		it('keeps the changes of the other nodes when the lookup throws for one node', () => {
			const brokenType = 'n8n-nodes-base.broken';
			const nodeTypesProvider: INodeTypes = {
				...kafkaNodeTypes,
				getByNameAndVersion: (type, version) => {
					if (type === brokenType) throw new RangeError('sentinel-text');
					return kafkaNodeTypes.getByNameAndVersion(type, version);
				},
			};
			const broken = (typeVersion: number) =>
				node(typeVersion, { secret: 'sentinel-text' }, { id: 'node-2', type: brokenType });

			expect(
				collectNodeVersionChanges(
					makeWorkflow(broken(2), kafka(2, {})),
					makeWorkflow(broken(1), kafka(1, {})),
					contextWith(nodeTypesProvider),
				),
			).toEqual(kafkaChange('Kafka'));
			expect(logger.debug.mock.calls.map(([, metadata]) => metadata)).toStrictEqual([
				{ nodeType: brokenType, fromVersion: 1, toVersion: 2, errorName: 'RangeError' },
			]);
			expect(JSON.stringify(Object.values(logger).flatMap((log) => log.mock.calls))).not.toContain(
				'sentinel-text',
			);
		});
	});

	describe('masks', () => {
		it.each<
			[
				string,
				INodeProperties[],
				INodeProperties[],
				NodeJSON['parameters'],
				NodeJSON['parameters'],
				object,
			]
		>([
			[
				'a top-level password value',
				[text('pin', password)],
				[],
				{ pin: 'opaque123' },
				{},
				{ kind: 'setAside', parameter: 'pin', label: 'PIN', oldValue: '[REDACTED]' },
			],
			[
				'the new value of a mapped value',
				[text('pin', password)],
				[numeric('pin', password)],
				{ pin: 'opaque123' },
				{ pin: 456 },
				{
					kind: 'mapped',
					parameter: 'pin',
					label: 'PIN',
					oldValue: '[REDACTED]',
					newValue: '[REDACTED]',
				},
			],
			[
				'both sides of a changed default',
				[text('pin', { ...password, default: 'old' })],
				[text('pin', { ...password, default: 'new' })],
				{},
				{},
				{
					kind: 'changedDefault',
					parameter: 'pin',
					label: 'PIN',
					oldValue: '[REDACTED]',
					newValue: '[REDACTED]',
				},
			],
			[
				'a nested leaf',
				[collection('options', [text('pin', password)])],
				[collection('options', [])],
				{ options: { pin: 'opaque123' } },
				{},
				{
					kind: 'setAside',
					parameter: 'options.pin',
					label: 'OPTIONS > PIN',
					oldValue: '[REDACTED]',
				},
			],
			[
				'a password parameter that only the target version has',
				[text('pin', { default: 'old' })],
				[text('pin', { ...password, default: 'new' })],
				{},
				{},
				{
					kind: 'changedDefault',
					parameter: 'pin',
					label: 'PIN',
					oldValue: '[REDACTED]',
					newValue: '[REDACTED]',
				},
			],
			[
				'a password key inside an object value',
				[collection('auth', [text('pin', password), text('user')])],
				[],
				{ auth: { pin: 'opaque123', user: 'u' } },
				{},
				{
					kind: 'setAside',
					parameter: 'auth',
					label: 'AUTH',
					oldValue: '{"pin":"[REDACTED]","user":"u"}',
				},
			],
		])('masks %s', (_, v1, v2, stored, built, outcome) => {
			expect(upgrade(versions(v1, v2), stored, built)).toStrictEqual([outcome]);
		});

		it.each([
			['name', 'X-API-Key', '{"parameter":[{"name":"X-API-Key","value":"[REDACTED]"}]}'],
			['key', 'api-key', '{"parameter":[{"key":"api-key","value":"[REDACTED]"}]}'],
		])('masks the value of a row whose %s is sensitive', (field, name, oldValue) => {
			const context = versions([headers(text(field), text('value'))], []);

			expect(
				upgrade(context, { headers: { parameter: [{ [field]: name, value: 'opaque123' }] } }),
			).toStrictEqual([{ kind: 'setAside', parameter: 'headers', label: 'Headers', oldValue }]);
		});

		it('masks a row value when only the value is set aside', () => {
			// The stored name is equal to its default, as a name that the node type fills in.
			const name = text('name', { default: 'X-API-Key' });
			const context = versions([headers(name, text('value'))], [headers(name, numeric('value'))]);

			expect(
				upgrade(context, { headers: { parameter: [{ name: 'X-API-Key', value: 'opaque123' }] } }),
			).toStrictEqual([
				{
					kind: 'setAside',
					parameter: 'headers.parameter[0].value',
					label: 'Headers > Parameter 1 > VALUE',
					oldValue: '[REDACTED]',
				},
			]);
		});

		it('masks the value of a row whose sensitive name is equal to its default', () => {
			const context = versions(
				[headers(text('name', { default: 'Authorization' }), text('value'))],
				[],
			);
			const stored = { headers: { parameter: [{ name: 'Authorization', value: 'opaque123' }] } };

			expect(upgrade(context, stored)?.[0].oldValue).toBe(
				'{"parameter":[{"name":"Authorization","value":"[REDACTED]"}]}',
			);
		});

		it('masks an object in the value of a sensitive row', () => {
			const context = versions(
				[headers(text('name'), text('value', { type: 'json' }))],
				[headers(text('name'), text('value'))],
			);
			const stored = {
				headers: { parameter: [{ name: 'X-API-Key', value: { inner: 'opaque123' } }] },
			};

			expect(upgrade(context, stored)?.[0].oldValue).toBe('[REDACTED]');
		});

		it('masks the written value of a row whose name is sensitive in the built node', () => {
			const context = versions(
				[headers(text('name'), text('value'))],
				[headers(text('name'), numeric('value'))],
			);
			const stored = { headers: { parameter: [{ name: 'Content-Type', value: 'text' }] } };
			const built = { headers: { parameter: [{ name: 'X-API-Key', value: 123 }] } };

			expect(upgrade(context, stored, built)).toStrictEqual([
				{
					kind: 'mapped',
					parameter: 'headers.parameter[0].value',
					label: 'Headers > Parameter 1 > VALUE',
					oldValue: 'text',
					newValue: '[REDACTED]',
				},
			]);
		});

		it('does not read a top-level parameter with the name value as a row', () => {
			const context = versions([text('key'), text('value')], [text('key')]);

			expect(upgrade(context, { key: 'api-key', value: 'plain' })?.[0].oldValue).toBe('plain');
		});

		it('masks each field of a sensitive row that can hold the secret, in an object', () => {
			// The shape of a row of the Set node, versions 3.0 to 3.2.
			const context = versions([headers(text('name'), text('type'), text('stringValue'))], []);
			const stored = {
				headers: {
					parameter: [{ name: 'api_key', type: 'stringValue', stringValue: 'opaque123' }],
				},
			};

			expect(upgrade(context, stored)?.[0].oldValue).toBe(
				'{"parameter":[{"name":"api_key","type":"stringValue","stringValue":"[REDACTED]"}]}',
			);
		});

		it('masks a field of a sensitive row that can hold the secret, as a leaf', () => {
			const context = versions(
				[headers(text('name'), text('stringValue'))],
				[headers(text('name'), numeric('stringValue'))],
			);
			const stored = { headers: { parameter: [{ name: 'api_key', stringValue: 'opaque123' }] } };

			expect(upgrade(context, stored)).toStrictEqual([
				{
					kind: 'setAside',
					parameter: 'headers.parameter[0].stringValue',
					label: 'Headers > Parameter 1 > STRINGVALUE',
					oldValue: '[REDACTED]',
				},
			]);
		});

		it.each([
			['name', { name: 'X-API-Key' }, 'X-API-Key'],
			['key', { key: 'api-key' }, 'api-key'],
			['type', { name: 'X-API-Key', type: 'plain' }, 'plain'],
		])('shows the %s of a sensitive row, as a leaf', (field, row, oldValue) => {
			const fields = ['name', 'key', 'type'];
			const context = versions(
				[headers(...fields.map((name) => text(name)))],
				[headers(...fields.map((name) => (name === field ? numeric(name) : text(name))))],
			);

			expect(upgrade(context, { headers: { parameter: [row] } })).toStrictEqual([
				{
					kind: 'setAside',
					parameter: `headers.parameter[0].${field}`,
					label: `Headers > Parameter 1 > ${field.toUpperCase()}`,
					oldValue,
				},
			]);
		});

		it.each([
			[
				'in an object',
				[],
				'headers',
				'{"parameter":[{"name":"Content-Type","value":"application/json"}]}',
			],
			[
				'as a leaf',
				[headers(text('name'), numeric('value'))],
				'headers.parameter[0].value',
				'application/json',
			],
		])(
			'shows the value of a row whose name is not sensitive (%s)',
			(_, v2, parameter, oldValue) => {
				const context = versions([headers(text('name'), text('value'))], v2);
				const stored = {
					headers: { parameter: [{ name: 'Content-Type', value: 'application/json' }] },
				};

				expect(upgrade(context, stored)).toMatchObject([{ parameter, oldValue }]);
			},
		);

		it.each([
			['a Bearer value', 'Bearer abcdefghijkl123456', '[REDACTED]'],
			[
				'a URL with user info',
				'https://user:hunter2@example.com/path',
				'https://[REDACTED]@example.com/path',
			],
		])('masks %s in a parameter without a password flag', (_, value, oldValue) => {
			expect(upgrade(versions([text('note')], []), { note: value })?.[0].oldValue).toBe(oldValue);
		});

		it('masks a long value under a secret-named key in an object value', () => {
			const context = versions([collection('auth', [text('apiKey')])], []);

			expect(upgrade(context, { auth: { apiKey: 'a'.repeat(17_000) } })?.[0].oldValue).toBe(
				'{"apiKey":"[REDACTED]"}',
			);
		});

		it('masks a secret after line breaks in an object value', () => {
			const context = versions([collection('options', [text('note')])], []);
			const stored = { options: { note: 'first line\n\nBearer abcdefghijklmnop1234' } };

			expect(upgrade(context, stored)?.[0].oldValue).toBe('{"note":"first line [REDACTED]"}');
		});

		it.each([
			[
				'the credential type name of a top-level nodeCredentialType',
				'nodeCredentialType',
				'slackApi',
			],
			['a top-level value whose name only starts with a secret word', 'tokenType', 'basic'],
		])('shows %s', (_, name, value) => {
			expect(upgrade(versions([text(name)], []), { [name]: value })?.[0].oldValue).toBe(value);
		});

		it('masks a top-level value whose name is a secret name, without a password flag', () => {
			const context = versions([text('apiKey')], []);

			expect(upgrade(context, { apiKey: 'opaque123' })?.[0].oldValue).toBe('[REDACTED]');
		});

		it('shows a top-level boolean whose name is a secret name', () => {
			const context = versions([toggle('includePrivateKey', false)], []);

			expect(upgrade(context, { includePrivateKey: true })?.[0].oldValue).toBe(true);
		});

		it.each(['accessToken', 'nodeCredentialType'])(
			'masks a nested leaf with the name %s, without a password flag',
			(name) => {
				const context = versions(
					[collection('auth', [text(name)])],
					[collection('auth', [numeric(name)])],
				);

				expect(upgrade(context, { auth: { [name]: 'opaque123' } })?.[0].oldValue).toBe(
					'[REDACTED]',
				);
			},
		);

		it.each([
			['as a leaf', [collection('options', [text('other')])], true],
			['in an object', [], '{"sendCredentialsOnCrossOriginRedirect":true}'],
		])('shows a nested boolean whose name is a secret name (%s)', (_, v2, oldValue) => {
			const context = versions(
				[collection('options', [toggle('sendCredentialsOnCrossOriginRedirect', false)])],
				v2,
			);

			expect(
				upgrade(context, { options: { sendCredentialsOnCrossOriginRedirect: true } })?.[0].oldValue,
			).toBe(oldValue);
		});
	});

	describe('size', () => {
		it('shortens a value, a node name, a parameter and a label that are longer than 120 characters', () => {
			const longName = 'p'.repeat(130);
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, {}, { name: 'n'.repeat(130) })),
				makeWorkflow(node(1, { options: { [longName]: 'v'.repeat(130) } })),
				versions([collection('options', [text(longName)])], [collection('options', [])]),
			);

			expect(result).toStrictEqual({
				nodeVersionChanges: [
					{
						nodeName: `${'n'.repeat(120)}...`,
						fromVersion: 1,
						toVersion: 2,
						outcomes: [
							{
								kind: 'setAside',
								parameter: `options.${'p'.repeat(112)}...`,
								label: `OPTIONS > ${'P'.repeat(110)}...`,
								oldValue: `${'v'.repeat(120)}...`,
							},
						],
					},
				],
			});
		});

		it('keeps a value of 120 characters as it is', () => {
			expect(upgrade(versions([text('note')], []), { note: 'v'.repeat(120) })?.[0].oldValue).toBe(
				'v'.repeat(120),
			);
		});

		it.each([
			['an emoji', '😀'],
			['the first pair', '\u{10000}'],
			['the last pair', '\u{10FFFF}'],
		])('does not cut a surrogate pair (%s)', (_, pair) => {
			const oldValue = upgrade(versions([text('note')], []), {
				note: `${'a'.repeat(119)}${pair}tail`,
			})?.[0].oldValue;

			expect(oldValue).toBe(`${'a'.repeat(119)}...`);
			expect(oldValue).not.toMatch(/\p{Surrogate}/u);
		});

		it('keeps a full-width character at the cut', () => {
			const oldValue = upgrade(versions([text('note')], []), {
				note: `${'a'.repeat(119)}\uFF01tail`,
			})?.[0].oldValue;

			expect(oldValue).toBe(`${'a'.repeat(119)}\uFF01...`);
		});

		it('keeps the first 50 outcomes and counts the others on their node', () => {
			const names = Array.from({ length: 30 }, (_, index) => `p${index}`);
			const context = versions(
				[...names.map((name) => text(name)), text('blank', { default: 'x' })],
				[],
			);
			const values = (count: number) =>
				Object.fromEntries(names.slice(0, count).map((name) => [name, 'v']));
			const nodes = (typeVersion: number) => [
				node(typeVersion, values(30), { id: 'a', name: 'A' }),
				node(typeVersion, values(30), { id: 'b', name: 'B' }),
				node(typeVersion, { ...values(5), blank: '' }, { id: 'c', name: 'C' }),
			];
			const result = collectNodeVersionChanges(
				makeWorkflow(...nodes(2).map((built) => ({ ...built, parameters: {} }))),
				makeWorkflow(...nodes(1)),
				context,
			);

			expect(
				result.nodeVersionChanges?.map(({ outcomes, ...entry }) => ({
					...entry,
					outcomes: outcomes.length,
				})),
			).toStrictEqual([
				{ nodeName: 'A', fromVersion: 1, toVersion: 2, outcomes: 30 },
				{ nodeName: 'B', fromVersion: 1, toVersion: 2, outcomes: 20, outcomesOmitted: 10 },
				{ nodeName: 'C', fromVersion: 1, toVersion: 2, outcomes: 0, outcomesOmitted: 5 },
			]);
		});

		it.each([
			['over the limit', 16_000, 7, 3],
			['at the limit', 12_500, 8, 2],
		])(
			'counts the rows past the total scan limit as omitted (a row ends %s)',
			(_, length, shown, omitted) => {
				const names = Array.from({ length: 10 }, (_name, index) => `p${index}`);
				const result = collectNodeVersionChanges(
					makeWorkflow(node(2, {})),
					makeWorkflow(
						node(1, Object.fromEntries(names.map((name) => [name, 'v'.repeat(length)]))),
					),
					versions(
						names.map((name) => text(name)),
						[],
					),
				);

				expect(result.nodeVersionChanges?.[0].outcomes).toHaveLength(shown);
				expect(result.nodeVersionChanges?.[0].outcomesOmitted).toBe(omitted);
			},
		);

		it('does not cut a surrogate pair at the scan limit', () => {
			const oldValue = upgrade(versions([text('note')], []), {
				note: `password=${'a'.repeat(15_980)} abcxxxxxx😀tail`,
			})?.[0].oldValue;

			expect(oldValue).toBe('[REDACTED] abcxxxxxx');
			expect(oldValue).not.toMatch(/\p{Surrogate}/u);
		});

		it('counts the total scan limit over all nodes of a save', () => {
			const names = Array.from({ length: 5 }, (_name, index) => `p${index}`);
			const values = Object.fromEntries(names.map((name) => [name, 'v'.repeat(16_000)]));
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, {}, { id: 'a', name: 'A' }), node(2, {}, { id: 'b', name: 'B' })),
				makeWorkflow(
					node(1, values, { id: 'a', name: 'A' }),
					node(1, values, { id: 'b', name: 'B' }),
				),
				versions(
					names.map((name) => text(name)),
					[],
				),
			);

			expect(
				result.nodeVersionChanges?.map(({ outcomes, outcomesOmitted }) => [
					outcomes.length,
					outcomesOmitted,
				]),
			).toStrictEqual([
				[5, undefined],
				[2, 3],
			]);
		});

		it('counts a written value against the total scan limit', () => {
			const names = Array.from({ length: 10 }, (_name, index) => `p${index}`);
			const values = (letter: string) =>
				Object.fromEntries(names.map((name) => [name, letter.repeat(16_000)]));
			const result = collectNodeVersionChanges(
				makeWorkflow(node(2, values('w'))),
				makeWorkflow(node(1, values('v'))),
				versions(
					names.map((name) => text(name)),
					names.map((name) => numeric(name)),
				),
			);

			expect(result.nodeVersionChanges?.[0].outcomes).toHaveLength(4);
			expect(result.nodeVersionChanges?.[0].outcomesOmitted).toBe(6);
		});

		it('drops the text after the scan limit', () => {
			expect(
				upgrade(versions([text('note')], []), { note: `Bearer ${'a'.repeat(15_993)} tail` })?.[0]
					.oldValue,
			).toBe('[REDACTED]');
		});
	});
});
