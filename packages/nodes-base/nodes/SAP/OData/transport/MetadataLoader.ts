import type {
	IMetadataLists,
	IODataSchema,
	MetadataFetch,
	SchemaContext,
} from '../helpers/MetadataSchema';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { sapODataApiRequest } from './SapRequest';

/** Reads $metadata of a service path through the SAP transport, with the connection options of the item */
export const fetchMetadata: MetadataFetch = async (context, servicePath, itemIndex) =>
	await sapODataApiRequest.call(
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
	);

/** Schema of the current service, null when it cannot be read (see MetadataSchemaCache.resolve) */
export async function resolveSchema(
	context: SchemaContext,
	itemIndex?: number,
): Promise<IODataSchema | null> {
	return await MetadataSchemaCache.resolve(context, fetchMetadata, itemIndex);
}

/** Schema and lists of the current service, throws when they cannot be read (see MetadataSchemaCache.document) */
export async function metadataDocument(
	context: SchemaContext,
	itemIndex?: number,
	servicePath?: string,
): Promise<{ schema: IODataSchema; lists: IMetadataLists }> {
	return await MetadataSchemaCache.document(context, fetchMetadata, itemIndex, servicePath);
}

/** Entity sets and callables of a service path for the editor dropdowns (see MetadataSchemaCache.lists) */
export async function metadataLists(
	context: SchemaContext,
	servicePath: string,
): Promise<IMetadataLists> {
	return await MetadataSchemaCache.lists(context, servicePath, fetchMetadata);
}
