import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';

import { resolveServicePath } from '../../helpers/ServicePathResolver';

import { sapODataApiRequest } from '../../transport/SapRequest';

/** The service document as the server sends it, with the entity set list unwrapped for V2 and V4 */
export async function fetchServiceDocument(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const response = (await sapODataApiRequest.call(
		context,
		'GET',
		'/',
		{},
		{},
		undefined,
		{},
		servicePath,
		undefined,
		itemIndex,
	)) as string | Record<string, unknown>;
	let result: IDataObject;
	if (typeof response === 'object' && (response as Record<string, unknown>).d) {
		const d = (response as Record<string, unknown>).d as Record<string, unknown>;
		if (d?.EntitySets) {
			result = {
				_type: 'serviceDocument',
				_version: 'v2',
				entitySets: d.EntitySets as IDataObject[],
			};
		} else {
			result = { _type: 'serviceDocument', _raw: true, ...response };
		}
	} else if (typeof response === 'object' && (response as Record<string, unknown>).value) {
		result = {
			_type: 'serviceDocument',
			_version: 'v4',
			value: (response as Record<string, unknown>).value as IDataObject[],
		};
	} else if (typeof response === 'object') {
		result = { _type: 'serviceDocument', _raw: true, ...response };
	} else {
		result = { _type: 'serviceDocument', _raw: true, content: response };
	}
	return [{ json: result, pairedItem: { item: itemIndex } }];
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await fetchServiceDocument(this, i);
}
