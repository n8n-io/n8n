import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import { mockDeep } from 'jest-mock-extended';
import { Collection, Db, MongoClient } from 'mongodb';
import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type {
	IExecuteFunctions,
	INode,
	INodeParameters,
	NodeParameterValueType,
	WorkflowTestData,
} from 'n8n-workflow';

import { MongoDb } from '../MongoDb.node';

MongoClient.connect = async function () {
	const driverInfo = {
		name: 'n8n_crud',
		version: '1.2',
	};
	const client = new MongoClient('mongodb://localhost:27017', { driverInfo });
	return client;
};

function buildWorkflow({
	parameters,
	expectedResult,
}: {
	parameters: INodeParameters;
	expectedResult: unknown[];
}) {
	const test: WorkflowTestData = {
		description: 'should pass test',
		input: {
			workflowData: {
				nodes: [
					{
						parameters: {},
						id: '8b7bb389-e4ef-424a-bca1-e7ead60e43eb',
						name: 'When clicking "Execute Workflow"',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [740, 380],
					},
					{
						parameters,
						id: '8b7bb389-e4ef-424a-bca1-e7ead60e43ec',
						name: 'mongoDb',
						type: 'n8n-nodes-base.mongoDb',
						typeVersion: 1.2,
						position: [1260, 360],
						credentials: {
							mongoDb: {
								id: 'mongodb://localhost:27017',
								name: 'Connection String',
							},
						},
					},
				],
				connections: {
					'When clicking "Execute Workflow"': {
						main: [
							[
								{
									node: 'mongoDb',
									type: 'main',
									index: 0,
								},
							],
						],
					},
				},
			},
		},
		output: {
			assertBinaryData: true,
			nodeData: {
				mongoDb: [expectedResult],
			},
		},
	};

	return test;
}

function mockAggregateOperation(queryParameters: unknown[], query: string) {
	const inputItem = { json: { id: '1' } };
	const executeFunctions = mockDeep<IExecuteFunctions>();

	executeFunctions.getCredentials.mockResolvedValue({
		configurationType: 'connectionString',
		connectionString: 'mongodb://localhost:27017',
		database: 'test',
	});
	executeFunctions.getNode.mockReturnValue({ typeVersion: 1.2 } as INode);
	executeFunctions.getInputData.mockReturnValue([inputItem]);
	executeFunctions.continueOnFail.mockReturnValue(false);
	executeFunctions.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	executeFunctions.helpers.constructExecutionMetaData.mockImplementation(
		constructExecutionMetaData,
	);
	executeFunctions.getNodeParameter.mockImplementation(
		(parameterName: string, _itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
			switch (parameterName) {
				case 'operation':
					return 'aggregate';
				case 'collection':
					return 'users';
				case 'query':
					return query;
				case 'queryParameters':
					return queryParameters;
				default:
					return fallbackValue;
			}
		},
	);

	return executeFunctions;
}

