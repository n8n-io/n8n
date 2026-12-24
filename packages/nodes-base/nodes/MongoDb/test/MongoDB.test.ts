import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import { mockDeep } from 'vitest-mock-extended';
import { Collection, Db, MongoBulkWriteError, MongoClient, ObjectId } from 'mongodb';
import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeParameters,
	NodeParameterValueType,
	WorkflowTestData,
} from 'n8n-workflow';

import { MongoDb } from '../MongoDb.node';
import type { MockInstance } from 'vitest';

const manualTriggerName = 'When clicking "Execute Workflow"';
const searchIndexName = 'my-index';

MongoClient.connect = async function () {
	const driverInfo = {
		name: 'n8n_crud',
		version: '1.2',
	};
	const client = new MongoClient('mongodb://localhost:27017', { driverInfo });
	return await Promise.resolve(client);
};

function buildWorkflow({
	parameters,
	expectedResult,
}: { parameters: INodeParameters; expectedResult: unknown[] }) {
	const test: WorkflowTestData = {
		description: 'should pass test',
		input: {
			workflowData: {
				nodes: [
					{
						parameters: {},
						id: '8b7bb389-e4ef-424a-bca1-e7ead60e43eb',
						name: manualTriggerName,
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
					[manualTriggerName]: {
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

const inputItems = [
	{ json: { id: '1', value: 'first', collection: 'collection-1' } },
	{ json: { id: '2', value: 'second', collection: 'collection-2' } },
	{ json: { id: '3', value: 'third', collection: 'collection-3' } },
];

function mockExecuteFunctions(typeVersion: number, operation: string) {
	const executeFunctions = mockDeep<IExecuteFunctions>();

	executeFunctions.getCredentials.mockResolvedValue({
		configurationType: 'connectionString',
		connectionString: 'mongodb://localhost:27017',
		database: 'test',
	});
	executeFunctions.getNode.mockReturnValue({ typeVersion } as INode);
	executeFunctions.getInputData.mockReturnValue(inputItems);
	executeFunctions.continueOnFail.mockReturnValue(false);
	executeFunctions.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	executeFunctions.helpers.constructExecutionMetaData.mockImplementation(
		constructExecutionMetaData,
	);
	executeFunctions.getNodeParameter.mockImplementation(
		(parameterName: string, itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
			switch (parameterName) {
				case 'operation':
					return operation;
				case 'collection':
					return inputItems[itemIndex].json.collection;
				case 'fields':
					return 'id,value';
				case 'updateKey':
					return 'id';
				case 'upsert':
					return false;
				case 'options.useDotNotation':
					return false;
				case 'options.dateFields':
					return '';
				default:
					return fallbackValue;
			}
		},
	);

	return executeFunctions;
}

function mockQueryOperation(
	operation: 'aggregate' | 'delete' | 'find',
	options: IDataObject = {},
	queryParameters: unknown[] = ['Alice', 30],
	query = operation === 'aggregate'
		? '[{ "$match": { "name": "$1", "age": { "$gte": "$2" } } }]'
		: '{ "name": "$1", "age": { "$gte": "$2" } }',
) {
	const executeFunctions = mockExecuteFunctions(1.3, operation);
	executeFunctions.getInputData.mockReturnValue([inputItems[0]]);
	executeFunctions.getNodeParameter.mockImplementation(
		(parameterName: string, _itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
			switch (parameterName) {
				case 'operation':
					return operation;
				case 'collection':
					return 'users';
				case 'query':
					return query;
				case 'queryParameters':
					return queryParameters;
				case 'options':
					return options;
				default:
					return fallbackValue;
			}
		},
	);

	return executeFunctions;
}

function mockFindCursor() {
	const applied: { sort?: unknown; project?: unknown } = {};
	const cursor = {
		skip: () => cursor,
		limit: () => cursor,
		sort: (value: unknown) => {
			applied.sort = value;
			return cursor;
		},
		project: (value: unknown) => {
			applied.project = value;
			return cursor;
		},
		toArray: async () => [],
	};
	vi.spyOn(Collection.prototype, 'find').mockReturnValue(cursor as never);

	return applied;
}

function collectionNames(collectionSpy: MockInstance): string[] {
	return collectionSpy.mock.calls.reduce<string[]>((names, call) => {
		const [collectionName] = call as unknown[];

		if (typeof collectionName === 'string') {
			names.push(collectionName);
		}

		return names;
	}, []);
}

function searchIndexOperationResult(indexName: string) {
	return { json: { [indexName]: true } };
}

describe('MongoDB CRUD Node', () => {
	const testHarness = new NodeTestHarness();

	describe('document operations in version 1.5', () => {
		let collectionSpy: MockInstance;
		const node = new MongoDb();

		function bulkWriteError(
			writeErrors: Array<{ index: number; errmsg: string }>,
			message = 'bulk write failed',
		) {
			const error = Object.create(MongoBulkWriteError.prototype) as MongoBulkWriteError;
			Object.assign(error, { message, writeErrors });
			return error;
		}

		function mockBulkExecuteFunctions(
			operation: string,
			{
				continueOnFail = false,
				params = {},
			}: {
				continueOnFail?: boolean;
				params?: Record<
					string,
					NodeParameterValueType | ((itemIndex: number) => NodeParameterValueType)
				>;
			} = {},
		) {
			const executeFunctions = mockExecuteFunctions(1.5, operation);
			executeFunctions.continueOnFail.mockReturnValue(continueOnFail);
			const merged = new Map<
				string,
				NodeParameterValueType | ((itemIndex: number) => NodeParameterValueType)
			>([
				['operation', operation],
				['collection', 'users'],
				['fields', 'id,value'],
				['updateKey', 'id'],
				['upsert', false],
				['options.useDotNotation', false],
				['options.dateFields', ''],
				...Object.entries(params),
			]);
			executeFunctions.getNodeParameter.mockImplementation(
				(parameterName: string, itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
					if (!merged.has(parameterName)) return fallbackValue as never;
					const value = merged.get(parameterName);
					return (typeof value === 'function' ? value(itemIndex) : value) as never;
				},
			);
			return executeFunctions;
		}

		beforeEach(() => {
			collectionSpy = vi.spyOn(Db.prototype, 'collection');
		});

		afterEach(() => {
			collectionSpy.mockRestore();
			vi.clearAllMocks();
		});

		it.each(['update', 'findOneAndUpdate'])(
			'batches %s items into a single ordered bulkWrite per collection',
			async (operation) => {
				const updateOneSpy = vi.spyOn(Collection.prototype, 'updateOne');
				const findOneAndUpdateSpy = vi.spyOn(Collection.prototype, 'findOneAndUpdate');
				const bulkWriteSpy = vi
					.spyOn(Collection.prototype, 'bulkWrite')
					.mockResolvedValue({} as never);

				const [items] = await node.execute.call(mockBulkExecuteFunctions(operation));

				expect(bulkWriteSpy).toHaveBeenCalledTimes(1);
				expect(bulkWriteSpy).toHaveBeenCalledWith(
					[
						{ updateOne: { filter: { id: '1' }, update: { $set: { id: '1', value: 'first' } } } },
						{ updateOne: { filter: { id: '2' }, update: { $set: { id: '2', value: 'second' } } } },
						{ updateOne: { filter: { id: '3' }, update: { $set: { id: '3', value: 'third' } } } },
					],
					{ ordered: true },
				);
				expect(updateOneSpy).not.toHaveBeenCalled();
				expect(findOneAndUpdateSpy).not.toHaveBeenCalled();
				expect(items).toEqual([
					{ json: { id: '1', value: 'first' }, pairedItem: { item: 0 } },
					{ json: { id: '2', value: 'second' }, pairedItem: { item: 1 } },
					{ json: { id: '3', value: 'third' }, pairedItem: { item: 2 } },
				]);
			},
		);

		it('resolves the collection per item and issues one bulkWrite per group', async () => {
			const bulkWriteSpy = vi
				.spyOn(Collection.prototype, 'bulkWrite')
				.mockResolvedValue({} as never);

			await node.execute.call(mockExecuteFunctions(1.5, 'update'));

			expect(collectionNames(collectionSpy)).toEqual([
				'collection-1',
				'collection-2',
				'collection-3',
			]);
			expect(bulkWriteSpy).toHaveBeenCalledTimes(3);
		});

		it('restores input order when grouping interleaves collections', async () => {
			const bulkWriteSpy = vi
				.spyOn(Collection.prototype, 'bulkWrite')
				.mockResolvedValue({} as never);
			const executeFunctions = mockBulkExecuteFunctions('update', {
				params: { collection: (itemIndex: number) => ['a', 'b', 'a'][itemIndex] },
			});

			const [items] = await node.execute.call(executeFunctions);

			expect(bulkWriteSpy).toHaveBeenCalledTimes(2);
			expect(items.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 1 }, { item: 2 }]);
		});

		// The string case pins the pre-1.5 truthy coercion for expression-driven values
		it.each([true, 'true'])(
			'sends upsert per operation when the parameter is truthy (%j)',
			async (upsert) => {
				const bulkWriteSpy = vi
					.spyOn(Collection.prototype, 'bulkWrite')
					.mockResolvedValue({} as never);

				await node.execute.call(mockBulkExecuteFunctions('update', { params: { upsert } }));

				expect(bulkWriteSpy).toHaveBeenCalledWith(
					[
						{
							updateOne: {
								filter: { id: '1' },
								update: { $set: { id: '1', value: 'first' } },
								upsert: true,
							},
						},
						{
							updateOne: {
								filter: { id: '2' },
								update: { $set: { id: '2', value: 'second' } },
								upsert: true,
							},
						},
						{
							updateOne: {
								filter: { id: '3' },
								update: { $set: { id: '3', value: 'third' } },
								upsert: true,
							},
						},
					],
					{ ordered: true },
				);
			},
		);

		it('filters by ObjectId and strips _id from the update when the update key is _id', async () => {
			const bulkWriteSpy = vi
				.spyOn(Collection.prototype, 'bulkWrite')
				.mockResolvedValue({} as never);
			const documentId = '662a2b1a2f8b9c0d1e2f3a4b';
			const executeFunctions = mockBulkExecuteFunctions('update', {
				params: { updateKey: '_id', fields: '_id,value' },
			});
			executeFunctions.getInputData.mockReturnValue([
				{ json: { _id: documentId, value: 'renamed' } },
			]);

			const [items] = await node.execute.call(executeFunctions);

			expect(bulkWriteSpy).toHaveBeenCalledWith(
				[
					{
						updateOne: {
							filter: { _id: new ObjectId(documentId) },
							update: { $set: { value: 'renamed' } },
						},
					},
				],
				{ ordered: true },
			);
			expect(items).toEqual([{ json: { value: 'renamed' }, pairedItem: { item: 0 } }]);
		});

		it('uses an unordered bulkWrite and maps write errors to items when continue-on-fail is on', async () => {
			const bulkWriteSpy = vi
				.spyOn(Collection.prototype, 'bulkWrite')
				.mockRejectedValue(bulkWriteError([{ index: 1, errmsg: 'E11000 duplicate key' }]));

			const [items] = await node.execute.call(
				mockBulkExecuteFunctions('update', { continueOnFail: true }),
			);

			expect(bulkWriteSpy).toHaveBeenCalledWith(expect.any(Array), { ordered: false });
			expect(items).toEqual([
				{ json: { id: '1', value: 'first' }, pairedItem: { item: 0 } },
				{ json: { error: 'E11000 duplicate key' }, pairedItem: { item: 1 } },
				{ json: { id: '3', value: 'third' }, pairedItem: { item: 2 } },
			]);
		});

		it('maps write errors by op position when a prepare failure shifts the indexes', async () => {
			const bulkWriteSpy = vi
				.spyOn(Collection.prototype, 'bulkWrite')
				.mockRejectedValue(bulkWriteError([{ index: 1, errmsg: 'E11000 duplicate key' }]));
			const executeFunctions = mockBulkExecuteFunctions('update', { continueOnFail: true });
			executeFunctions.getInputData.mockReturnValue([
				inputItems[0],
				{ json: { value: 'missing-key' } },
				inputItems[2],
			]);

			const [items] = await node.execute.call(executeFunctions);

			// Item 1 never reached the bulkWrite, so write-error index 1 is original item 2
			expect(bulkWriteSpy).toHaveBeenCalledWith(
				[
					{ updateOne: { filter: { id: '1' }, update: { $set: { id: '1', value: 'first' } } } },
					{ updateOne: { filter: { id: '3' }, update: { $set: { id: '3', value: 'third' } } } },
				],
				{ ordered: false },
			);
			expect(items).toEqual([
				{ json: { id: '1', value: 'first' }, pairedItem: { item: 0 } },
				{ json: { error: 'Item is missing the updateKey field' }, pairedItem: { item: 1 } },
				{ json: { error: 'E11000 duplicate key' }, pairedItem: { item: 2 } },
			]);
		});

		it('fails the whole group when the error carries no per-operation verdicts', async () => {
			vi.spyOn(Collection.prototype, 'bulkWrite').mockRejectedValue(new Error('connection lost'));

			const [items] = await node.execute.call(
				mockBulkExecuteFunctions('update', { continueOnFail: true }),
			);

			expect(items).toEqual([
				{ json: { error: 'connection lost' }, pairedItem: { item: 0 } },
				{ json: { error: 'connection lost' }, pairedItem: { item: 1 } },
				{ json: { error: 'connection lost' }, pairedItem: { item: 2 } },
			]);
		});

		it('throws the bulk failure when continue-on-fail is off', async () => {
			vi.spyOn(Collection.prototype, 'bulkWrite').mockRejectedValue(new Error('boom'));

			await expect(node.execute.call(mockBulkExecuteFunctions('update'))).rejects.toThrow('boom');
		});

		it.each([
			['update', 'updateOne'],
			['findOneAndUpdate', 'findOneAndUpdate'],
		] as const)('keeps per-item %s calls in version 1.4', async (operation, driverMethod) => {
			const driverSpy = vi.spyOn(Collection.prototype, driverMethod).mockResolvedValue({} as never);
			const bulkWriteSpy = vi.spyOn(Collection.prototype, 'bulkWrite');

			await node.execute.call(mockExecuteFunctions(1.4, operation));

			expect(driverSpy).toHaveBeenCalledTimes(3);
			expect(bulkWriteSpy).not.toHaveBeenCalled();
		});
	});

	describe('document operations in version 1.3', () => {
		let collectionSpy: MockInstance;
		const node = new MongoDb();

		beforeEach(() => {
			collectionSpy = vi.spyOn(Db.prototype, 'collection');
		});

		afterEach(() => {
			collectionSpy.mockRestore();
			vi.clearAllMocks();
		});

		describe('query parameters', () => {
			const expectedQuery = { name: 'Alice', age: { $gte: 30 } };

			it('passes the resolved query to find', async () => {
				const findSpy = vi.spyOn(Collection.prototype, 'find').mockReturnValue({
					toArray: async () => [],
				} as never);

				await node.execute.call(mockQueryOperation('find'));

				expect(findSpy).toHaveBeenCalledWith(expectedQuery);
			});

			it('passes the resolved query to deleteMany', async () => {
				const deleteManySpy = vi.spyOn(Collection.prototype, 'deleteMany').mockResolvedValue({
					acknowledged: true,
					deletedCount: 0,
				});

				await node.execute.call(mockQueryOperation('delete'));

				expect(deleteManySpy).toHaveBeenCalledWith(expectedQuery);
			});

			it('passes the resolved query to aggregate', async () => {
				const aggregateSpy = vi.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
					toArray: async () => [],
				} as never);

				await node.execute.call(mockQueryOperation('aggregate'));

				expect(aggregateSpy).toHaveBeenCalledWith([{ $match: expectedQuery }]);
			});

			it('keeps dollar-prefixed parameters literal in delete expressions', async () => {
				const deleteManySpy = vi.spyOn(Collection.prototype, 'deleteMany').mockResolvedValue({
					acknowledged: true,
					deletedCount: 0,
				});

				await node.execute.call(
					mockQueryOperation(
						'delete',
						{},
						['$tenantId'],
						'{ "$expr": { "$eq": ["$tenantId", "$1"] } }',
					),
				);

				expect(deleteManySpy).toHaveBeenCalledWith({
					$expr: { $eq: ['$tenantId', { $literal: '$tenantId' }] },
				});
			});

			it('keeps dollar-prefixed parameters literal in find expressions', async () => {
				const findSpy = vi.spyOn(Collection.prototype, 'find').mockReturnValue({
					toArray: async () => [],
				} as never);

				await node.execute.call(
					mockQueryOperation(
						'find',
						{},
						['$tenantId'],
						'{ "$expr": { "$eq": ["$tenantId", "$1"] } }',
					),
				);

				expect(findSpy).toHaveBeenCalledWith({
					$expr: { $eq: ['$tenantId', { $literal: '$tenantId' }] },
				});
			});

			it('keeps dollar-prefixed parameters literal in aggregate expressions', async () => {
				const aggregateSpy = vi.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
					toArray: async () => [],
				} as never);

				await node.execute.call(
					mockQueryOperation(
						'aggregate',
						{},
						['$tenantId'],
						'[{ "$match": { "$expr": { "$eq": ["$tenantId", "$1"] } } }]',
					),
				);

				expect(aggregateSpy).toHaveBeenCalledWith([
					{
						$match: {
							$expr: { $eq: ['$tenantId', { $literal: '$tenantId' }] },
						},
					},
				]);
			});

			it.each([
				[
					'$addFields',
					'[{ "$addFields": { "label": "$1" } }]',
					[{ $addFields: { label: { $literal: '$owner' } } }],
				],
				[
					'$project',
					'[{ "$project": { "label": "$1" } }]',
					[{ $project: { label: { $literal: '$owner' } } }],
				],
				[
					'$group',
					'[{ "$group": { "_id": "$1", "count": { "$sum": 1 } } }]',
					[{ $group: { _id: { $literal: '$owner' }, count: { $sum: 1 } } }],
				],
				['$set', '[{ "$set": { "label": "$1" } }]', [{ $set: { label: { $literal: '$owner' } } }]],
				['$replaceWith', '[{ "$replaceWith": "$1" }]', [{ $replaceWith: { $literal: '$owner' } }]],
				['$redact', '[{ "$redact": "$1" }]', [{ $redact: { $literal: '$owner' } }]],
				['$sortByCount', '[{ "$sortByCount": "$1" }]', [{ $sortByCount: { $literal: '$owner' } }]],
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
					const aggregateSpy = vi.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
						toArray: async () => [],
					} as never);

					await node.execute.call(mockQueryOperation('aggregate', {}, ['$owner'], query));

					expect(aggregateSpy).toHaveBeenCalledWith(expected);
				},
			);

			it.each([
				[
					'$lookup.let',
					'[{ "$lookup": { "from": "o", "let": { "restrictSearchWithMatch": "$1" }, "pipeline": [], "as": "x" } }]',
					[
						{
							$lookup: {
								from: 'o',
								let: { restrictSearchWithMatch: { $literal: '$owner' } },
								pipeline: [],
								as: 'x',
							},
						},
					],
				],
				[
					'$expr.$let.vars',
					'[{ "$match": { "$expr": { "$let": { "vars": { "restrictSearchWithMatch": "$1" }, "in": true } } } }]',
					[
						{
							$match: {
								$expr: {
									$let: { vars: { restrictSearchWithMatch: { $literal: '$owner' } }, in: true },
								},
							},
						},
					],
				],
			])(
				'keeps dollar-prefixed parameters literal for a query-language field name in %s',
				async (_position, query, expected) => {
					const aggregateSpy = vi.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
						toArray: async () => [],
					} as never);

					await node.execute.call(mockQueryOperation('aggregate', {}, ['$owner'], query));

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
					const aggregateSpy = vi.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
						toArray: async () => [],
					} as never);

					await node.execute.call(mockQueryOperation('aggregate', {}, ['$$lng'], query));

					const [pipeline] = aggregateSpy.mock.calls[0] as unknown as [
						Array<{ $lookup: { pipeline: Array<{ $geoNear: Record<string, unknown> }> } }>,
					];
					expect(pipeline[0].$lookup.pipeline[0].$geoNear[field]).toEqual(expectedValue);
				},
			);

			it('keeps dollar-prefixed parameters literal when a parameter supplies the field name', async () => {
				const aggregateSpy = vi.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
					toArray: async () => [],
				} as never);

				await node.execute.call(
					mockQueryOperation(
						'aggregate',
						{},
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
							$lookup: {
								from: 'orders',
								pipeline: [{ $match: { owner: '$owner' } }],
								as: 'orders',
							},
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
							$lookup: {
								from: 'o',
								let: { given: { $literal: '$owner' } },
								pipeline: [],
								as: 'x',
							},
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
					const aggregateSpy = vi.spyOn(Collection.prototype, 'aggregate').mockReturnValue({
						toArray: async () => [],
					} as never);

					await node.execute.call(mockQueryOperation('aggregate', {}, ['$owner'], query));

					expect(aggregateSpy).toHaveBeenCalledWith(expected);
				},
			);

			it('keeps dollar-prefixed parameters unchanged in regular find predicates', async () => {
				const findSpy = vi.spyOn(Collection.prototype, 'find').mockReturnValue({
					toArray: async () => [],
				} as never);

				await node.execute.call(mockQueryOperation('find', {}, ['$tenantId'], '{ "name": "$1" }'));

				expect(findSpy).toHaveBeenCalledWith({ name: '$tenantId' });
			});

			it.each([
				['a null parameter', [null, 30]],
				['a null inside an array parameter', [['Alice', null], 30]],
			])('rejects %s in delete without deleting', async (_label, parameters) => {
				const deleteManySpy = vi.spyOn(Collection.prototype, 'deleteMany');

				await expect(
					node.execute.call(mockQueryOperation('delete', {}, parameters)),
				).rejects.toThrow('must not be null');

				expect(deleteManySpy).not.toHaveBeenCalled();
			});

			it('keeps null bound parameters working in find', async () => {
				const findSpy = vi.spyOn(Collection.prototype, 'find').mockReturnValue({
					toArray: async () => [],
				} as never);

				await node.execute.call(mockQueryOperation('find', {}, [null, 30]));

				expect(findSpy).toHaveBeenCalledWith({ name: null, age: { $gte: 30 } });
			});

			it('resolves sort parameters into the sort field name', async () => {
				const applied = mockFindCursor();

				await node.execute.call(
					mockQueryOperation('find', { sort: '{ "$1": -1 }', sortParameters: ['name'] }),
				);

				expect(applied.sort).toEqual({ name: -1 });
			});

			it('resolves projection parameters into the projected field name', async () => {
				const applied = mockFindCursor();

				await node.execute.call(
					mockQueryOperation('find', {
						projection: '{ "_id": 0, "$1": 1 }',
						projectionParameters: ['name'],
					}),
				);

				expect(applied.project).toEqual({ _id: 0, name: 1 });
			});

			it('keeps a projection parameter that starts with $ as plain text', async () => {
				const applied = mockFindCursor();

				await node.execute.call(
					mockQueryOperation('find', {
						projection: '{ "_id": 0, "label": "$1" }',
						projectionParameters: ['$owner'],
					}),
				);

				expect(applied.project).toEqual({ _id: 0, label: { $literal: '$owner' } });
			});

			it('keeps an author-written projection field reference unchanged', async () => {
				const applied = mockFindCursor();

				await node.execute.call(
					mockQueryOperation('find', {
						projection: '{ "_id": 0, "label": "$email" }',
						projectionParameters: [],
					}),
				);

				expect(applied.project).toEqual({ _id: 0, label: '$email' });
			});

			it('keeps dollar-prefixed parameters literal in projection elemMatch queries', async () => {
				const applied = mockFindCursor();

				await node.execute.call(
					mockQueryOperation('find', {
						projection: '{ "items": { "$elemMatch": { "sku": "$1" } } }',
						projectionParameters: ['$5-OFF'],
					}),
				);

				expect(applied.project).toEqual({
					items: { $elemMatch: { sku: '$5-OFF' } },
				});
			});

			it.each([
				{
					field: 'sort',
					options: { sort: '{ "$1": -1 }', sortParameters: ['name":-1,"_id'] },
					expected: { 'name":-1,"_id': -1 },
				},
				{
					field: 'projection',
					options: {
						projection: '{ "_id": 0, "$1": 1 }',
						projectionParameters: ['name":1,"password_hash'],
					},
					expected: { _id: 0, 'name":1,"password_hash': 1 },
				},
			])('keeps a $field parameter to a single field', async ({ field, options, expected }) => {
				const applied = mockFindCursor();

				await node.execute.call(mockQueryOperation('find', options));

				expect(field === 'sort' ? applied.sort : applied.project).toEqual(expected);
			});

			it.each(['sort', 'projection'])(
				'rejects a %s parameter that collides with a configured field',
				async (field) => {
					mockFindCursor();

					await expect(
						node.execute.call(
							mockQueryOperation('find', {
								[field]: '{ "_id": 0, "$1": 1 }',
								[`${field}Parameters`]: ['_id'],
							}),
						),
					).rejects.toThrow('"_id" is used more than once');
				},
			);

			it.each([
				{ field: 'sort', parameter: '$where' },
				{ field: 'sort', parameter: 'constructor' },
				{ field: 'projection', parameter: '$where' },
				{ field: 'projection', parameter: 'constructor' },
			])('rejects $parameter bound to a $field field name', async ({ field, parameter }) => {
				mockFindCursor();

				await expect(
					node.execute.call(
						mockQueryOperation('find', {
							[field]: '{ "$1": 1 }',
							[`${field}Parameters`]: [parameter],
						}),
					),
				).rejects.toThrow('is not a valid field name');
			});
		});

		it('groups insert items by collection and uses insertMany per group', async () => {
			const insertOneSpy = vi.spyOn(Collection.prototype, 'insertOne');
			const insertManySpy = vi.spyOn(Collection.prototype, 'insertMany');
			insertManySpy.mockResolvedValue({
				acknowledged: true,
				insertedCount: 1,
				insertedIds: { 0: new ObjectId() },
			});

			await node.execute.call(mockExecuteFunctions(1.3, 'insert'));

			// Each item goes to a different collection → 3 groups → 3 insertMany calls
			expect(collectionNames(collectionSpy)).toEqual([
				'collection-1',
				'collection-2',
				'collection-3',
			]);
			expect(insertManySpy).toHaveBeenCalledTimes(3);
			expect(insertOneSpy).not.toHaveBeenCalled();
		});

		it('uses a single insertMany when all items share the same collection', async () => {
			const insertManySpy = vi.spyOn(Collection.prototype, 'insertMany');
			insertManySpy.mockResolvedValue({
				acknowledged: true,
				insertedCount: 3,
				insertedIds: Object.fromEntries(
					[new ObjectId(), new ObjectId(), new ObjectId()].map((id, index) => [index, id]),
				),
			});

			const sameCollectionMock = mockExecuteFunctions(1.3, 'insert');
			sameCollectionMock.getNodeParameter.mockImplementation(
				(parameterName: string, _itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
					switch (parameterName) {
						case 'operation':
							return 'insert';
						case 'collection':
							return 'shared-collection';
						case 'fields':
							return 'id,value';
						case 'options.useDotNotation':
							return false;
						case 'options.dateFields':
							return '';
						default:
							return fallbackValue;
					}
				},
			);

			await node.execute.call(sameCollectionMock);

			expect(insertManySpy).toHaveBeenCalledTimes(1);
			expect(insertManySpy).toHaveBeenCalledWith(expect.arrayContaining([expect.any(Object)]));
		});

		it('pairs each insert output item to its input item', async () => {
			const insertManySpy = vi.spyOn(Collection.prototype, 'insertMany');
			insertManySpy.mockResolvedValue({
				acknowledged: true,
				insertedCount: 1,
				insertedIds: { 0: new ObjectId() },
			});

			const [items] = await node.execute.call(mockExecuteFunctions(1.3, 'insert'));

			expect(items[0].pairedItem).toEqual({ item: 0 });
			expect(items[1].pairedItem).toEqual({ item: 1 });
			expect(items[2].pairedItem).toEqual({ item: 2 });
		});

		it('preserves input order when insert items span multiple collections', async () => {
			// items[0] → col1, items[1] → col2, items[2] → col1
			// groups: {col1: [0,2], col2: [1]} — without sort output would be [0,2,1]
			const interleavedItems = [
				{ json: { id: '1', value: 'first', collection: 'col1' } },
				{ json: { id: '2', value: 'second', collection: 'col2' } },
				{ json: { id: '3', value: 'third', collection: 'col1' } },
			];

			const insertManySpy = vi.spyOn(Collection.prototype, 'insertMany');
			insertManySpy
				.mockResolvedValueOnce({
					acknowledged: true,
					insertedCount: 2,
					insertedIds: { 0: new ObjectId(), 1: new ObjectId() },
				})
				.mockResolvedValueOnce({
					acknowledged: true,
					insertedCount: 1,
					insertedIds: { 0: new ObjectId() },
				});

			const mock = mockExecuteFunctions(1.3, 'insert');
			mock.getInputData.mockReturnValue(interleavedItems);
			mock.getNodeParameter.mockImplementation(
				(parameterName: string, itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
					switch (parameterName) {
						case 'operation':
							return 'insert';
						case 'collection':
							return interleavedItems[itemIndex].json.collection;
						case 'fields':
							return 'id,value';
						case 'options.useDotNotation':
							return false;
						case 'options.dateFields':
							return '';
						default:
							return fallbackValue;
					}
				},
			);

			const [items] = await node.execute.call(mock);

			expect(items[0].pairedItem).toEqual({ item: 0 });
			expect(items[1].pairedItem).toEqual({ item: 1 });
			expect(items[2].pairedItem).toEqual({ item: 2 });
		});

		it('resolves update collections against each input item', async () => {
			const updateOneSpy = vi.spyOn(Collection.prototype, 'updateOne');
			updateOneSpy.mockResolvedValue({
				acknowledged: true,
				matchedCount: 1,
				modifiedCount: 1,
				upsertedCount: 0,
				upsertedId: null,
			});

			await node.execute.call(mockExecuteFunctions(1.3, 'update'));

			expect(collectionNames(collectionSpy)).toEqual([
				'collection-1',
				'collection-2',
				'collection-3',
			]);
			expect(updateOneSpy).toHaveBeenCalledTimes(3);
		});

		it('pairs each update output item to its input item', async () => {
			const updateOneSpy = vi.spyOn(Collection.prototype, 'updateOne');
			updateOneSpy.mockResolvedValue({
				acknowledged: true,
				matchedCount: 1,
				modifiedCount: 1,
				upsertedCount: 0,
				upsertedId: null,
			});

			const [items] = await node.execute.call(mockExecuteFunctions(1.3, 'update'));

			expect(items[0].pairedItem).toEqual({ item: 0 });
			expect(items[1].pairedItem).toEqual({ item: 1 });
			expect(items[2].pairedItem).toEqual({ item: 2 });
		});

		it('resolves find-and-update collections against each input item', async () => {
			const findOneAndUpdateSpy = vi.spyOn(Collection.prototype, 'findOneAndUpdate');
			findOneAndUpdateSpy.mockResolvedValue(null);

			await node.execute.call(mockExecuteFunctions(1.3, 'findOneAndUpdate'));

			expect(collectionNames(collectionSpy)).toEqual([
				'collection-1',
				'collection-2',
				'collection-3',
			]);
			expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(3);
		});

		it('pairs each find-and-update output item to its input item', async () => {
			const findOneAndUpdateSpy = vi.spyOn(Collection.prototype, 'findOneAndUpdate');
			findOneAndUpdateSpy.mockResolvedValue(null);

			const [items] = await node.execute.call(mockExecuteFunctions(1.3, 'findOneAndUpdate'));

			expect(items[0].pairedItem).toEqual({ item: 0 });
			expect(items[1].pairedItem).toEqual({ item: 1 });
			expect(items[2].pairedItem).toEqual({ item: 2 });
		});

		it('resolves find-and-replace collections against each input item', async () => {
			const findOneAndReplaceSpy = vi.spyOn(Collection.prototype, 'findOneAndReplace');
			findOneAndReplaceSpy.mockResolvedValue(null);

			await node.execute.call(mockExecuteFunctions(1.3, 'findOneAndReplace'));

			expect(collectionNames(collectionSpy)).toEqual([
				'collection-1',
				'collection-2',
				'collection-3',
			]);
			expect(findOneAndReplaceSpy).toHaveBeenCalledTimes(3);
		});

		it('pairs each find-and-replace output item to its input item', async () => {
			const findOneAndReplaceSpy = vi.spyOn(Collection.prototype, 'findOneAndReplace');
			findOneAndReplaceSpy.mockResolvedValue(null);

			const [items] = await node.execute.call(mockExecuteFunctions(1.3, 'findOneAndReplace'));

			expect(items[0].pairedItem).toEqual({ item: 0 });
			expect(items[1].pairedItem).toEqual({ item: 1 });
			expect(items[2].pairedItem).toEqual({ item: 2 });
		});

		describe.each(['findOneAndReplace', 'findOneAndUpdate', 'update'])(
			'%s: non-scalar updateKey value',
			(operation) => {
				const itemsWithObjectKey = [
					{ json: { id: { $regex: '^a' }, value: 'x', collection: 'col1' } },
				];

				function mockObjectKey(continueOnFail: boolean) {
					const mock = mockExecuteFunctions(1.3, operation);
					mock.getInputData.mockReturnValue(itemsWithObjectKey);
					mock.continueOnFail.mockReturnValue(continueOnFail);
					mock.getNodeParameter.mockImplementation(
						(parameterName: string, _itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
							switch (parameterName) {
								case 'operation':
									return operation;
								case 'collection':
									return 'col1';
								case 'fields':
									return 'value';
								case 'updateKey':
									return 'id';
								case 'upsert':
									return false;
								case 'options.useDotNotation':
									return false;
								case 'options.dateFields':
									return '';
								default:
									return fallbackValue;
							}
						},
					);
					return mock;
				}

				it('throws NodeOperationError when continueOnFail is off', async () => {
					await expect(node.execute.call(mockObjectKey(false))).rejects.toThrow(
						/must be a string, number, boolean, or date/,
					);
				});

				it('pushes error item with pairedItem when continueOnFail is on', async () => {
					const [items] = await node.execute.call(mockObjectKey(true));
					expect(items).toHaveLength(1);
					expect(items[0].json.error).toMatch(/must be a string, number, boolean, or date/);
					expect(items[0].pairedItem).toEqual({ item: 0 });
				});

				it('does not invoke the driver for the affected item', async () => {
					const findOneAndReplaceSpy = vi.spyOn(Collection.prototype, 'findOneAndReplace');
					const findOneAndUpdateSpy = vi.spyOn(Collection.prototype, 'findOneAndUpdate');
					const updateOneSpy = vi.spyOn(Collection.prototype, 'updateOne');
					findOneAndReplaceSpy.mockResolvedValue(null);
					findOneAndUpdateSpy.mockResolvedValue(null);
					updateOneSpy.mockResolvedValue({
						acknowledged: true,
						matchedCount: 0,
						modifiedCount: 0,
						upsertedCount: 0,
						upsertedId: null,
					});

					await node.execute.call(mockObjectKey(true));

					expect(findOneAndReplaceSpy).not.toHaveBeenCalled();
					expect(findOneAndUpdateSpy).not.toHaveBeenCalled();
					expect(updateOneSpy).not.toHaveBeenCalled();
				});
			},
		);

		describe.each([
			['findOneAndReplace', 1.3],
			['findOneAndUpdate', 1.3],
			['update', 1.3],
			['findOneAndReplace', 1.2],
			['findOneAndUpdate', 1.2],
			['update', 1.2],
			['findOneAndUpdate', 1.5],
			['update', 1.5],
		] as const)(
			'%s (v%s): update key that would match more than one document',
			(operation, version) => {
				function mockUnsafeKey(updateKey: string, json: IDataObject) {
					const mock = mockExecuteFunctions(version, operation);
					mock.getInputData.mockReturnValue([{ json }]);
					mock.getNodeParameter.mockImplementation(
						(parameterName: string, _itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
							switch (parameterName) {
								case 'operation':
									return operation;
								case 'collection':
									return 'col1';
								case 'fields':
									return 'value';
								case 'updateKey':
									return updateKey;
								case 'upsert':
									return true;
								case 'options.useDotNotation':
									return false;
								case 'options.dateFields':
									return '';
								default:
									return fallbackValue;
							}
						},
					);
					return mock;
				}

				function spyOnWrites() {
					return [
						vi.spyOn(Collection.prototype, 'findOneAndReplace').mockResolvedValue(null),
						vi.spyOn(Collection.prototype, 'findOneAndUpdate').mockResolvedValue(null),
						vi.spyOn(Collection.prototype, 'updateOne').mockResolvedValue({} as never),
						vi.spyOn(Collection.prototype, 'bulkWrite').mockResolvedValue({} as never),
					];
				}

				it.each([
					['a null match value', 'id', { id: null, value: 'x' }],
					['an empty update key', '', { value: 'x' }],
					['an operator as the update key', '$expr', { $expr: true, value: 'x' }],
				])('rejects %s without writing', async (_label, updateKey, json) => {
					const writes = spyOnWrites();

					await expect(node.execute.call(mockUnsafeKey(updateKey, json))).rejects.toThrow();

					for (const write of writes) {
						expect(write).not.toHaveBeenCalled();
					}
				});

				it('rejects a null _id without writing', async () => {
					const writes = spyOnWrites();

					await expect(
						node.execute.call(mockUnsafeKey('_id', { _id: null, value: 'x' })),
					).rejects.toThrow();

					for (const write of writes) {
						expect(write).not.toHaveBeenCalled();
					}
				});
			},
		);

		it('filters find-and-replace by the flat dotted update key when useDotNotation is on', async () => {
			const findOneAndReplaceSpy = vi
				.spyOn(Collection.prototype, 'findOneAndReplace')
				.mockResolvedValue(null);
			const mock = mockExecuteFunctions(1.3, 'findOneAndReplace');
			mock.getInputData.mockReturnValue([{ json: { 'user.id': 'u-1', value: 'x' } }]);
			mock.getNodeParameter.mockImplementation(
				(parameterName: string, _itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
					switch (parameterName) {
						case 'operation':
							return 'findOneAndReplace';
						case 'collection':
							return 'col1';
						case 'fields':
							return 'value';
						case 'updateKey':
							return 'user.id';
						case 'upsert':
							return false;
						case 'options.useDotNotation':
							return true;
						case 'options.dateFields':
							return '';
						default:
							return fallbackValue;
					}
				},
			);

			await node.execute.call(mock);

			expect(findOneAndReplaceSpy).toHaveBeenCalledWith(
				{ 'user.id': 'u-1' },
				{ user: { id: 'u-1' }, value: 'x' },
				undefined,
			);
		});

		describe.each(['findOneAndReplace', 'findOneAndUpdate', 'update'])(
			'%s: item missing the updateKey field',
			(operation) => {
				const itemsMissingKey = [{ json: { value: 'no-id-field', collection: 'col1' } }];

				function mockMissingKey(continueOnFail: boolean) {
					const mock = mockExecuteFunctions(1.3, operation);
					mock.getInputData.mockReturnValue(itemsMissingKey);
					mock.continueOnFail.mockReturnValue(continueOnFail);
					mock.getNodeParameter.mockImplementation(
						(parameterName: string, _itemIndex = 0, fallbackValue?: NodeParameterValueType) => {
							switch (parameterName) {
								case 'operation':
									return operation;
								case 'collection':
									return 'col1';
								case 'fields':
									return 'value';
								case 'updateKey':
									return 'id';
								case 'upsert':
									return false;
								case 'options.useDotNotation':
									return false;
								case 'options.dateFields':
									return '';
								default:
									return fallbackValue;
							}
						},
					);
					return mock;
				}

				// The !item check fires before any DB call, so no collection spy is needed
				it('throws NodeOperationError when continueOnFail is off', async () => {
					await expect(node.execute.call(mockMissingKey(false))).rejects.toThrow(
						'Item is missing the updateKey field',
					);
				});

				it('pushes error item with pairedItem when continueOnFail is on', async () => {
					const [items] = await node.execute.call(mockMissingKey(true));
					expect(items).toHaveLength(1);
					expect(items[0].json.error).toBe('Item is missing the updateKey field');
					expect(items[0].pairedItem).toEqual({ item: 0 });
				});
			},
		);
	});

	describe('document operations in version 1.2', () => {
		let collectionSpy: MockInstance;
		const node = new MongoDb();

		beforeEach(() => {
			collectionSpy = vi.spyOn(Db.prototype, 'collection');
		});

		afterEach(() => {
			collectionSpy.mockRestore();
			vi.clearAllMocks();
		});

		it('keeps insert using the first item collection', async () => {
			const insertOneSpy = vi.spyOn(Collection.prototype, 'insertOne');
			const insertManySpy = vi.spyOn(Collection.prototype, 'insertMany');
			insertManySpy.mockResolvedValue({
				acknowledged: true,
				insertedCount: 3,
				insertedIds: Object.fromEntries(
					[new ObjectId(), new ObjectId(), new ObjectId()].map((id, index) => [index, id]),
				),
			});

			await node.execute.call(mockExecuteFunctions(1.2, 'insert'));

			expect(collectionNames(collectionSpy)).toEqual(['collection-1']);
			expect(insertManySpy).toHaveBeenCalledTimes(1);
			expect(insertOneSpy).not.toHaveBeenCalled();
		});

		it('pairs all insert output items to all input items as fallback', async () => {
			const insertManySpy = vi.spyOn(Collection.prototype, 'insertMany');
			insertManySpy.mockResolvedValue({
				acknowledged: true,
				insertedCount: 3,
				insertedIds: Object.fromEntries(
					[new ObjectId(), new ObjectId(), new ObjectId()].map((id, index) => [index, id]),
				),
			});

			const [items] = await node.execute.call(mockExecuteFunctions(1.2, 'insert'));

			const fallbackPairedItems = [{ item: 0 }, { item: 1 }, { item: 2 }];
			expect(items[0].pairedItem).toEqual(fallbackPairedItems);
			expect(items[1].pairedItem).toEqual(fallbackPairedItems);
			expect(items[2].pairedItem).toEqual(fallbackPairedItems);
		});

		it('keeps update using the first item collection', async () => {
			const updateOneSpy = vi.spyOn(Collection.prototype, 'updateOne');
			updateOneSpy.mockResolvedValue({
				acknowledged: true,
				matchedCount: 1,
				modifiedCount: 1,
				upsertedCount: 0,
				upsertedId: null,
			});

			await node.execute.call(mockExecuteFunctions(1.2, 'update'));

			expect(collectionNames(collectionSpy)).toEqual([
				'collection-1',
				'collection-1',
				'collection-1',
			]);
			expect(updateOneSpy).toHaveBeenCalledTimes(3);
		});

		it('pairs all update output items to all input items as fallback', async () => {
			const updateOneSpy = vi.spyOn(Collection.prototype, 'updateOne');
			updateOneSpy.mockResolvedValue({
				acknowledged: true,
				matchedCount: 1,
				modifiedCount: 1,
				upsertedCount: 0,
				upsertedId: null,
			});

			const [items] = await node.execute.call(mockExecuteFunctions(1.2, 'update'));

			const fallbackPairedItems = [{ item: 0 }, { item: 1 }, { item: 2 }];
			expect(items[0].pairedItem).toEqual(fallbackPairedItems);
			expect(items[1].pairedItem).toEqual(fallbackPairedItems);
			expect(items[2].pairedItem).toEqual(fallbackPairedItems);
		});

		it('pairs all find-and-update output items to all input items as fallback', async () => {
			const findOneAndUpdateSpy = vi.spyOn(Collection.prototype, 'findOneAndUpdate');
			findOneAndUpdateSpy.mockResolvedValue(null);

			const [items] = await node.execute.call(mockExecuteFunctions(1.2, 'findOneAndUpdate'));

			const fallbackPairedItems = [{ item: 0 }, { item: 1 }, { item: 2 }];
			expect(items[0].pairedItem).toEqual(fallbackPairedItems);
			expect(items[1].pairedItem).toEqual(fallbackPairedItems);
			expect(items[2].pairedItem).toEqual(fallbackPairedItems);
		});

		it('pairs all find-and-replace output items to all input items as fallback', async () => {
			const findOneAndReplaceSpy = vi.spyOn(Collection.prototype, 'findOneAndReplace');
			findOneAndReplaceSpy.mockResolvedValue(null);

			const [items] = await node.execute.call(mockExecuteFunctions(1.2, 'findOneAndReplace'));

			const fallbackPairedItems = [{ item: 0 }, { item: 1 }, { item: 2 }];
			expect(items[0].pairedItem).toEqual(fallbackPairedItems);
			expect(items[1].pairedItem).toEqual(fallbackPairedItems);
			expect(items[2].pairedItem).toEqual(fallbackPairedItems);
		});
	});

	describe('createSearchIndex operation', () => {
		// Direct method replacement (not vi.spyOn) so the recorded calls survive
		// the per-test `restoreMocks` reset in the vitest config.
		const calls: unknown[][] = [];
		const original = Collection.prototype.createSearchIndex;
		beforeAll(() => {
			Collection.prototype.createSearchIndex = async function (...args: unknown[]) {
				calls.push(args);
				return searchIndexName;
			} as typeof Collection.prototype.createSearchIndex;
		});
		afterAll(() => {
			Collection.prototype.createSearchIndex = original;
		});

		testHarness.setupTest(
			buildWorkflow({
				parameters: {
					operation: 'createSearchIndex',
					resource: 'searchIndexes',
					collection: 'foo',
					indexType: 'vectorSearch',
					indexDefinition: JSON.stringify({ mappings: {} }),
					indexNameRequired: searchIndexName,
				},
				expectedResult: [{ json: { indexName: searchIndexName } }],
			}),
		);

		it('calls the spy with the expected arguments', function () {
			expect(calls[0]).toEqual([
				{
					name: searchIndexName,
					definition: { mappings: {} },
					type: 'vectorSearch',
				},
			]);
		});
	});

	describe('listSearchIndexes operation', () => {
		describe('no index name provided', function () {
			const calls: unknown[][] = [];
			const original = Collection.prototype.listSearchIndexes;
			beforeAll(() => {
				Collection.prototype.listSearchIndexes = function (...args: unknown[]) {
					calls.push(args);
					return { toArray: async () => await Promise.resolve([]) } as never;
				} as typeof Collection.prototype.listSearchIndexes;
			});
			afterAll(() => {
				Collection.prototype.listSearchIndexes = original;
			});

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
				expect(calls[0]).toEqual([]);
			});
		});

		describe('index name provided', function () {
			const calls: unknown[][] = [];
			const original = Collection.prototype.listSearchIndexes;
			beforeAll(() => {
				Collection.prototype.listSearchIndexes = function (...args: unknown[]) {
					calls.push(args);
					return { toArray: async () => await Promise.resolve([]) } as never;
				} as typeof Collection.prototype.listSearchIndexes;
			});
			afterAll(() => {
				Collection.prototype.listSearchIndexes = original;
			});

			testHarness.setupTest(
				buildWorkflow({
					parameters: {
						resource: 'searchIndexes',
						operation: 'listSearchIndexes',
						collection: 'foo',
						indexName: searchIndexName,
					},
					expectedResult: [],
				}),
			);

			it('calls the spy with the expected arguments', function () {
				expect(calls[0]).toEqual([searchIndexName]);
			});
		});

		describe('return values are transformed into the expected return type', function () {
			const original = Collection.prototype.listSearchIndexes;
			beforeAll(() => {
				Collection.prototype.listSearchIndexes = function () {
					return {
						toArray: async () =>
							await Promise.resolve([{ name: searchIndexName }, { name: 'my-index-2' }]),
					} as never;
				} as typeof Collection.prototype.listSearchIndexes;
			});
			afterAll(() => {
				Collection.prototype.listSearchIndexes = original;
			});

			testHarness.setupTest(
				buildWorkflow({
					parameters: {
						operation: 'listSearchIndexes',
						resource: 'searchIndexes',
						collection: 'foo',
						indexName: searchIndexName,
					},
					expectedResult: [
						{
							json: { name: searchIndexName },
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
		const calls: unknown[][] = [];
		const original = Collection.prototype.dropSearchIndex;
		beforeAll(() => {
			Collection.prototype.dropSearchIndex = async function (...args: unknown[]) {
				calls.push(args);
				return undefined;
			} as typeof Collection.prototype.dropSearchIndex;
		});
		afterAll(() => {
			Collection.prototype.dropSearchIndex = original;
		});

		testHarness.setupTest(
			buildWorkflow({
				parameters: {
					operation: 'dropSearchIndex',
					resource: 'searchIndexes',
					collection: 'foo',
					indexNameRequired: searchIndexName,
				},
				expectedResult: [searchIndexOperationResult(searchIndexName)],
			}),
		);

		it('calls the spy with the expected arguments', function () {
			expect(calls[0]).toEqual([searchIndexName]);
		});
	});

	describe('updateSearchIndex operation', () => {
		const calls: unknown[][] = [];
		const original = Collection.prototype.updateSearchIndex;
		beforeAll(() => {
			Collection.prototype.updateSearchIndex = async function (...args: unknown[]) {
				calls.push(args);
				return undefined;
			} as typeof Collection.prototype.updateSearchIndex;
		});
		afterAll(() => {
			Collection.prototype.updateSearchIndex = original;
		});

		testHarness.setupTest(
			buildWorkflow({
				parameters: {
					operation: 'updateSearchIndex',
					resource: 'searchIndexes',
					collection: 'foo',
					indexNameRequired: searchIndexName,
					indexDefinition: JSON.stringify({
						mappings: {
							dynamic: true,
						},
					}),
				},
				expectedResult: [searchIndexOperationResult(searchIndexName)],
			}),
		);

		it('calls the spy with the expected arguments', function () {
			expect(calls[0]).toEqual([searchIndexName, { mappings: { dynamic: true } }]);
		});
	});
});
