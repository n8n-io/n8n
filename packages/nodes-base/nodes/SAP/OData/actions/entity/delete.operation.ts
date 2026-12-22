import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { ODataVersionHelper } from '../../helpers/ODataVersionHelper';

import { resolveServicePath } from '../../helpers/ServicePathResolver';
import {
	getEntitySet,
	getEntityKey,
	declaredKeyTypes,
	validateAndFormatKey,
	buildResourcePath,
} from '../../helpers/StrategyHelpers';
import { sapWrite, withSapMessages, ifMatchHeader } from '../helpers';

async function executeDelete(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	// Service path of this item: expressions may differ per item
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const entitySet = await getEntitySet(context, itemIndex, true);
	const entityKey = await getEntityKey(context, itemIndex, entitySet, true);
	const odataVersion = await ODataVersionHelper.getODataVersion(context, servicePath, itemIndex);
	const keyTypes = await declaredKeyTypes(context, itemIndex, entitySet, entityKey);
	const formattedKey = validateAndFormatKey(entityKey, context.getNode(), odataVersion, keyTypes);

	const requestOptions: IDataObject = ifMatchHeader(context, itemIndex);

	const { headers } = await sapWrite(context, itemIndex, {
		method: 'DELETE',
		resource: buildResourcePath(entitySet, formattedKey),
		options: requestOptions,
		servicePath,
	});
	return withSapMessages(
		[{ json: { success: true }, pairedItem: { item: itemIndex } }],
		headers,
		itemIndex,
	);
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeDelete(this, i);
}
