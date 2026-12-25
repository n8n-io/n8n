import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IDataObject, IExecuteFunctions, INode, INodeTypeBaseDescription } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { AwsS3V1 } from '../V1/AwsS3V1.node';
import * as V1Requests from '../V1/GenericFunctions';
import { AwsS3V2 } from '../V2/AwsS3V2.node';
import * as V2Requests from '../V2/GenericFunctions';

const baseDescription: INodeTypeBaseDescription = {
	displayName: 'AWS S3',
	name: 'awsS3',
	group: ['output'],
	description: 'Sends data to AWS S3',
};

const locationResponse = { LocationConstraint: { _: 'eu-central-1' } };

const versions = [
	{
		name: 'V1',
		node: new AwsS3V1(baseDescription),
		list: () => vi.spyOn(V1Requests, 'awsApiRequestSOAPAllItems'),
		request: () => vi.spyOn(V1Requests, 'awsApiRequestSOAP'),
	},
	{
		name: 'V2',
		node: new AwsS3V2(baseDescription),
		list: () => vi.spyOn(V2Requests, 'awsApiRequestRESTAllItems'),
		request: () => vi.spyOn(V2Requests, 'awsApiRequestREST'),
	},
];

const setup = (
	resource: string,
	operation: string,
	perItem: Array<Record<string, unknown>>,
): IExecuteFunctions => {
	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(perItem.map(() => ({ json: {} })));
	ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 2 }));
	ctx.getCredentials.mockResolvedValue({
		accessKeyId: 'test-key',
		secretAccessKey: 'test-secret',
		region: 'eu-central-1',
	});
	ctx.continueOnFail.mockReturnValue(false);
	ctx.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	ctx.helpers.constructExecutionMetaData.mockImplementation(constructExecutionMetaData);
	ctx.getNodeParameter.mockImplementation(((name: string, i: number, fallback?: unknown) => {
		if (name === 'resource') return resource;
		if (name === 'operation') return operation;
		if (name === 'authentication') return 'iam';
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);
	return ctx;
};

describe.each(versions)('AWS S3 $name: list parameters per item', ({ node, list, request }) => {
	let queries: IDataObject[];

	beforeEach(() => {
		vi.restoreAllMocks();
		queries = [];
		request().mockResolvedValue(locationResponse);
		// Copy the query when the call is made: the node builds it by mutation.
		list().mockImplementation(async (...args: unknown[]) => {
			queries.push({ ...(args[5] as IDataObject) });
			return [];
		});
	});

	it.each(['file', 'folder'])('%s getAll uses the folder key of each item', async (resource) => {
		const ctx = setup(resource, 'getAll', [
			{ bucketName: 'bucket', returnAll: true, options: { folderKey: 'invoices/' } },
			{ bucketName: 'bucket', returnAll: true, options: { folderKey: 'receipts/' } },
			{ bucketName: 'bucket', returnAll: true, options: {} },
		]);

		await node.execute.call(ctx);

		expect(queries.map((query) => query.prefix)).toEqual(['invoices/', 'receipts/', undefined]);
	});

	it('getAll does not apply one item’s limit to the next item', async () => {
		const ctx = setup('file', 'getAll', [
			{ bucketName: 'bucket', returnAll: false, limit: 5, options: {} },
			{ bucketName: 'bucket', returnAll: false, limit: 10, options: {} },
			{ bucketName: 'bucket', returnAll: true, options: {} },
		]);

		await node.execute.call(ctx);

		expect(queries.map((query) => query.limit)).toEqual([5, 10, undefined]);
	});

	it('bucket search uses the prefix of each item', async () => {
		const ctx = setup('bucket', 'search', [
			{ bucketName: 'bucket', returnAll: true, additionalFields: { prefix: 'a/' } },
			{ bucketName: 'bucket', returnAll: true, additionalFields: {} },
		]);

		await node.execute.call(ctx);

		expect(queries.map((query) => query.prefix)).toEqual(['a/', undefined]);
	});
});
