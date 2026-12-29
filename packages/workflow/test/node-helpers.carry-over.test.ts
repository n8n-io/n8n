import has from 'lodash/has';

import type {
	IConnections,
	INode,
	INodeCredentials,
	INodeParameters,
	INodeProperties,
	INodeTypeDescription,
} from '../src/interfaces';
import {
	carryOverNodeParameters,
	collectPasswordNames,
	getUnfitNodeConnections,
} from '../src/node-helpers';
import {
	desc,
	httpRequestV1,
	httpRequestV3,
	kafkaV1,
	kafkaV2,
	switchV1,
	switchV3,
	ifV1,
	ifV2,
} from './fixtures/node-version-descriptions';

const node = (
	typeVersion: number,
	parameters: INodeParameters,
	credentials?: INodeCredentials,
): INode => ({
	id: '1',
	name: 'Node',
	type: 'test',
	typeVersion,
	position: [0, 0],
	parameters,
	...(credentials ? { credentials } : {}),
});

/** Runs the helper and checks that `parameters` holds no value that `setAside` lists. */
const carry = (...args: Parameters<typeof carryOverNodeParameters>) => {
	const result = carryOverNodeParameters(...args);
	for (const { path } of result.setAside) {
		expect(has(result.parameters, path)).toBe(false);
	}
	return result;
};

const names = (result: ReturnType<typeof carryOverNodeParameters>) =>
	result.setAside.map(({ name }) => name);

const operation = (resource: string, values: string[]): INodeProperties => ({
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	displayOptions: { show: { resource: [resource] } },
	options: values.map((value) => ({ name: value, value })),
	default: values[0],
});

