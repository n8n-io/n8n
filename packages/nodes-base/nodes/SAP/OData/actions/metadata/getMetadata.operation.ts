import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { MetadataSchemaCache } from '../../helpers/MetadataSchema';

import { resolveServicePath } from '../../helpers/ServicePathResolver';

import { sapODataApiRequest } from '../../transport/SapRequest';

/** The raw $metadata XML; the document also fills the metadata cache of this connection */
export async function fetchMetadataXml(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const response = (await sapODataApiRequest.call(
		context,
		'GET',
		'/$metadata',
		{},
		{},
		undefined,
		{},
		servicePath,
		undefined,
		itemIndex,
	)) as string | Record<string, unknown>;
	if (typeof response === 'string')
		await MetadataSchemaCache.storeXml(context, response, itemIndex, servicePath);
	const result: IDataObject = {
		_type: 'metadata',
		_format: 'xml',
		content: typeof response === 'string' ? response : JSON.stringify(response),
	};
	return [{ json: result, pairedItem: { item: itemIndex } }];
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await fetchMetadataXml(this, i);
}
