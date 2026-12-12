import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { listProperties, lookupKeyProperties, qualifyTypeName } from '../../helpers/MetadataSchema';

import { metadataDocument, byName } from '../helpers';

/** One item per entity set: entity type, key properties and property count */
async function executeGetEntitySets(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const { schema } = await metadataDocument(context, itemIndex);
	return Object.entries(schema.entitySets)
		.map(([name, typeRef]) => {
			const entityType = qualifyTypeName(schema, typeRef);
			const type = schema.types[entityType];
			return {
				name,
				entityType,
				keys: type ? lookupKeyProperties(schema, type) : [],
				properties: type ? listProperties(schema, type).length : 0,
			};
		})
		.sort(byName)
		.map((entry) => ({ json: entry as IDataObject, pairedItem: { item: itemIndex } }));
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeGetEntitySets(this, i);
}
