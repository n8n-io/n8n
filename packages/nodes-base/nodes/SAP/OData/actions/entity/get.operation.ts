import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { ODataVersionHelper, unwrapV4Value } from '../../helpers/ODataVersionHelper';

import { resolveServicePath } from '../../helpers/ServicePathResolver';
import {
	getEntitySet,
	getEntityKey,
	declaredKeyTypes,
	validateAndFormatKey,
	getQueryOptions,
	buildResourcePath,
	applyTypeConversion,
} from '../../helpers/StrategyHelpers';
import { sapODataApiRequest } from '../../transport/SapRequest';
import { toJsonResult } from '../helpers';

/**
 * The entity of a Get answer by its shape, whatever version was detected:
 * V2 wraps it as { d: entity }, V4 sends it as it is, also when the entity
 * has a property named value.
 */
function entityOf(response: Record<string, unknown>): unknown {
	const keys = Object.keys(response);
	const isV2Envelope =
		keys.length === 1 && keys[0] === 'd' && typeof response.d === 'object' && response.d !== null;
	return isV2Envelope ? response.d : unwrapV4Value(response);
}

async function executeGet(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	// Service path of this item: expressions may differ per item
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const entitySet = await getEntitySet(context, itemIndex);
	const odataVersion = await ODataVersionHelper.getODataVersion(context, servicePath, itemIndex);
	const entityKey = await getEntityKey(context, itemIndex, entitySet);
	const keyTypes = await declaredKeyTypes(context, itemIndex, entitySet, entityKey);
	const formattedKey = validateAndFormatKey(entityKey, context.getNode(), odataVersion, keyTypes);
	const query = getQueryOptions(context, itemIndex);
	// The count option belongs to Get Many; a single entity has no count
	delete query.$count;

	const response = (await sapODataApiRequest.call(
		context,
		'GET',
		buildResourcePath(entitySet, formattedKey),
		{},
		query,
		undefined,
		{},
		servicePath,
		undefined,
		itemIndex,
	)) as Record<string, unknown>;
	const converted = await applyTypeConversion(entityOf(response), context, itemIndex, {
		entitySet,
	});
	return toJsonResult(converted, itemIndex);
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeGet(this, i);
}