describe('carryOverNodeParameters', () => {
	describe('HTTP Request 1 to 3', () => {
		it('should set aside renamed, removed and moved values and keep the others', () => {
			const result = carry(
				node(1, {
					requestMethod: 'POST',
					authentication: 'basicAuth',
					url: 'https://example.com',
					options: { batchSize: 10, timeout: 5000 },
				}),
				httpRequestV1,
				httpRequestV3,
				3,
			);

			expect(result).toEqual({
				parameters: { url: 'https://example.com', options: { timeout: 5000 } },
				setAside: [
					{
						name: 'requestMethod',
						path: ['requestMethod'],
						displayName: 'Request Method',
						value: 'POST',
					},
					{
						name: 'authentication',
						path: ['authentication'],
						displayName: 'Authentication',
						value: 'basicAuth',
					},
					{
						name: 'options.batchSize',
						path: ['options', 'batchSize'],
						displayName: 'Options > Batch Size',
						value: 10,
					},
				],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});

		it('should report a required parameter that is empty', () => {
			const result = carry(node(1, { requestMethod: 'POST' }), httpRequestV1, httpRequestV3, 3);

			expect(result.issues).toEqual({ parameters: { url: ['Parameter "URL" is required.'] } });
		});
	});

	describe('Kafka 1 to 2', () => {
		it('should set aside a boolean on a parameter that is now an options list', () => {
			const result = carry(
				node(1, { topic: 'orders', options: { compression: true, acks: true } }),
				kafkaV1,
				kafkaV2,
				2,
			);

			expect(result).toEqual({
				parameters: { topic: 'orders', options: { acks: true } },
				setAside: [
					{
						name: 'options.compression',
						path: ['options', 'compression'],
						displayName: 'Options > Compression',
						value: true,
					},
				],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});
	});

	describe('Switch 1 to 3', () => {
		it('should set aside the rules mode values when mode is at its default', () => {
			const rules = [{ operation: 'contains', value2: 'x', output: 1 }];
			const result = carry(
				node(1, {
					dataType: 'string',
					value1: '={{ $json.a }}',
					rules: { rules },
					fallbackOutput: 3,
				}),
				switchV1,
				switchV3,
				3,
			);

			expect(result).toEqual({
				parameters: {},
				setAside: [
					{ name: 'dataType', path: ['dataType'], displayName: 'Data Type', value: 'string' },
					{ name: 'value1', path: ['value1'], displayName: 'Value 1', value: '={{ $json.a }}' },
					{
						name: 'rules.rules',
						path: ['rules', 'rules'],
						displayName: 'Routing Rules > Strings',
						value: rules,
					},
					{
						name: 'fallbackOutput',
						path: ['fallbackOutput'],
						displayName: 'Fallback Output',
						value: 3,
					},
				],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});

		it('should keep the expression mode values', () => {
			const result = carry(node(1, { mode: 'expression', output: 2 }), switchV1, switchV3, 3.2);

			expect(result).toEqual({
				parameters: { mode: 'expression', output: 2 },
				setAside: [],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});

		it('should list the changed default of an untouched parameter', () => {
			const result = carry(node(1, { mode: 'expression' }), switchV1, switchV3, 3.2);

			expect(result).toEqual({
				parameters: { mode: 'expression' },
				setAside: [],
				changedDefaults: [
					{ name: 'output', displayName: 'Output Index', oldDefault: 0, newDefault: '={{}}' },
				],
				issues: null,
				droppedCredentials: [],
			});
		});
	});

	describe('same-name option that the target does not offer', () => {
		const resource = (values: string[]): INodeProperties => ({
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			options: values.map((value) => ({ name: value, value })),
			default: 'folder',
		});
		const current = desc(1, [
			resource(['file', 'folder']),
			operation('file', ['upload', 'delete']),
			operation('folder', ['create', 'delete']),
		]);
		const target = desc(2, [
			resource(['folder', 'drive']),
			operation('folder', ['create', 'delete']),
			operation('drive', ['list']),
		]);

		it('should check the operation against the definition for the default resource', () => {
			const result = carry(node(1, { resource: 'file', operation: 'upload' }), current, target, 2);

			expect(result).toEqual({
				parameters: {},
				setAside: [
					{ name: 'resource', path: ['resource'], displayName: 'Resource', value: 'file' },
					{ name: 'operation', path: ['operation'], displayName: 'Operation', value: 'upload' },
				],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});

		it('should set aside an operation that was chosen for a removed resource', () => {
			const result = carry(node(1, { resource: 'file', operation: 'delete' }), current, target, 2);

			expect(result).toEqual({
				parameters: {},
				setAside: [
					{ name: 'resource', path: ['resource'], displayName: 'Resource', value: 'file' },
					{ name: 'operation', path: ['operation'], displayName: 'Operation', value: 'delete' },
				],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});
	});

	describe('If 1 to 2', () => {
		it('should set aside the conditions as one value', () => {
			const conditions = { string: [{ value1: '={{ $json.a }}', value2: 'x' }] };
			const result = carry(node(1, { conditions, combineOperation: 'any' }), ifV1, ifV2, 2.2);

			expect(result).toEqual({
				parameters: {},
				setAside: [
					{
						name: 'conditions',
						path: ['conditions'],
						displayName: 'Conditions',
						value: conditions,
					},
					{
						name: 'combineOperation',
						path: ['combineOperation'],
						displayName: 'Combine',
						value: 'any',
					},
				],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});
	});

	describe('structured types, same type in the two versions', () => {
		const type = desc(1, [
			{ displayName: 'Filter', name: 'filter', type: 'filter', default: {} },
			{
				displayName: 'Assignments',
				name: 'assignments',
				type: 'assignmentCollection',
				default: {},
			},
			{
				displayName: 'Columns',
				name: 'columns',
				type: 'resourceMapper',
				default: { mappingMode: 'defineBelow', value: null },
			},
		]);

		it('should keep a filter value that has no combinator', () => {
			const filter = { conditions: [] };
			const result = carry(node(1, { filter }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters.filter).toMatchObject(filter);
		});

		it('should keep an expression on a filter parameter', () => {
			const result = carry(node(1, { filter: '={{ $json.filter }}' }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ filter: '={{ $json.filter }}' });
		});

		it('should keep an assignment that has no id', () => {
			const assignments = { assignments: [{ name: 'a', value: 1, type: 'number' }] };
			const result = carry(node(1, { assignments }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ assignments });
		});

		it('should set aside an assignmentCollection value with an entry that is not a record', () => {
			const assignments = { assignments: [null] };
			const result = carry(node(1, { assignments }), type, type, 1);

			expect(names(result)).toEqual(['assignments']);
		});

		it('should set aside a string on a resourceMapper parameter', () => {
			const result = carry(node(1, { columns: 'id' }), type, type, 1);

			expect(result.setAside).toEqual([
				{ name: 'columns', path: ['columns'], displayName: 'Columns', value: 'id' },
			]);
		});

		it('should set aside a record without assignments on an assignmentCollection parameter', () => {
			const result = carry(node(1, { assignments: { values: [] } }), type, type, 1);

			expect(result.setAside).toEqual([
				{
					name: 'assignments',
					path: ['assignments'],
					displayName: 'Assignments',
					value: { values: [] },
				},
			]);
		});
	});

	describe('expression on a target noDataExpression parameter', () => {
		const properties = (noDataExpression: boolean): INodeProperties[] => [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression,
				options: [
					{ name: 'File', value: 'file' },
					{ name: 'Folder', value: 'folder' },
				],
				default: 'file',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				displayOptions: { show: { resource: ['file'] } },
				options: [
					{ name: 'Upload', value: 'upload' },
					{ name: 'Delete', value: 'delete' },
				],
				default: 'upload',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				displayOptions: { show: { resource: ['folder'] } },
				options: [{ name: 'Create', value: 'create' }],
				default: 'create',
			},
			{ displayName: 'Name', name: 'name', type: 'string', noDataExpression, default: '' },
			{
				displayName: 'Options',
				name: 'opts',
				type: 'collection',
				default: {},
				options: [
					{ displayName: 'Inner', name: 'inner', type: 'string', noDataExpression, default: '' },
				],
			},
		];
		const strict = desc(1, properties(true));
		const loose = desc(1, properties(false));

		it('should set aside an expression on an options parameter', () => {
			const result = carry(node(1, { resource: '={{ $json.r }}' }), loose, strict, 1);

			expect(result.setAside).toEqual([
				{ name: 'resource', path: ['resource'], displayName: 'Resource', value: '={{ $json.r }}' },
			]);
			expect(result.parameters).toEqual({});
		});

		it('should set aside an expression on a string parameter one time', () => {
			const result = carry(node(1, { name: '={{ $json.n }}' }), loose, strict, 1);

			expect(result.setAside).toEqual([
				{ name: 'name', path: ['name'], displayName: 'Name', value: '={{ $json.n }}' },
			]);
			expect(result.parameters).toEqual({});
		});

		it('should set aside an expression on a collection child', () => {
			const result = carry(node(1, { opts: { inner: '={{ 1 }}' } }), loose, strict, 1);

			expect(result.setAside).toEqual([
				{
					name: 'opts.inner',
					path: ['opts', 'inner'],
					displayName: 'Options > Inner',
					value: '={{ 1 }}',
				},
			]);
		});

		it('should keep a lone $fromAI placeholder', () => {
			const result = carry(node(1, { name: "={{ $fromAI('x') }}" }), loose, strict, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ name: "={{ $fromAI('x') }}" });
		});

		it('should set aside a list with an expression entry', () => {
			const tags = (noDataExpression: boolean) =>
				desc(1, [
					{
						displayName: 'Tags',
						name: 'tags',
						type: 'string',
						typeOptions: { multipleValues: true },
						noDataExpression,
						default: [],
					},
				]);
			const value = ['literal', '={{ $json.value }}'];

			expect(names(carry(node(1, { tags: value }), tags(false), tags(true), 1))).toEqual(['tags']);
			const kept = carry(node(1, { tags: value }), tags(true), tags(false), 1);
			expect(kept.setAside).toEqual([]);
			expect(kept.parameters).toEqual({ tags: value });
		});

		it('should set aside a dependent value with the expression', () => {
			const result = carry(
				node(1, { resource: '={{ $json.r }}', operation: 'delete' }),
				strict,
				strict,
				1,
			);

			expect(names(result)).toEqual(['resource', 'operation']);
			expect(result.parameters).toEqual({});
		});

		it('should keep all values when the target has no noDataExpression', () => {
			const parameters = {
				resource: '={{ $json.r }}',
				operation: 'delete',
				name: '={{ $json.n }}',
				opts: { inner: '={{ 1 }}' },
			};
			const result = carry(node(1, parameters), strict, loose, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual(parameters);
		});
	});

	describe('small cases', () => {
		// A regression shows as a test that does not end.
		it('should end when an options parameter has an empty default', () => {
			const type = desc(1, [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [{ name: 'Get', value: 'get' }],
					default: '',
				},
			]);

			expect(carry(node(1, {}), type, type, 1)).toEqual({
				parameters: {},
				setAside: [],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});

		it('should keep an expression on an options parameter', () => {
			const type = desc(1, [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [{ name: 'Get', value: 'get' }],
					default: 'get',
				},
			]);
			const result = carry(node(1, { operation: '={{ $json.op }}' }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ operation: '={{ $json.op }}' });
		});

		it('should keep the value of a loadOptionsMethod parameter', () => {
			const type = desc(1, [
				{
					displayName: 'Channel',
					name: 'channel',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getChannels' },
					default: '',
				},
			]);
			const result = carry(node(1, { channel: 'C123' }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ channel: 'C123' });
		});

		it('should set aside a multiOptions value when one entry is not offered', () => {
			const events = (values: string[]): INodeProperties => ({
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				options: values.map((value) => ({ name: value, value })),
				default: [],
			});
			const result = carry(
				node(1, { events: ['created', 'archived'] }),
				desc(1, [events(['created', 'archived'])]),
				desc(2, [events(['created'])]),
				2,
			);

			expect(result.setAside).toEqual([
				{ name: 'events', path: ['events'], displayName: 'Events', value: ['created', 'archived'] },
			]);
			expect(result.parameters).toEqual({});
		});

		it('should set aside one field of a fixedCollection item and keep the others', () => {
			const fc = (kinds: string[]): INodeProperties => ({
				displayName: 'Fields',
				name: 'fc',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				options: [
					{
						name: 'values',
						displayName: 'Values',
						values: [
							{ displayName: 'Label', name: 'label', type: 'string', default: '' },
							{
								displayName: 'Kind',
								name: 'kind',
								type: 'options',
								options: kinds.map((value) => ({ name: value, value })),
								default: 'text',
							},
						],
					},
				],
			});
			const result = carry(
				node(1, { fc: { values: [{ label: 'a', kind: 'legacy' }] } }),
				desc(1, [fc(['text', 'legacy'])]),
				desc(2, [fc(['text'])]),
				2,
			);

			expect(result.setAside).toEqual([
				{
					name: 'fc.values[0].kind',
					path: ['fc', 'values', 0, 'kind'],
					displayName: 'Fields > Values 1 > Kind',
					value: 'legacy',
				},
			]);
			expect(result.parameters).toEqual({ fc: { values: [{ label: 'a' }] } });
		});

		it('should return the issues of a disabled node', () => {
			const result = carry({ ...node(1, {}), disabled: true }, httpRequestV1, httpRequestV3, 3);

			expect(result.issues).toEqual({ parameters: { url: ['Parameter "URL" is required.'] } });
		});

		it('should not change the node or share values with it', () => {
			const input = node(1, { conditions: { string: [{ value1: 'a', value2: 'x' }] } });
			const snapshot = structuredClone(input);

			const result = carry(input, ifV1, ifV2, 2.2);

			expect(input).toEqual(snapshot);
			expect(names(result)).toEqual(['conditions']);
			const setAsideConditions = result.setAside[0].value as INodeParameters;
			setAsideConditions.string = [];
			expect(input).toEqual(snapshot);
		});
	});

	describe('single-value fixedCollection with an empty value', () => {
		it('should remove unknown and hidden siblings from the parameters', () => {
			const target = desc(2, [
				{ displayName: 'URL', name: 'url', type: 'string', default: '' },
				{
					displayName: 'Send Body',
					name: 'sendBody',
					type: 'boolean',
					default: false,
				},
				{
					displayName: 'Body',
					name: 'body',
					type: 'string',
					displayOptions: { show: { sendBody: [true] } },
					default: '',
				},
				{
					displayName: 'Batching',
					name: 'fc',
					type: 'fixedCollection',
					typeOptions: { multipleValues: false },
					default: { batch: {} },
					options: [
						{
							displayName: 'Batching',
							name: 'batch',
							values: [
								{ displayName: 'Batch Size', name: 'batchSize', type: 'number', default: 50 },
							],
						},
					],
				},
			]);
			const result = carry(
				node(1, { url: 'https://example.com', requestMethod: 'POST', body: 'hidden', fc: {} }),
				httpRequestV1,
				target,
				2,
			);

			expect(names(result)).toEqual(['requestMethod', 'body']);
			expect(result.parameters).toEqual({ url: 'https://example.com', fc: {} });
		});
	});

	describe('more than one displayed definition', () => {
		const type = desc(1, [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				options: [
					{ name: 'File', value: 'file' },
					{ name: 'Folder', value: 'folder' },
				],
				default: 'file',
			},
			operation('file', ['upload']),
			operation('folder', ['create', 'delete']),
		]);

		it('should keep a value that one of the definitions offers', () => {
			const parameters = { resource: '={{ $json.r }}', operation: 'delete' };
			const result = carry(node(1, parameters), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual(parameters);
		});

		it('should set aside a value that no definition offers', () => {
			const result = carry(
				node(1, { resource: '={{ $json.r }}', operation: 'gone' }),
				type,
				type,
				1,
			);

			expect(result.setAside).toEqual([
				{ name: 'operation', path: ['operation'], displayName: 'Operation', value: 'gone' },
			]);
			expect(result.parameters).toEqual({ resource: '={{ $json.r }}' });
		});
	});

	describe('saved key that contains a dot', () => {
		it('should not mix up the key with a nested path', () => {
			const type = desc(1, [
				{
					displayName: 'Options',
					name: 'options',
					type: 'collection',
					default: {},
					options: [
						{ displayName: 'Verify TLS', name: 'verifyTls', type: 'boolean', default: false },
						{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 10 },
					],
				},
				{
					displayName: 'Fields',
					name: 'fc',
					type: 'fixedCollection',
					typeOptions: { multipleValues: true },
					default: {},
					options: [
						{
							name: 'group',
							displayName: 'Group',
							values: [{ displayName: 'A', name: 'a', type: 'number', default: 0 }],
						},
					],
				},
			]);

			// No shared `has` check: a dotted `name` is also a valid nested path.
			const result = carryOverNodeParameters(
				node(1, {
					'options.verifyTls': 'junk',
					options: { verifyTls: true, timeout: 5 },
					'fc.group[0].a': 'junk',
					fc: { group: [{ a: 7 }] },
				}),
				type,
				type,
				1,
			);

			expect(result.parameters).toEqual({
				options: { verifyTls: true, timeout: 5 },
				fc: { group: [{ a: 7 }] },
			});
			expect(result.setAside).toEqual([
				{
					name: 'options.verifyTls',
					path: ['options.verifyTls'],
					displayName: 'options.verifyTls',
					value: 'junk',
				},
				{
					name: 'fc.group[0].a',
					path: ['fc.group[0].a'],
					displayName: 'fc.group[0].a',
					value: 'junk',
				},
			]);
		});
	});

	describe('fixedCollection group with the wrong shape', () => {
		const fc = (multipleValues: boolean): INodeProperties => ({
			displayName: 'Fields',
			name: 'fc',
			type: 'fixedCollection',
			typeOptions: { multipleValues },
			default: {},
			options: [
				{
					name: 'group',
					displayName: 'Group',
					values: [{ displayName: 'A', name: 'a', type: 'number', default: 0 }],
				},
			],
		});
		const multiple = desc(1, [fc(true)]);
		const single = desc(1, [fc(false)]);
		const nested = desc(1, [
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [fc(true)],
			},
		]);

		it('should set aside a record on a group that takes multiple values', () => {
			const result = carry(node(1, { fc: { group: { a: 1 } } }), multiple, multiple, 1);

			expect(result.setAside).toEqual([
				{ name: 'fc.group', path: ['fc', 'group'], displayName: 'Fields > Group', value: { a: 1 } },
			]);
			expect(result.parameters).toEqual({});
		});

		it('should set aside an array on a group that takes one value', () => {
			const result = carry(node(1, { fc: { group: [{ a: 1 }] } }), multiple, single, 1);

			expect(result.setAside).toEqual([
				{
					name: 'fc.group',
					path: ['fc', 'group'],
					displayName: 'Fields > Group',
					value: [{ a: 1 }],
				},
			]);
			expect(result.parameters).toEqual({ fc: {} });
		});

		it.each([null, 'abc', 5])('should set aside the group value %j', (group) => {
			const result = carry(node(1, { fc: { group } }), multiple, multiple, 1);

			expect(result.setAside).toEqual([
				{ name: 'fc.group', path: ['fc', 'group'], displayName: 'Fields > Group', value: group },
			]);
			expect(result.parameters).toEqual({});
		});

		it('should set aside a wrong group value in a nested fixedCollection', () => {
			const result = carry(node(1, { options: { fc: { group: null } } }), nested, nested, 1);

			// `getNodeParameters` drops the empty fixedCollection, so the diff stops one level up.
			expect(result.setAside).toEqual([
				{
					name: 'options.fc',
					path: ['options', 'fc'],
					displayName: 'Options > Fields',
					value: { group: null },
				},
			]);
			expect(result.parameters).toEqual({ options: {} });
		});

		it('should set aside a string on a collection and a number on a fixedCollection', () => {
			const type = desc(1, [...nested.properties, fc(true)]);
			const result = carry(node(1, { options: 'abc', fc: 5 }), type, type, 1);

			expect(result.setAside).toEqual([
				{ name: 'options', path: ['options'], displayName: 'Options', value: 'abc' },
				{ name: 'fc', path: ['fc'], displayName: 'Fields', value: 5 },
			]);
			expect(result.parameters).toEqual({});
		});
	});

	describe('target version', () => {
		const current = desc(1, [
			{ displayName: 'Legacy', name: 'legacy', type: 'string', default: '' },
		]);
		const target = desc(
			[2, 2.1],
			[
				{
					displayName: 'Legacy',
					name: 'legacy',
					type: 'string',
					displayOptions: { show: { '@version': [{ _cnd: { lt: 2.1 } }] } },
					default: '',
				},
			],
		);

		it('should keep a value that the target version displays', () => {
			expect(carry(node(1, { legacy: 'x' }), current, target, 2)).toEqual({
				parameters: { legacy: 'x' },
				setAside: [],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});

		it('should set aside a value that the target version hides', () => {
			expect(carry(node(1, { legacy: 'x' }), current, target, 2.1)).toEqual({
				parameters: {},
				setAside: [{ name: 'legacy', path: ['legacy'], displayName: 'Legacy', value: 'x' }],
				changedDefaults: [],
				issues: null,
				droppedCredentials: [],
			});
		});
	});

	describe('structured value with a wrong inner shape', () => {
		const type = desc(1, [
			{ displayName: 'Filter', name: 'f', type: 'filter', default: {} },
			{
				displayName: 'Columns',
				name: 'r',
				type: 'resourceMapper',
				default: { mappingMode: 'defineBelow', value: null },
			},
		]);

		it('should set aside a filter value whose conditions are not an array', () => {
			const f = { conditions: 'x', combinator: 'and' };
			const result = carry(node(1, { f }), type, type, 1);

			expect(result.setAside).toEqual([
				{ name: 'f', path: ['f'], displayName: 'Filter', value: f },
			]);
			expect(result.parameters).toEqual({});
		});

		it.each([[5], [[null]]])(
			'should set aside a resourceMapper value with the schema %j',
			(schema) => {
				const r = { mappingMode: 'defineBelow', value: { a: 1 }, schema, matchingColumns: [] };
				const result = carry(node(1, { r } as unknown as INodeParameters), type, type, 1);

				expect(result.setAside).toEqual([
					{ name: 'r', path: ['r'], displayName: 'Columns', value: r },
				]);
				expect(result.parameters).toEqual({});
			},
		);
	});

	describe('collection with multiple values', () => {
		const type = desc(1, [
			{
				displayName: 'Items',
				name: 'items',
				type: 'collection',
				typeOptions: { multipleValues: true },
				default: {},
				options: [{ displayName: 'A', name: 'a', type: 'string', default: '' }],
			},
		]);

		it('should set aside a record', () => {
			const result = carry(node(1, { items: { a: 'x' } }), type, type, 1);

			expect(result.setAside).toEqual([
				{ name: 'items', path: ['items'], displayName: 'Items', value: { a: 'x' } },
			]);
			expect(result.parameters).toEqual({});
		});

		it('should keep an array', () => {
			const result = carry(node(1, { items: [{ a: 'x' }] }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ items: [{ a: 'x' }] });
		});
	});

	describe('changed default', () => {
		const b = (value: boolean): INodeTypeDescription =>
			desc(1, [{ displayName: 'B', name: 'b', type: 'boolean', default: value }]);

		it('should keep a saved value that equals the old default', () => {
			const result = carry(node(1, { b: false }), b(false), b(true), 1);

			expect(result.parameters).toEqual({ b: false });
			expect(result.changedDefaults).toEqual([]);
		});

		it('should list the changed default of an untouched parameter', () => {
			const result = carry(node(1, {}), b(false), b(true), 1);

			expect(result.changedDefaults).toEqual([
				{ name: 'b', displayName: 'B', oldDefault: false, newDefault: true },
			]);
		});
	});

	describe('type change to boolean or number', () => {
		it('should set aside a value of the wrong type', () => {
			const current = desc(1, [
				{
					displayName: 'Flag',
					name: 'flag',
					type: 'options',
					options: [
						{ name: 'On', value: 'on' },
						{ name: 'Off', value: 'off' },
					],
					default: 'off',
				},
				{ displayName: 'N', name: 'n', type: 'string', default: '' },
			]);
			const target = desc(2, [
				{ displayName: 'Flag', name: 'flag', type: 'boolean', default: false },
				{ displayName: 'N', name: 'n', type: 'number', default: 0 },
			]);
			const result = carry(node(1, { flag: 'on', n: '5' }), current, target, 2);

			expect(result.setAside).toEqual([
				{ name: 'flag', path: ['flag'], displayName: 'Flag', value: 'on' },
				{ name: 'n', path: ['n'], displayName: 'N', value: '5' },
			]);
			expect(result.parameters).toEqual({});
		});
	});

	describe('saved key with the name of an inherited property', () => {
		it('should set aside the key as one entry', () => {
			const description = desc(1, [{ displayName: 'S', name: 's', type: 'string', default: '' }]);
			const parameters: INodeParameters = JSON.parse('{"s":"x","__proto__":{}}');
			const result = carry(node(1, parameters), description, description, 1);

			expect(result.parameters).toEqual({ s: 'x' });
			expect(result.setAside).toEqual([
				{ name: '__proto__', path: ['__proto__'], displayName: '__proto__', value: {} },
			]);
		});
	});

	describe('value with the wrong shape for the target type', () => {
		const locator: INodeProperties = {
			displayName: 'Channel',
			name: 'channel',
			type: 'resourceLocator',
			default: { mode: 'list', value: '' },
			modes: [
				{ displayName: 'From List', name: 'list', type: 'list' },
				{ displayName: 'ID', name: 'id', type: 'string' },
			],
		};
		const text: INodeProperties = {
			displayName: 'Channel',
			name: 'channel',
			type: 'string',
			default: '',
		};

		it('should set aside a string on a resourceLocator parameter', () => {
			const result = carry(node(1, { channel: 'C1' }), desc(1, [text]), desc(2, [locator]), 2);

			expect(names(result)).toEqual(['channel']);
			expect(result.parameters).toEqual({});
		});

		it('should set aside a resourceLocator value with a mode that the target does not have', () => {
			const type = desc(1, [locator]);
			const value = { __rl: true, mode: 'url', value: 'https://example.com' };
			const result = carry(node(1, { channel: value }), type, type, 1);

			expect(names(result)).toEqual(['channel']);
		});

		it('should keep a resourceLocator value with a mode that the target has', () => {
			const type = desc(1, [locator]);
			const value = { __rl: true, mode: 'id', value: 'C1' };
			const result = carry(node(1, { channel: value }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ channel: value });
		});

		it('should set aside a resourceLocator value on a string parameter', () => {
			const value = { __rl: true, mode: 'id', value: 'C1' };
			const result = carry(node(1, { channel: value }), desc(1, [locator]), desc(2, [text]), 2);

			expect(names(result)).toEqual(['channel']);
		});

		it('should keep a number on a string parameter', () => {
			const type = desc(1, [text]);
			const result = carry(node(1, { channel: 5 }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ channel: 5 });
		});
	});

	describe('options list', () => {
		it('should keep a value that is not in the list when the parameter allows arbitrary values', () => {
			const type = desc(1, [
				{
					displayName: 'Model',
					name: 'model',
					type: 'options',
					allowArbitraryValues: true,
					options: [{ name: 'A', value: 'a' }],
					default: 'a',
				},
			]);
			const result = carry(node(1, { model: 'custom' }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ model: 'custom' });
		});

		it('should set aside an option that the target version hides', () => {
			const type = desc(
				[1, 2],
				[
					{
						displayName: 'Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'New', value: 'new' },
							{ name: 'Old', value: 'old', displayOptions: { show: { '@version': [1] } } },
						],
						default: 'new',
					},
				],
			);
			const result = carry(node(1, { mode: 'old' }), type, type, 2);

			expect(names(result)).toEqual(['mode']);
		});

		it('should check a parameter that a hidden parameter displays', () => {
			const type = desc(1, [
				{
					displayName: 'A',
					name: 'a',
					type: 'hidden',
					default: 'a',
					displayOptions: { show: { '@version': [99] } },
				},
				{
					displayName: 'B',
					name: 'b',
					type: 'options',
					options: [{ name: 'Kept', value: 'kept' }],
					default: 'kept',
					displayOptions: { show: { a: ['a'] } },
				},
			]);
			const result = carry(node(1, { b: 'gone' }), type, type, 1);

			expect(names(result)).toEqual(['b']);
		});
	});

	describe('resourceMapper value without a schema', () => {
		it('should keep the value', () => {
			const type = desc(1, [
				{
					displayName: 'Fields',
					name: 'fields',
					type: 'resourceMapper',
					default: { mappingMode: 'defineBelow', value: null },
				},
			]);
			const value = { mappingMode: 'autoMapInputData', value: null };
			const result = carry(node(1, { fields: value }), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual({ fields: value });
		});
	});

	describe('item of a collection with multiple values', () => {
		it('should set aside the fields that the target does not accept', () => {
			const type = desc(1, [
				{
					displayName: 'Items',
					name: 'items',
					type: 'collection',
					typeOptions: { multipleValues: true },
					default: [],
					options: [
						{
							displayName: 'Kind',
							name: 'k',
							type: 'options',
							options: [{ name: 'New', value: 'new' }],
							default: 'new',
						},
						{ displayName: 'Label', name: 'label', type: 'string', default: '' },
					],
				},
			]);
			const result = carry(
				node(1, { items: [{ k: 'legacy', junk: 1, label: 'x' }] }),
				type,
				type,
				1,
			);

			expect(result.setAside).toEqual([
				{
					name: 'items[0].k',
					path: ['items', 0, 'k'],
					displayName: 'Items 1 > Kind',
					value: 'legacy',
				},
				{
					name: 'items[0].junk',
					path: ['items', 0, 'junk'],
					displayName: 'Items 1 > junk',
					value: 1,
				},
			]);
			expect(result.parameters).toEqual({ items: [{ label: 'x' }] });
		});
	});

	describe('label of a set-aside nested value', () => {
		const labels = (result: ReturnType<typeof carryOverNodeParameters>) =>
			result.setAside.map(({ displayName }) => displayName);
		/** The current version offers `legacy`, the target version does not. */
		const leaf = (
			displayName: string,
			name: string,
			version: number,
			displayOptions?: INodeProperties['displayOptions'],
		): INodeProperties => ({
			displayName,
			name,
			type: 'options',
			options: (version === 1 ? ['ok', 'legacy'] : ['ok']).map((value) => ({ name: value, value })),
			default: 'ok',
			displayOptions,
		});
		const fixedCollection = (
			displayName: string,
			name: string,
			options: INodeProperties['options'],
			displayOptions?: INodeProperties['displayOptions'],
		): INodeProperties => ({
			displayName,
			name,
			type: 'fixedCollection',
			typeOptions: { multipleValues: true },
			default: {},
			options,
			displayOptions,
		});

		it('should add the item number and the label of each level', () => {
			const type = (version: number) =>
				desc(version, [
					fixedCollection('Headers', 'headers', [
						{
							displayName: 'Header',
							name: 'header',
							values: [
								leaf('Name', 'name', version),
								{
									displayName: 'Extra',
									name: 'extra',
									type: 'collection',
									default: {},
									options: [leaf('Flag', 'flag', version)],
								},
							],
						},
					]),
				]);
			const result = carry(
				node(1, {
					headers: { header: [{ name: 'ok', extra: { flag: 'legacy' } }, { name: 'legacy' }] },
				}),
				type(1),
				type(2),
				2,
			);

			expect(labels(result)).toEqual([
				'Headers > Header 1 > Extra > Flag',
				'Headers > Header 2 > Name',
			]);
		});

		describe('two definitions with the same name', () => {
			const mode: INodeProperties = {
				displayName: 'Mode',
				name: 'mode',
				type: 'string',
				default: 'b',
			};
			const type: INodeProperties = {
				displayName: 'Type',
				name: 'type',
				type: 'options',
				options: [
					{ name: 'Text', value: 'text' },
					{ name: 'File', value: 'file' },
				],
				default: 'text',
			};
			const current = desc(1, [
				mode,
				fixedCollection(
					'Body Parameters',
					'body',
					[{ displayName: 'Parameter', name: 'parameters', values: [leaf('Name', 'name', 1)] }],
					{ show: { mode: ['a'] } },
				),
				fixedCollection(
					'Body Fields',
					'body',
					[
						{
							displayName: 'Field',
							name: 'parameters',
							values: [
								leaf('Key', 'name', 1),
								type,
								leaf('Input Data Field Name', 'file', 1, { show: { type: ['file'] } }),
							],
						},
					],
					{ show: { mode: ['b'] } },
				),
			]);
			const target = desc(2, [
				mode,
				fixedCollection('Body', 'body', [
					{
						displayName: 'Parameter',
						name: 'parameters',
						values: [leaf('Name', 'name', 2), type, leaf('File', 'file', 2)],
					},
				]),
			]);

			it.each([
				[{}, 'Body Fields > Field 1 > Key'],
				[{ mode: 'c' }, 'Body Parameters > Parameter 1 > Name'],
			])('should use the displayed definition, or the first one, for %j', (saved, label) => {
				const result = carry(
					node(1, { ...saved, body: { parameters: [{ name: 'legacy' }] } }),
					current,
					target,
					2,
				);

				expect(labels(result)).toEqual([label]);
			});

			it('should find a field that only the displayed definition has', () => {
				const result = carry(
					node(1, { body: { parameters: [{ type: 'file', file: 'legacy' }] } }),
					current,
					target,
					2,
				);

				expect(labels(result)).toEqual(['Body Fields > Field 1 > Input Data Field Name']);
			});
		});

		it('should check a field against the values of its own item', () => {
			const type = (version: number) =>
				desc(version, [
					fixedCollection('Fields', 'fields', [
						{
							displayName: 'Values',
							name: 'values',
							values: [
								{
									displayName: 'Type',
									name: 'type',
									type: 'options',
									options: [
										{ name: 'A', value: 'a' },
										{ name: 'B', value: 'b' },
									],
									default: 'a',
								},
								leaf('Text', 'value', version, { show: { type: ['a'] } }),
								leaf('File Value', 'value', version, { show: { type: ['b'] } }),
							],
						},
					]),
				]);
			const result = carry(
				node(1, {
					fields: {
						values: [
							{ type: 'a', value: 'legacy' },
							{ type: 'b', value: 'legacy' },
						],
					},
				}),
				type(1),
				type(2),
				2,
			);

			expect(labels(result)).toEqual([
				'Fields > Values 1 > Text',
				'Fields > Values 2 > File Value',
			]);
		});

		it('should check a condition on a top-level parameter against the top-level values', () => {
			const type = (version: number) =>
				desc(version, [
					{ displayName: 'Mode', name: 'mode', type: 'string', default: 'a' },
					{
						displayName: 'Options',
						name: 'options',
						type: 'collection',
						default: {},
						options: [
							leaf('First', 'value', version, { show: { '/mode': ['a'] } }),
							leaf('Second', 'value', version, { show: { '/mode': ['b'] } }),
						],
					},
				]);
			const result = carry(
				node(1, { mode: 'b', options: { value: 'legacy' } }),
				type(1),
				type(2),
				2,
			);

			expect(labels(result)).toEqual(['Options > Second']);
		});

		it('should not take a label from, or throw on, a dropdown option with the name of the key', () => {
			const current = desc(1, [
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					options: [{ name: 'Value', value: 'v' }],
					default: 'v',
				},
			]);
			const target = desc(2, [
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'collection',
					default: {},
					options: [{ displayName: 'Keep', name: 'keep', type: 'string', default: '' }],
				},
			]);
			const result = carry(node(1, { mode: { Value: 'legacy' } }), current, target, 2);

			expect(labels(result)).toEqual(['Mode > Value']);
		});

		describe('property without a usable display name', () => {
			const type = (version: number, label: object) =>
				desc(version, [
					{
						displayName: 'Options',
						name: 'options',
						type: 'collection',
						default: {},
						options: [
							{
								...label,
								name: 'inner',
								type: 'options',
								options: leaf('', 'inner', version).options,
								default: 'ok',
							} as INodeProperties,
						],
					},
				]);
			const carryInner = (label: object) =>
				carry(node(1, { options: { inner: 'legacy' } }), type(1, label), type(2, label), 2);

			it('should show the internal name when the display name is left out', () => {
				expect(labels(carryInner({}))).toEqual(['Options > inner']);
			});

			it.each([undefined, null, 42, { a: 1 }, '', '  '])(
				'should show the internal name for a display name of %j',
				(displayName) => {
					expect(labels(carryInner({ displayName }))).toEqual(['Options > inner']);
				},
			);
		});

		it('should put a line break on one line and keep a key that contains a dot', () => {
			const type = desc(1, [
				{
					displayName: ' Items\n List ',
					name: 'items',
					type: 'collection',
					typeOptions: { multipleValues: true },
					default: [],
					options: [{ displayName: 'Label', name: 'label', type: 'string', default: '' }],
				},
			]);
			// No shared `has` check: a dotted key is also a valid nested path.
			const result = carryOverNodeParameters(
				node(1, { items: [{ 'ju\nnk': 1, 'a.b': 2, label: 'x' }] }),
				type,
				type,
				1,
			);

			expect(labels(result)).toEqual(['Items List 1 > ju nk', 'Items List 1 > a.b']);
		});

		it('should not add an item number to a group that takes one value', () => {
			const type = desc(1, [
				{
					displayName: 'Fields',
					name: 'fc',
					type: 'fixedCollection',
					default: {},
					options: [
						{
							displayName: 'Group',
							name: 'group',
							values: [{ displayName: 'A', name: 'a', type: 'number', default: 0 }],
						},
					],
				},
			]);
			const result = carry(node(1, { fc: { group: { a: 'x' } } }), type, type, 1);

			expect(labels(result)).toEqual(['Fields > Group > A']);
		});

		it('should show the group of two fields with the same label', () => {
			const type = (version: number) =>
				desc(version, [
					fixedCollection('Conditions', 'conditions', [
						{ displayName: 'String', name: 'string', values: [leaf('Value 1', 'value1', version)] },
						{ displayName: 'Number', name: 'number', values: [leaf('Value 1', 'value1', version)] },
					]),
				]);
			const result = carry(
				node(1, {
					conditions: { string: [{ value1: 'legacy' }], number: [{ value1: 'legacy' }] },
				}),
				type(1),
				type(2),
				2,
			);

			expect(labels(result)).toEqual([
				'Conditions > String 1 > Value 1',
				'Conditions > Number 1 > Value 1',
			]);
		});

		it('should show the internal name of two fields that would get the same label', () => {
			const type = (version: number) =>
				desc(version, [
					{
						displayName: 'Options',
						name: 'options',
						type: 'collection',
						default: {},
						options: [
							leaf('Start Date', 'from_date', version),
							leaf('Start Date', 'end_date', version),
							leaf('Other', 'other', version),
						],
					},
				]);
			const result = carry(
				node(1, { options: { from_date: 'legacy', end_date: 'legacy', other: 'legacy' } }),
				type(1),
				type(2),
				2,
			);

			expect(labels(result)).toEqual(['options.from_date', 'options.end_date', 'Options > Other']);
		});

		it('should keep the label of two top-level values with the same label', () => {
			const type = (version: number) =>
				desc(version, [
					{ displayName: 'Mode', name: 'mode', type: 'string', default: 'a' },
					leaf('Value', 'first', version),
					leaf('Value', 'second', version, { show: { mode: ['b'] } }),
				]);
			const result = carry(node(1, { first: 'legacy', second: 'legacy' }), type(1), type(2), 2);

			expect(labels(result)).toEqual(['Value', 'Value']);
		});

		it('should use the saved values of a hidden parent to find the definition', () => {
			const type = (version: number) =>
				desc(version, [
					{ displayName: 'Mode', name: 'mode', type: 'string', default: 'b' },
					fixedCollection(
						'Fields',
						'fields',
						[
							{
								displayName: 'Values',
								name: 'values',
								values: [
									{ displayName: 'Type', name: 'type', type: 'string', default: 'a' },
									leaf('Text', 'value', version, { show: { type: ['a'] } }),
									leaf('File Value', 'value', version, { hide: { type: ['a'] } }),
								],
							},
						],
						version === 1 ? { show: { mode: ['a'] } } : undefined,
					),
				]);
			const result = carry(
				node(1, { fields: { values: [{ type: 'a', value: 'legacy' }] } }),
				type(1),
				type(2),
				2,
			);

			expect(labels(result)).toEqual(['Fields > Values 1 > Text']);
		});

		describe('group with an empty label', () => {
			const type = (version: number) =>
				desc(version, [
					fixedCollection('Fields To Sort By', 'sort', [
						{
							displayName: '',
							name: 'sortField',
							values: [leaf('Field Name', 'fieldName', version)],
						},
					]),
				]);

			it('should show the internal name and index of the group', () => {
				const result = carry(
					node(1, { sort: { sortField: [{ fieldName: 'legacy' }] } }),
					type(1),
					type(2),
					2,
				);

				expect(labels(result)).toEqual(['Fields To Sort By > sortField[0] > Field Name']);
			});

			it('should show the internal name of a set-aside group', () => {
				const result = carry(
					node(1, { sort: { sortField: { fieldName: 'ok' } } }),
					type(1),
					type(1),
					1,
				);

				expect(labels(result)).toEqual(['Fields To Sort By > sortField']);
			});
		});

		it('should show the internal names inside a parameter that has no child definitions', () => {
			const current = desc(1, [
				{
					displayName: 'Fields to Set',
					name: 'assignments',
					type: 'assignmentCollection',
					default: {},
				},
			]);
			const target = desc(2, [
				fixedCollection('Fields to Set', 'assignments', [
					{
						displayName: 'Assignment',
						name: 'assignments',
						values: [{ displayName: 'Name', name: 'name', type: 'string', default: '' }],
					},
				]),
			]);
			const result = carry(
				node(1, { assignments: { assignments: [{ name: 'a', value: 'x' }] } }),
				current,
				target,
				2,
			);

			expect(labels(result)).toEqual(['Fields to Set > assignments[0] > value']);
		});
	});

	describe('collection with multiple values and an item that is not a record', () => {
		it('should set aside the list', () => {
			const type = desc(1, [
				{
					displayName: 'Items',
					name: 'items',
					type: 'collection',
					typeOptions: { multipleValues: true },
					default: [],
					options: [{ displayName: 'Label', name: 'label', type: 'string', default: '' }],
				},
			]);
			const items = [{ label: 'x' }, 5] as INodeParameters[];
			const result = carry(node(1, { items }), type, type, 1);

			expect(result.setAside).toEqual([
				{ name: 'items', path: ['items'], displayName: 'Items', value: items },
			]);
		});
	});

	describe('simple parameter with multiple values', () => {
		const type = desc(1, [
			{
				displayName: 'Tags',
				name: 'tags',
				type: 'string',
				typeOptions: { multipleValues: true },
				default: [],
			},
			{
				displayName: 'Limits',
				name: 'limits',
				type: 'number',
				typeOptions: { multipleValues: true },
				default: [],
			},
			{
				displayName: 'Kinds',
				name: 'kinds',
				type: 'options',
				typeOptions: { multipleValues: true },
				options: [
					{ name: 'A', value: 'a' },
					{ name: 'B', value: 'b' },
				],
				default: [],
			},
		]);

		it('should keep a list of valid values', () => {
			const parameters = { tags: ['x', '={{ $json.tag }}'], limits: [1, 2], kinds: ['a', 'b'] };
			const result = carry(node(1, parameters), type, type, 1);

			expect(result.setAside).toEqual([]);
			expect(result.parameters).toEqual(parameters);
		});

		it('should set aside a list with an entry that the target does not accept', () => {
			const result = carry(
				node(1, { tags: ['x'], limits: [1, 'two'], kinds: ['a', 'removed'] }),
				type,
				type,
				1,
			);

			expect(names(result)).toEqual(['limits', 'kinds']);
			expect(result.parameters).toEqual({ tags: ['x'] });
		});

		it('should set aside a value that is not a list', () => {
			const result = carry(node(1, { tags: 'x' }), type, type, 1);

			expect(names(result)).toEqual(['tags']);
		});
	});

	describe('dependent value with a definition that does not depend on the removed value', () => {
		it('should keep the value', () => {
			const limit = (displayOptions?: INodeProperties['displayOptions']): INodeProperties => ({
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				default: 50,
				displayOptions,
			});
			const mode = (values: string[]): INodeProperties => ({
				displayName: 'Mode',
				name: 'mode',
				type: 'options',
				options: values.map((value) => ({ name: value, value })),
				default: 'all',
			});
			const current = desc(1, [mode(['all', 'legacy']), limit()]);
			const target = desc(2, [
				mode(['all', 'some']),
				limit({ show: { mode: ['some'] } }),
				limit({ show: { '@version': [2] } }),
			]);
			const result = carry(node(1, { mode: 'legacy', limit: 10 }), current, target, 2);

			expect(names(result)).toEqual(['mode']);
			expect(result.parameters).toEqual({ limit: 10 });
		});
	});

	describe('result values', () => {
		it('should not share a changed default with the node type description', () => {
			const multi = (value: string): INodeProperties => ({
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				options: [
					{ name: 'A', value: 'a' },
					{ name: 'B', value: 'b' },
				],
				default: [value],
			});
			const target = desc(2, [multi('b')]);
			const result = carry(node(1, {}), desc(1, [multi('a')]), target, 2);

			expect(result.changedDefaults[0].newDefault).toEqual(['b']);
			expect(result.changedDefaults[0].newDefault).not.toBe(target.properties[0].default);
		});
	});

	describe('droppedCredentials', () => {
		const basicAuth = { id: '1', name: 'My Basic Auth' };
		const queryAuth = { id: '2', name: 'My Query Auth' };

		it('should list a credential that the target version does not use', () => {
			const result = carry(
				node(
					1,
					{ authentication: 'basicAuth', url: 'https://example.com' },
					{ httpBasicAuth: basicAuth },
				),
				httpRequestV1,
				httpRequestV3,
				3,
			);

			expect(result.droppedCredentials).toEqual(['httpBasicAuth']);
		});

		it('should not list a credential that the two versions use', () => {
			const credentials = [{ name: 'testApi', required: true }];
			const result = carry(
				node(1, {}, { testApi: { id: '1', name: 'Test' } }),
				desc(1, [], credentials),
				desc(2, [], credentials),
				2,
			);

			expect(result.droppedCredentials).toEqual([]);
		});

		it('should not list a credential that the current version did not use', () => {
			const result = carry(
				node(
					1,
					{ authentication: 'basicAuth', url: 'https://example.com' },
					{ httpBasicAuth: basicAuth, httpQueryAuth: queryAuth },
				),
				httpRequestV1,
				httpRequestV3,
				3,
			);

			expect(result.droppedCredentials).toEqual(['httpBasicAuth']);
		});

		it('should not list a credential that a parameter of the target version selects', () => {
			const result = carry(
				node(
					2,
					{
						url: 'https://example.com',
						authentication: 'genericCredentialType',
						genericAuthType: 'httpBasicAuth',
					},
					{ httpBasicAuth: basicAuth },
				),
				// The current version declares the type with no condition.
				desc(2, [], [{ name: 'httpBasicAuth', required: true }]),
				httpRequestV3,
				3,
			);

			expect(result.droppedCredentials).toEqual([]);
		});

		it('should list a credential when the types of the current version are not known', () => {
			const result = carry(
				node(
					3,
					{
						url: 'https://example.com',
						authentication: 'genericCredentialType',
						genericAuthType: '={{ $json.type }}',
					},
					{ httpBasicAuth: basicAuth },
				),
				httpRequestV3,
				desc(4, []),
				4,
			);

			expect(result.droppedCredentials).toEqual(['httpBasicAuth']);
		});

		it('should list nothing when an expression selects the credential type', () => {
			const result = carry(
				node(
					3,
					{
						url: 'https://example.com',
						authentication: 'genericCredentialType',
						genericAuthType: '={{ $json.type }}',
					},
					{ httpBasicAuth: basicAuth },
				),
				httpRequestV3,
				httpRequestV3,
				4,
			);

			expect(result.droppedCredentials).toEqual([]);
		});
	});
});

describe('getUnfitNodeConnections', () => {
	const main = (name: string, index = 0) => ({ node: name, type: 'main' as const, index });

	it('should return the connections of an output that no longer exists', () => {
		const connections: IConnections = {
			Node: { main: [[main('A')], [main('B')], [], [main('C')]] },
		};

		expect(getUnfitNodeConnections('Node', connections, ['main'], ['main', 'main'])).toEqual([
			[main('Node', 3), main('C')],
		]);
	});

	it('should return the connections of an output that changed to or from the error output', () => {
		const error = { type: 'main' as const, category: 'error' as const };
		const connections: IConnections = {
			Node: { main: [[main('A')], [main('B')], [main('C')]] },
		};

		expect(
			getUnfitNodeConnections('Node', connections, ['main'], ['main', error], undefined, [
				'main',
				'main',
				error,
			]),
		).toEqual([
			[main('Node', 1), main('B')],
			[main('Node', 2), main('C')],
		]);
		expect(
			getUnfitNodeConnections(
				'Node',
				connections,
				['main'],
				['main', 'main', 'main', error],
				undefined,
				['main', 'main', error],
			),
		).toEqual([[main('Node', 2), main('C')]]);
	});

	it('should return nothing when all connections fit', () => {
		const connections: IConnections = {
			Node: { main: [[main('A')], [main('B')]] },
			Before: { main: [[main('Node')]] },
		};

		expect(getUnfitNodeConnections('Node', connections, ['main'], ['main', 'main'])).toEqual([]);
	});

	it('should return the connections into an input that no longer exists', () => {
		const connections: IConnections = {
			A: { main: [[main('Node', 0)]] },
			B: { main: [[main('Node', 1)]] },
		};

		expect(getUnfitNodeConnections('Node', connections, ['main'], ['main'])).toEqual([
			[main('B'), main('Node', 1)],
		]);
	});

	it('should return the connections of a type that the node no longer has', () => {
		const tool = { node: 'Node', type: 'ai_tool' as const, index: 0 };
		const connections: IConnections = {
			A: { main: [[main('Node')]] },
			Tool: { ai_tool: [[tool]] },
			Node: { main: [[main('B')]] },
		};

		expect(getUnfitNodeConnections('Node', connections, ['main'], ['main'])).toEqual([
			[{ node: 'Tool', type: 'ai_tool', index: 0 }, tool],
		]);
		expect(
			getUnfitNodeConnections('Node', connections, ['main', { type: 'ai_tool' }], ['main']),
		).toEqual([]);
	});

	it('should return the connections that the port filter excludes', () => {
		const types: Record<string, string> = { Model: 'ollama', Other: 'openai', Agent: 'agent' };
		const getNodeType = (name: string) => types[name];
		const model = { node: 'Agent', type: 'ai_languageModel' as const, index: 0 };
		const other = { node: 'Agent', type: 'ai_languageModel' as const, index: 0 };
		const connections: IConnections = {
			Model: { ai_languageModel: [[model]] },
			Other: { ai_languageModel: [[other]] },
		};
		const inputs = [{ type: 'ai_languageModel' as const, filter: { nodes: ['openai'] } }];

		expect(getUnfitNodeConnections('Agent', connections, inputs, [], getNodeType)).toEqual([
			[{ node: 'Model', type: 'ai_languageModel', index: 0 }, model],
		]);
		expect(getUnfitNodeConnections('Agent', connections, inputs, [])).toEqual([]);
	});

	it('should skip an empty slot', () => {
		const connections: IConnections = {
			Node: { main: [null, [main('A')], null, [main('B')]] },
		};

		expect(getUnfitNodeConnections('Node', connections, ['main'], ['main', 'main'])).toEqual([
			[main('Node', 3), main('B')],
		]);
	});

	it('should return a connection from the node to itself one time', () => {
		const connections: IConnections = { Node: { main: [[], [main('Node', 1)]] } };

		expect(getUnfitNodeConnections('Node', connections, ['main'], ['main'])).toEqual([
			[main('Node', 1), main('Node', 1)],
		]);
	});

	it('should not return a connection with a key that is not a connection type', () => {
		const connections: IConnections = {
			Node: { unknown: [[], [main('A')]] },
		};

		expect(getUnfitNodeConnections('Node', connections, ['main'], ['main'])).toEqual([]);
	});

	it('should return a copy of the target connection', () => {
		const target = main('A');
		const connections: IConnections = { Node: { main: [[target]] } };

		const [[, returned]] = getUnfitNodeConnections('Node', connections, ['main'], []);

		expect(returned).toEqual(target);
		expect(returned).not.toBe(target);
	});
});

describe('collectPasswordNames', () => {
	it('finds password parameters at the top level, in a collection and in a fixed collection', () => {
		const properties: INodeProperties[] = [
			{
				displayName: 'API Key',
				name: 'apiKey',
				type: 'string',
				typeOptions: { password: true },
				default: '',
			},
			{ displayName: 'URL', name: 'url', type: 'string', default: '' },
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Proxy Password',
						name: 'proxyPassword',
						type: 'string',
						typeOptions: { password: true },
						default: '',
					},
				],
			},
			{
				displayName: 'Headers',
				name: 'headers',
				type: 'fixedCollection',
				default: {},
				options: [
					{
						displayName: 'Header',
						name: 'header',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '' },
							{
								displayName: 'Secret',
								name: 'secret',
								type: 'string',
								typeOptions: { password: true },
								default: '',
							},
						],
					},
				],
			},
		];

		expect(collectPasswordNames(properties)).toEqual(
			new Set(['apiKey', 'proxyPassword', 'secret']),
		);
	});
});
