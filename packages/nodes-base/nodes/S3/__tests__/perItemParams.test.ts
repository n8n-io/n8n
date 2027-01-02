import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IDataObject, IExecuteFunctions, INode } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import * as GenericFunctions from '../GenericFunctions';
import { S3 } from '../S3.node';

const run = async (
	resource: string,
	operation: string,
	perItem: Array<Record<string, unknown>>,
): Promise<IDataObject[]> => {
	const queries: IDataObject[] = [];
	vi.spyOn(GenericFunctions, 's3ApiRequestSOAP').mockResolvedValue({
		LocationConstraint: { _: 'eu-central-1' },
	});
	// Copy the query when the call is made: the node builds it by mutation.
	vi.spyOn(GenericFunctions, 's3ApiRequestSOAPAllItems').mockImplementation(async (...args) => {
		queries.push({ ...args[5] });
		return [];
	});

	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(perItem.map(() => ({ json: {} })));
	ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 1 }));
	ctx.getCredentials.mockResolvedValue({
		endpoint: 'https://s3.example.com',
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
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	await new S3().execute.call(ctx);
	return queries;
};

describe('S3 Node: list parameters per item', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it.each(['file', 'folder'])('%s getAll uses the folder key of each item', async (resource) => {
		const queries = await run(resource, 'getAll', [
			{ bucketName: 'bucket', returnAll: true, options: { folderKey: 'invoices/' } },
			{ bucketName: 'bucket', returnAll: true, options: { folderKey: 'receipts/' } },
			{ bucketName: 'bucket', returnAll: true, options: {} },
		]);

		expect(queries.map((query) => query.prefix)).toEqual(['invoices/', 'receipts/', undefined]);
	});

	it('getAll does not apply one item’s limit to the next item', async () => {
		const queries = await run('file', 'getAll', [
			{ bucketName: 'bucket', returnAll: false, limit: 5, options: {} },
			{ bucketName: 'bucket', returnAll: false, limit: 10, options: {} },
			{ bucketName: 'bucket', returnAll: true, options: {} },
		]);

		expect(queries.map((query) => query.limit)).toEqual([5, 10, undefined]);
	});

	it('bucket search uses the prefix of each item', async () => {
		const queries = await run('bucket', 'search', [
			{ bucketName: 'bucket', returnAll: true, additionalFields: { prefix: 'a/' } },
			{ bucketName: 'bucket', returnAll: true, additionalFields: { prefix: 'b/' } },
			{ bucketName: 'bucket', returnAll: true, additionalFields: {} },
		]);

		expect(queries.map((query) => query.prefix)).toEqual(['a/', 'b/', undefined]);
	});
});
