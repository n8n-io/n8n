import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { ODataVersionHelper } from '../../helpers/ODataVersionHelper';

import { resolveServicePath } from '../../helpers/ServicePathResolver';
import {
	getEntitySet,
	extractResult,
	validateAndParseJson,
	buildResourcePath,
	applyTypeConversion,
	prepareV2WriteData,
} from '../../helpers/StrategyHelpers';
import { sapWrite, withSapMessages, toJsonResult } from '../helpers';

async function executeCreate(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	// Service path of this item: expressions may differ per item
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const entitySet = await getEntitySet(context, itemIndex, true);
	const dataString = context.getNodeParameter('data', itemIndex) as string;
	let data = validateAndParseJson(dataString, 'Data', context.getNode());

	const odataVersion = await ODataVersionHelper.getODataVersion(context, servicePath, itemIndex);
	if (odataVersion === 'v2') {
		data = await prepareV2WriteData(data, context, itemIndex, entitySet);
	}

	const { response, headers } = await sapWrite(context, itemIndex, {
		method: 'POST',
		resource: buildResourcePath(entitySet),
		body: data,
		servicePath,
	});
	const result = extractResult(response);
	const converted = await applyTypeConversion(result, context, itemIndex, {
		entitySet,
	});
	return withSapMessages(toJsonResult(converted, itemIndex), headers, itemIndex);
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeCreate(this, i);
}