describe('MongoDB CRUD Node', () => {
	const testHarness = new NodeTestHarness();

	describe('aggregate query parameters', () => {
		const node = new MongoDb();
		let collectionSpy: jest.SpyInstance;
		let aggregateSpy: jest.SpyInstance;

		beforeEach(() => {
			collectionSpy = jest.spyOn(Db.prototype, 'collection');
			aggregateSpy = jest.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
				toArray: async () => [],
			} as never);
		});

		afterEach(() => {
			collectionSpy.mockRestore();
			aggregateSpy.mockRestore();
		});

		it('passes the resolved query to aggregate', async () => {
			await node.execute.call(
				mockAggregateOperation(
					['Alice', 30],
					'[{ "$match": { "name": "$1", "age": { "$gte": "$2" } } }]',
				),
			);

			expect(aggregateSpy).toHaveBeenCalledWith([{ $match: { name: 'Alice', age: { $gte: 30 } } }]);
		});

		it('keeps dollar-prefixed parameters literal in aggregate expressions', async () => {
			await node.execute.call(
				mockAggregateOperation(
					['$tenantId'],
					'[{ "$match": { "$expr": { "$eq": ["$tenantId", "$1"] } } }]',
				),
			);

			expect(aggregateSpy).toHaveBeenCalledWith([
				{ $match: { $expr: { $eq: ['$tenantId', { $literal: '$tenantId' }] } } },
			]);
		});

		it.each([
			[
				'$addFields',
				'[{ "$addFields": { "label": "$1" } }]',
				[{ $addFields: { label: { $literal: '$owner' } } }],
			],
			['$replaceWith', '[{ "$replaceWith": "$1" }]', [{ $replaceWith: { $literal: '$owner' } }]],
			[
				'$replaceRoot',
				'[{ "$replaceRoot": { "newRoot": "$1" } }]',
				[{ $replaceRoot: { newRoot: { $literal: '$owner' } } }],
			],
			[
				'$lookup',
				'[{ "$lookup": { "from": "orders", "let": { "given": "$1" }, "pipeline": [], "as": "orders" } }]',
				[
					{
						$lookup: {
							from: 'orders',
							let: { given: { $literal: '$owner' } },
							pipeline: [],
							as: 'orders',
						},
					},
				],
			],
			[
				'$graphLookup',
				'[{ "$graphLookup": { "from": "orders", "startWith": "$1", "connectFromField": "a", "connectToField": "b", "as": "x" } }]',
				[
					{
						$graphLookup: {
							from: 'orders',
							startWith: { $literal: '$owner' },
							connectFromField: 'a',
							connectToField: 'b',
							as: 'x',
						},
					},
				],
			],
			[
				'$bucketAuto',
				'[{ "$bucketAuto": { "groupBy": "$1", "buckets": 2 } }]',
				[{ $bucketAuto: { groupBy: { $literal: '$owner' }, buckets: 2 } }],
			],
			[
				'$setWindowFields',
				'[{ "$setWindowFields": { "partitionBy": "$1" } }]',
				[{ $setWindowFields: { partitionBy: { $literal: '$owner' } } }],
			],
		])(
			'keeps dollar-prefixed parameters literal in the %s stage',
			async (_stage, query, expected) => {
				await node.execute.call(mockAggregateOperation(['$owner'], query));

				expect(aggregateSpy).toHaveBeenCalledWith(expected);
			},
		);

		it.each([
			[
				'near coordinates',
				'[{ "$lookup": { "from": "p", "let": { "lng": "$x" }, "pipeline": [{ "$geoNear": { "near": { "type": "Point", "coordinates": ["$1", 0] }, "distanceField": "d" } }], "as": "c" } }]',
				{ type: 'Point', coordinates: [{ $literal: '$$lng' }, 0] },
				'near',
			],
			[
				'maxDistance',
				'[{ "$lookup": { "from": "p", "let": { "r": "$x" }, "pipeline": [{ "$geoNear": { "near": [0, 0], "distanceField": "d", "maxDistance": "$1" } }], "as": "c" } }]',
				{ $literal: '$$lng' },
				'maxDistance',
			],
		])(
			'keeps dollar-prefixed parameters literal in $geoNear %s',
			async (_field, query, expectedValue, field) => {
				await node.execute.call(mockAggregateOperation(['$$lng'], query));

				const [pipeline] = aggregateSpy.mock.calls[0] as [
					Array<{ $lookup: { pipeline: Array<{ $geoNear: Record<string, unknown> }> } }>,
				];
				expect(pipeline[0].$lookup.pipeline[0].$geoNear[field]).toEqual(expectedValue);
			},
		);

		it('keeps dollar-prefixed parameters literal when a parameter supplies the field name', async () => {
			await node.execute.call(
				mockAggregateOperation(
					['restrictSearchWithMatch', '$owner'],
					'[{ "$addFields": { "$1": "$2" } }]',
				),
			);

			expect(aggregateSpy).toHaveBeenCalledWith([
				{ $addFields: { restrictSearchWithMatch: { $literal: '$owner' } } },
			]);
		});

		it.each([
			['$match', '[{ "$match": { "owner": "$1" } }]', [{ $match: { owner: '$owner' } }]],
			[
				'$match with nested $expr',
				'[{ "$match": { "$or": [{ "owner": "$1" }, { "$expr": { "$eq": ["$token", "$1"] } }] } }]',
				[
					{
						$match: {
							$or: [{ owner: '$owner' }, { $expr: { $eq: ['$token', { $literal: '$owner' }] } }],
						},
					},
				],
			],
			[
				'$lookup pipeline $match',
				'[{ "$lookup": { "from": "orders", "pipeline": [{ "$match": { "owner": "$1" } }], "as": "orders" } }]',
				[
					{
						$lookup: { from: 'orders', pipeline: [{ $match: { owner: '$owner' } }], as: 'orders' },
					},
				],
			],
			[
				'$geoNear query',
				'[{ "$geoNear": { "near": { "type": "Point", "coordinates": [0, 0] }, "distanceField": "d", "query": { "owner": "$1" } } }]',
				[
					{
						$geoNear: {
							near: { type: 'Point', coordinates: [0, 0] },
							distanceField: 'd',
							query: { owner: '$owner' },
						},
					},
				],
			],
			[
				'$graphLookup restrictSearchWithMatch',
				'[{ "$graphLookup": { "from": "orders", "startWith": "$a", "connectFromField": "a", "connectToField": "b", "as": "x", "restrictSearchWithMatch": { "owner": "$1" } } }]',
				[
					{
						$graphLookup: {
							from: 'orders',
							startWith: '$a',
							connectFromField: 'a',
							connectToField: 'b',
							as: 'x',
							restrictSearchWithMatch: { owner: '$owner' },
						},
					},
				],
			],
			[
				'$searchMeta',
				'[{ "$searchMeta": { "text": { "query": "$1", "path": "title" } } }]',
				[{ $searchMeta: { text: { query: '$owner', path: 'title' } } }],
			],
			[
				'an author-written $literal',
				'[{ "$lookup": { "from": "o", "let": { "given": { "$literal": "$1" } }, "pipeline": [], "as": "x" } }]',
				[
					{
						$lookup: { from: 'o', let: { given: { $literal: '$owner' } }, pipeline: [], as: 'x' },
					},
				],
			],
			[
				'$search',
				'[{ "$search": { "text": { "query": "$1", "path": "title" } } }]',
				[{ $search: { text: { query: '$owner', path: 'title' } } }],
			],
			[
				'$vectorSearch filter',
				'[{ "$vectorSearch": { "index": "i", "path": "p", "filter": { "owner": "$1" } } }]',
				[{ $vectorSearch: { index: 'i', path: 'p', filter: { owner: '$owner' } } }],
			],
		])(
			'keeps dollar-prefixed parameters unchanged in the %s position',
			async (_position, query, expected) => {
				await node.execute.call(mockAggregateOperation(['$owner'], query));

				expect(aggregateSpy).toHaveBeenCalledWith(expected);
			},
		);
	});

	describe('createSearchIndex operation', () => {
		const spy: jest.SpyInstance = jest.spyOn(Collection.prototype, 'createSearchIndex');
		afterAll(() => jest.restoreAllMocks());
		beforeAll(() => {
			spy.mockResolvedValueOnce('my-index');
		});

		testHarness.setupTest(
			buildWorkflow({
				parameters: {
					operation: 'createSearchIndex',
					resource: 'searchIndexes',
					collection: 'foo',
					indexType: 'vectorSearch',
					indexDefinition: JSON.stringify({ mappings: {} }),
					indexNameRequired: 'my-index',
				},
				expectedResult: [{ json: { indexName: 'my-index' } }],
			}),
		);

		it('calls the spy with the expected arguments', function () {
			expect(spy).toBeCalledWith({
				name: 'my-index',
				definition: { mappings: {} },
				type: 'vectorSearch',
			});
		});
	});

	describe('listSearchIndexes operation', () => {
		describe('no index name provided', function () {
			let spy: jest.SpyInstance;
			beforeAll(() => {
				spy = jest.spyOn(Collection.prototype, 'listSearchIndexes');
				const mockCursor = {
					toArray: async () => [],
				};
				spy.mockReturnValue(mockCursor);
			});

			afterAll(() => jest.restoreAllMocks());

			testHarness.setupTest(
				buildWorkflow({
					parameters: {
						resource: 'searchIndexes',
						operation: 'listSearchIndexes',
						collection: 'foo',
					},
					expectedResult: [],
				}),
			);

			it('calls the spy with the expected arguments', function () {
				expect(spy).toHaveBeenCalledWith();
			});
		});

		describe('index name provided', function () {
			let spy: jest.SpyInstance;
			beforeAll(() => {
				spy = jest.spyOn(Collection.prototype, 'listSearchIndexes');
				const mockCursor = {
					toArray: async () => [],
				};
				spy.mockReturnValue(mockCursor);
			});

			afterAll(() => jest.restoreAllMocks());

			testHarness.setupTest(
				buildWorkflow({
					parameters: {
						resource: 'searchIndexes',
						operation: 'listSearchIndexes',
						collection: 'foo',
						indexName: 'my-index',
					},
					expectedResult: [],
				}),
			);

			it('calls the spy with the expected arguments', function () {
				expect(spy).toHaveBeenCalledWith('my-index');
			});
		});

		describe('return values are transformed into the expected return type', function () {
			let spy: jest.SpyInstance;
			beforeAll(() => {
				spy = jest.spyOn(Collection.prototype, 'listSearchIndexes');
				const mockCursor = {
					toArray: async () => [{ name: 'my-index' }, { name: 'my-index-2' }],
				};
				spy.mockReturnValue(mockCursor);
			});

			afterAll(() => jest.restoreAllMocks());

			testHarness.setupTest(
				buildWorkflow({
					parameters: {
						operation: 'listSearchIndexes',
						resource: 'searchIndexes',
						collection: 'foo',
						indexName: 'my-index',
					},
					expectedResult: [
						{
							json: { name: 'my-index' },
						},
						{
							json: { name: 'my-index-2' },
						},
					],
				}),
			);
		});
	});

	describe('dropSearchIndex operation', () => {
		let spy: jest.SpyInstance;
		afterAll(() => jest.restoreAllMocks());
		beforeAll(() => {
			spy = jest.spyOn(Collection.prototype, 'dropSearchIndex');
			spy.mockResolvedValueOnce(undefined);
		});

		testHarness.setupTest(
			buildWorkflow({
				parameters: {
					operation: 'dropSearchIndex',
					resource: 'searchIndexes',
					collection: 'foo',
					indexNameRequired: 'my-index',
				},
				expectedResult: [{ json: { 'my-index': true } }],
			}),
		);

		it('calls the spy with the expected arguments', function () {
			expect(spy).toBeCalledWith('my-index');
		});
	});

	describe('updateSearchIndex operation', () => {
		let spy: jest.SpyInstance;
		afterAll(() => jest.restoreAllMocks());
		beforeAll(() => {
			spy = jest.spyOn(Collection.prototype, 'updateSearchIndex');
			spy.mockResolvedValueOnce(undefined);
		});

		testHarness.setupTest(
			buildWorkflow({
				parameters: {
					operation: 'updateSearchIndex',
					resource: 'searchIndexes',
					collection: 'foo',
					indexNameRequired: 'my-index',
					indexDefinition: JSON.stringify({
						mappings: {
							dynamic: true,
						},
					}),
				},
				expectedResult: [{ json: { 'my-index': true } }],
			}),
		);

		it('calls the spy with the expected arguments', function () {
			expect(spy).toBeCalledWith('my-index', { mappings: { dynamic: true } });
		});
	});
});
