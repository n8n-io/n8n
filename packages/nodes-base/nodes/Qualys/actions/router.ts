import {
	NodeApiError,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type JsonObject,
} from 'n8n-workflow';

import { OPERATIONS } from './operations';
import { buildQuery } from './query';
import { buildMetadata, extractRecords, flattenDetections } from './records';
import { findNextBatchUrl, qualysApiRequest } from '../transport';

/** Fail instead of paging without end. */
const MAX_PAGES = 2_000;

export async function router(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
	const returnData: INodeExecutionData[] = [];
	const itemCount = this.getInputData().length;

	for (let itemIndex = 0; itemIndex < itemCount; itemIndex++) {
		try {
			returnData.push(...(await executeList.call(this, itemIndex)));
		} catch (error) {
			if (this.continueOnFail()) {
				returnData.push({
					json: { error: (error as Error).message },
					pairedItem: { item: itemIndex },
				});
				continue;
			}

			if (error instanceof NodeOperationError) {
				throw error;
			}
			throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
		}
	}

	return [returnData];
}

async function executeList(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const operationName = this.getNodeParameter('operation', itemIndex) as string;
	const operation = OPERATIONS[operationName];
	if (!operation) {
		throw new NodeOperationError(this.getNode(), `Unsupported operation: ${operationName}`, {
			itemIndex,
		});
	}

	const returnAll = this.getNodeParameter('returnAll', itemIndex, false) as boolean;
	const limit = returnAll
		? Number.POSITIVE_INFINITY
		: Math.floor(Number(this.getNodeParameter('limit', itemIndex, 50)));
	if (!(limit > 0)) {
		throw new NodeOperationError(
			this.getNode(),
			'Limit must be greater than 0 unless Return All is enabled.',
			{ itemIndex },
		);
	}

	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
	const oneItemPerDetection =
		operationName === 'listDetections' &&
		this.getNodeParameter('itemGranularity', itemIndex, 'detection') === 'detection';

	const records: IDataObject[] = [];
	const pages: Array<{ body: IDataObject; metadata: IDataObject }> = [];
	const followedUrls = new Set<string>();

	let endpoint: string | undefined = operation.endpoint;
	let qs: IDataObject | undefined = buildQuery.call(this, operation, limit, itemIndex);

	while (endpoint && records.length < limit) {
		if (pages.length >= MAX_PAGES) {
			throw new NodeOperationError(
				this.getNode(),
				`Stopped after ${MAX_PAGES} requests without exhausting the result set. Narrow the query, or raise Batch Size so each request returns more records.`,
				{ itemIndex },
			);
		}

		const response = await qualysApiRequest.call(this, endpoint, qs, itemIndex);
		const { body } = response;
		const metadata = buildMetadata(response, endpoint, pages.length + 1);
		// Keep the page bodies only when they are the output.
		pages.push({ body: options.outputMode === 'raw' ? body : {}, metadata });

		const pageRecords = extractRecords(body, operation.recordPath);
		for (const record of oneItemPerDetection ? flattenDetections(pageRecords) : pageRecords) {
			records.push(record);
		}

		// The next-batch link already carries the query parameters.
		endpoint = findNextBatchUrl(body);
		qs = undefined;

		if (endpoint && records.length < limit && followedUrls.has(endpoint)) {
			throw new NodeOperationError(
				this.getNode(),
				'Qualys returned the same next-batch link twice, so paging stopped before the end of the results.',
				{ itemIndex },
			);
		}
		if (endpoint) followedUrls.add(endpoint);
	}

	const pairedItem = { item: itemIndex };

	if (options.outputMode === 'raw') {
		return [{ json: { operation: operationName, pagesFetched: pages.length, pages }, pairedItem }];
	}

	const metadata = options.includeMetadata
		? { _qualys: { ...pages.at(-1)?.metadata, pagesFetched: pages.length } }
		: {};

	return records
		.slice(0, limit)
		.map((record) => ({ json: { ...record, ...metadata }, pairedItem }));
}
