import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import {
	listProperties,
	lookupKeyProperties,
	qualifyTypeName,
	resolveStructuredType,
} from '../../helpers/MetadataSchema';

import { getEntitySet } from '../../helpers/StrategyHelpers';

import { metadataDocument } from '../helpers';

/** Properties, keys and navigation properties of one entity set's type, base types included */
async function executeGetEntityType(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const entitySet = await getEntitySet(context, itemIndex);
	const { schema } = await metadataDocument(context, itemIndex);
	const typeRef = schema.entitySets[entitySet];
	const type = typeRef ? resolveStructuredType(schema, typeRef) : undefined;
	if (!typeRef || !type) {
		throw new NodeOperationError(
			context.getNode(),
			`Entity set ${entitySet} is not declared in the service $metadata`,
			{
				description: `Declared entity sets: ${Object.keys(schema.entitySets).sort().join(', ') || 'none'}`,
			},
		);
	}
	const keys = lookupKeyProperties(schema, type);
	const result: IDataObject = {
		entitySet,
		entityType: qualifyTypeName(schema, typeRef),
		keys,
		properties: listProperties(schema, type).map((property) => ({
			name: property.name,
			type: property.type,
			nullable: property.facets?.nullable ?? true,
			...(property.facets?.maxLength !== undefined ? { maxLength: property.facets.maxLength } : {}),
			...(property.facets?.precision !== undefined ? { precision: property.facets.precision } : {}),
			...(property.facets?.scale !== undefined ? { scale: property.facets.scale } : {}),
			isKey: keys.includes(property.name),
			...(property.declaredBy ? { declaredBy: property.declaredBy } : {}),
		})),
		navigation: listProperties(schema, type, 'navigation').map((property) => ({
			name: property.name,
			type: property.type,
			...(property.declaredBy ? { declaredBy: property.declaredBy } : {}),
		})),
	};
	return [{ json: result, pairedItem: { item: itemIndex } }];
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeGetEntityType(this, i);
}
