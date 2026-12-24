import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { ODataVersionHelper } from '../../helpers/ODataVersionHelper';

import { resolveServicePath } from '../../helpers/ServicePathResolver';
import {
	getEntitySet,
	getEntityKey,
	declaredKeyTypes,
	validateAndFormatKey,
	extractResult,
	validateAndParseJson,
	buildResourcePath,
	applyTypeConversion,
	prepareV2WriteData,
} from '../../helpers/StrategyHelpers';
import { sapWrite, withSapMessages, isEmptyResult, toJsonResult, ifMatchHeader } from '../helpers';

async function executeUpdate(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	// Service path of this item: expressions may differ per item
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const entitySet = await getEntitySet(context, itemIndex, true);
	const entityKey = await getEntityKey(context, itemIndex, entitySet, true);
	const dataString = context.getNodeParameter('data', itemIndex) as string;
	const odataVersion = await ODataVersionHelper.getODataVersion(context, servicePath, itemIndex);
	const keyTypes = await declaredKeyTypes(context, itemIndex, entitySet, entityKey);
	const formattedKey = validateAndFormatKey(entityKey, context.getNode(), odataVersion, keyTypes);
	let data = validateAndParseJson(dataString, 'Data', context.getNode());

	if (odataVersion === 'v2') {
		data = await prepareV2WriteData(data, context, itemIndex, entitySet);
	}

	const requestOptions: IDataObject = ifMatchHeader(context, itemIndex);

	const { response, headers } = await sapWrite(context, itemIndex, {
		method: 'PATCH',
		resource: buildResourcePath(entitySet, formattedKey),
		body: data,
		options: requestOptions,
		servicePath,
	});
	// A 204 arrives as an empty body; the item then says success
	const extracted = extractResult(response);
	const result = isEmptyResult(extracted) ? { success: true } : extracted;
	const converted = await applyTypeConversion(result, context, itemIndex, {
		entitySet,
	});
	return withSapMessages(toJsonResult(converted, itemIndex), headers, itemIndex);
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeUpdate(this, i);
}
