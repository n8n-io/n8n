import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { ODataVersionHelper } from '../../helpers/ODataVersionHelper';

import { resolveServicePath } from '../../helpers/ServicePathResolver';
import {
	getEntitySet,
	getQueryOptions,
	buildResourcePath,
	applyTypeConversion,
} from '../../helpers/StrategyHelpers';
import { sapODataApiRequestAllItems } from '../../transport/SapRequest';
import { MAX_PAGES } from '../../transport/PaginationHandler';

async function executeGetAll(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	// Service path of this item: expressions may differ per item
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const entitySet = await getEntitySet(context, itemIndex);
	const returnAll = context.getNodeParameter('returnAll', itemIndex) as boolean;
	const odataVersion = await ODataVersionHelper.getODataVersion(context, servicePath, itemIndex);
	let query = getQueryOptions(context, itemIndex);

	// $count=true becomes $inlinecount=allpages (V2) or $count=true (V4); a
	// stored false is not sent at all
	const hasCountOption = query.$count === true;
	delete query.$count;
	if (hasCountOption) {
		query = ODataVersionHelper.getVersionSpecificParams(odataVersion, { ...query, count: true });
	}
	// Total count reported by the server; null when it did not report one
	let totalCount: number | undefined;

	// $top is never a user option: with Return All it is Batch Size, the page
	// size for $skip paging when the server sends no next link; without
	// Return All it is Limit. A $top or $skip left in a hand-edited workflow
	// is dropped, so Return All and Limit always win.
	const options = context.getNodeParameter('options', itemIndex, {}) as IDataObject;
	delete query.$top;
	delete query.$skip;
	let pageSize = 0;
	let limit = 0;
	if (returnAll) {
		if (options.batchSize) {
			query.$top = options.batchSize;
			pageSize = Number(options.batchSize);
		}
	} else {
		limit = context.getNodeParameter('limit', itemIndex) as number;
		query.$top = limit;
	}

	// Return All and Limit read the same way: rows by the shape of the response
	// (d.results of V2, value of V4), whatever version was detected. Limit
	// follows a next link when the server pages below it and stops at it.
	// The count comes with the first page and covers the whole result set.
	const onPage = (response: Record<string, unknown>, pageNumber: number) => {
		if (pageNumber === 1) totalCount = ODataVersionHelper.getTotalCount(response, odataVersion);
	};
	const result = await sapODataApiRequestAllItems.call(
		context,
		'GET',
		buildResourcePath(entitySet),
		{},
		query,
		limit,
		servicePath,
		hasCountOption ? onPage : undefined,
		pageSize > 0 ? pageSize : undefined,
		itemIndex,
	);

	let dataArray: IDataObject[];
	if (Array.isArray(result)) {
		dataArray = result;
	} else {
		// Return All promises everything: a run cut off by the page limit
		// fails instead of returning a silently truncated set
		if (returnAll && result.pageLimitReached) {
			throw new NodeOperationError(
				context.getNode(),
				`Return All stopped after ${MAX_PAGES} pages with ${result.data.length} items`,
				{ description: 'Increase Batch Size or narrow the result with $filter.', itemIndex },
			);
		}
		// The service sent the same rows again for $skip after a full page, so
		// the rows after that page cannot be reached by paging
		if (returnAll && result.skipIgnored) {
			throw new NodeOperationError(
				context.getNode(),
				'Return All stopped: the service ignores $skip',
				{
					description:
						'The service sent the same rows again for the next page. Turn off Batch Size so Return All reads without $top and $skip.',
					itemIndex,
				},
			);
		}
		dataArray = Array.isArray(result.data) ? result.data : [result.data];
	}

	// One conversion for all rows, so the schema is looked up once per input
	// item and not once per row
	const converted = await applyTypeConversion(dataArray, context, itemIndex, { entitySet });
	const output: INodeExecutionData[] = (Array.isArray(converted) ? converted : [converted]).map(
		(row: unknown) => ({
			json:
				typeof row === 'object' && row !== null
					? (row as IDataObject)
					: { value: row as string | number | boolean },
			pairedItem: { item: itemIndex },
		}),
	);
	if (hasCountOption) {
		// The count goes on each entity, not on an extra item that downstream
		// nodes would take for one more record; no entities, no count
		for (const item of output) item.json._count = totalCount ?? null;
	}
	return output;
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeGetAll(this, i);
}
