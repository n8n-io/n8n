import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { sanitizeErrorMessage } from '../helpers/SecurityUtils';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

import { resolveServicePath } from '../helpers/ServicePathResolver';

import { getSapCredentialInfo } from '../helpers/CredentialResolver';
import { metadataDocument as loadMetadataDocument } from '../transport/MetadataLoader';
import { CacheManager } from '../helpers/CacheManager';
import { SapGatewayCompat } from '../helpers/SapGatewayCompat';

/**
 * Clear Cache: forget the SAP session (cookies, CSRF token) and the
 * metadata, with the OData version read from it, of every connection this
 * run addresses, plus the node's static-data caches. Nothing of other
 * connections, no server logout. An item whose path cannot be resolved is
 * left to the item loop, which reports it under the usual error handling.
 */
export async function clearConnectionCaches(
	context: IExecuteFunctions,
	itemCount: number,
): Promise<void> {
	let host = '';
	try {
		const { credentials } = await getSapCredentialInfo(context);
		host = String(credentials.host ?? '').replace(/\/$/, '');
	} catch {
		return;
	}
	await CacheManager.clearServiceCatalogs(context);
	const paths = new Set<string>();
	for (let i = 0; i < itemCount; i++) {
		try {
			paths.add(resolveServicePath(context, undefined, i));
		} catch {
			// Reported by the item loop
		}
	}
	for (const path of paths) {
		await SapGatewayCompat.clearSession(context, host, path);
		MetadataSchemaCache.invalidate(host, path);
	}
}

/**
 * Continue-on-Fail output item. With "Continue (using error output)" n8n
 * routes an item to the error output only if its json holds nothing but
 * error/message/details, so the diagnostics move under `details` there.
 * `item.error` is not an option: n8n then replaces the whole json with
 * `{ error: message }`. The regular Continue output keeps its flat fields.
 */
export function toErrorItem(
	context: IExecuteFunctions,
	itemIndex: number,
	message: string,
	contextMessage: string,
	statusCode: unknown = null,
	sapErrorCode: unknown = null,
	sapMessages?: unknown,
): INodeExecutionData {
	// An empty error would not be routed to the error output
	const error = message || 'Unknown error';
	// All messages of the SAP error container, only when SAP sent some. The
	// sap prefix keeps them apart from a field of the entity or the input.
	const details = {
		statusCode,
		sapErrorCode,
		context: contextMessage,
		...(Array.isArray(sapMessages) && sapMessages.length > 0 ? { sapMessages } : {}),
	};
	const json =
		context.getNode().onError === 'continueErrorOutput'
			? { error, details }
			: { error, ...details };
	return { json: json as IDataObject, pairedItem: { item: itemIndex } };
}

/** Description for the n8n error view: the hints of the thrown error, not only its message */
export function errorViewDescription(error: unknown, errorMessage: string): string {
	const thrown =
		error !== null && typeof error === 'object' ? (error as Record<string, unknown>) : {};
	const description =
		typeof thrown.description === 'string' && thrown.description
			? thrown.description
			: errorMessage;
	return sanitizeErrorMessage(description, 4000);
}

export function toJsonResult(data: unknown, itemIndex: number): INodeExecutionData[] {
	const jsonData: IDataObject =
		typeof data === 'object' && data !== null
			? (data as IDataObject)
			: { value: data as string | number | boolean };
	return [{ json: jsonData, pairedItem: { item: itemIndex } }];
}

/** Parsed $metadata of the item's service for the Metadata resource; fails before any other request without it */
export async function metadataDocument(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<Awaited<ReturnType<typeof loadMetadataDocument>>> {
	try {
		return await loadMetadataDocument(context, itemIndex);
	} catch (error) {
		// An answer of SAP, such as 401 or 403, keeps its status and SAP error
		// code; only the other failures need the wrapper
		if (error instanceof NodeApiError) throw error;
		const reason = error instanceof Error ? error.message : String(error);
		throw new NodeOperationError(context.getNode(), 'The service $metadata could not be read', {
			description: `This operation lists what $metadata declares. Reason: ${sanitizeErrorMessage(reason)}`,
		});
	}
}

export const byName = <T extends { name: string }>(a: T, b: T): number =>
	a.name.localeCompare(b.name);
