import { isRecord } from '@n8n/utils/is-record';
import type { IExecuteFunctions, INodeExecutionData, IDataObject, INode } from 'n8n-workflow';
import type { ODataValue } from '../helpers/ODataValueFormatter';
import { formatODataValue } from '../helpers/ODataValueFormatter';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { sapMessagesFromHeader, toSafeErrorPayload } from '../helpers/HttpStatus';
import { sanitizeErrorMessage } from '../helpers/SecurityUtils';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

import { resolveServicePath } from '../helpers/ServicePathResolver';

import { getSapCredentialInfo } from '../helpers/CredentialResolver';
import { metadataDocument as loadMetadataDocument } from '../transport/MetadataLoader';
import { CacheManager } from '../helpers/CacheManager';
import { SapGatewayCompat } from '../helpers/SapGatewayCompat';
import type { ITypeTarget } from '../helpers/StrategyHelpers';
import { applyTypeConversion, extractResult } from '../helpers/StrategyHelpers';
import { sapODataApiRequest } from '../transport/SapRequest';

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

/** An ETag the user gave for If-Match: a header value, printable ASCII only */
export function validateEtagHeader(etag: string, node: INode, field: string): string {
	if (!/^[\x20-\x7E]+$/.test(etag)) {
		throw new NodeOperationError(
			node,
			`${field} contains characters that are not allowed in a header`,
		);
	}
	return etag;
}

/**
 * Headers of a write response, collected for the sap-message header.
 * The collector is handed to sapODataApiRequest and called once after the
 * final success, so the headers belong to the response the items come from.
 */
function headerCollector(): {
	collect: (headers: Record<string, unknown>) => void;
	headers: () => Record<string, unknown> | undefined;
} {
	let seen: Record<string, unknown> | undefined;
	return {
		collect: (headers) => {
			seen = headers;
		},
		headers: () => seen,
	};
}

/**
 * Attach the messages of the sap-message header to every output item of a
 * write, after type conversion and JSON wrapping, as sapMessages: the same
 * field and element shape as on error items, and apart from the entity's
 * own properties, so an entity property named messages stays.
 */
export function withSapMessages(
	items: INodeExecutionData[],
	headers: Record<string, unknown> | undefined,
	itemIndex: number,
): INodeExecutionData[] {
	const sapMessages = sapMessagesFromHeader(headers);
	if (!sapMessages) return items;
	// An empty collection result would lose the messages entirely
	if (items.length === 0)
		return [{ json: { success: true, sapMessages }, pairedItem: { item: itemIndex } }];
	return items.map((item) => ({ ...item, json: { ...item.json, sapMessages } }));
}

/** A write answered with 204 or an empty object carries no entity */
export function isEmptyResult(value: unknown): boolean {
	return (
		value === undefined ||
		value === null ||
		value === '' ||
		(typeof value === 'object' &&
			!Array.isArray(value) &&
			Object.keys(value as object).length === 0)
	);
}

export function toJsonResult(data: unknown, itemIndex: number): INodeExecutionData[] {
	const jsonData: IDataObject =
		typeof data === 'object' && data !== null
			? (data as IDataObject)
			: { value: data as string | number | boolean };
	return [{ json: jsonData, pairedItem: { item: itemIndex } }];
}

const FUNCTION_CALL_HINTS =
	'\n\nFunction import or action call:\n- For a bound action or function, check that it is bound to a single entity or to the entity set as called\n- Check that the parameter names and types match the declaration\n- Verify the service is active in /IWFND/MAINT_SERVICE and the user may call the function';

/** The call hints help with these statuses only; a 401, 428 or timeout has other causes */
const FUNCTION_CALL_HINT_STATUSES = [400, 404];

/** A request of an operation; isCall marks a function import, function or action call */
export interface IOperationRequest {
	method: string;
	resource: string;
	servicePath: string;
	body?: IDataObject;
	options?: IDataObject;
	isCall?: boolean;
}

/** The response of an operation request and the headers of that response */
export interface IOperationResponse {
	response: unknown;
	headers: Record<string, unknown> | undefined;
}

/**
 * Send the request of an operation and collect the headers of its
 * response for the sap-message header. A failed call of a function import,
 * function or action gets the call hints in its description: only the
 * request itself, not a $metadata lookup or a local check before it.
 */
export async function sapWrite(
	context: IExecuteFunctions,
	itemIndex: number,
	request: IOperationRequest,
): Promise<IOperationResponse> {
	const collector = headerCollector();
	try {
		const response = await sapODataApiRequest.call(
			context,
			request.method,
			request.resource,
			request.body ?? {},
			{},
			undefined,
			request.options ?? {},
			request.servicePath,
			collector.collect,
			itemIndex,
		);
		return { response, headers: collector.headers() };
	} catch (error) {
		if (!request.isCall) throw error;
		// Request errors arrive as node errors; anything else is wrapped with
		// its safe fields only
		const nodeError =
			error instanceof NodeOperationError || error instanceof NodeApiError
				? error
				: new NodeApiError(context.getNode(), toSafeErrorPayload(error));
		const sapErrorCode = (nodeError as { sapErrorCode?: unknown }).sapErrorCode;
		const status = (nodeError as { httpStatusCode?: unknown }).httpStatusCode;
		if (
			typeof status === 'number' &&
			FUNCTION_CALL_HINT_STATUSES.includes(status) &&
			(typeof sapErrorCode !== 'string' || !sapErrorCode.includes('BAPI_ERROR'))
		) {
			nodeError.description = `${nodeError.description || nodeError.message}${FUNCTION_CALL_HINTS}`;
		}
		throw nodeError;
	}
}

/**
 * A V2 function import answers a scalar or complex result inside its name,
 * { d: { <Name>: result } }, where V4 gives the result itself. Unwrapped, a
 * scalar comes out as { value } on both versions.
 */
function unwrapV2CallResult(response: unknown, result: unknown, functionName?: string): unknown {
	if (!functionName || !isRecord(response) || !isRecord(response.d) || !isRecord(result)) {
		return result;
	}
	const keys = Object.keys(result);
	return keys.length === 1 && keys[0] === functionName ? result[functionName] : result;
}

/**
 * Output items of a function import, function or action call. An empty
 * answer of a call without result is a success item. A collection gives
 * one item per entry, like Get Many. The messages of the request go on
 * every item.
 */
export async function callResultItems(
	context: IExecuteFunctions,
	itemIndex: number,
	{ response, headers }: IOperationResponse,
	target: ITypeTarget,
	emptyIsSuccess: boolean,
): Promise<INodeExecutionData[]> {
	if (emptyIsSuccess && isEmptyResult(response)) {
		return withSapMessages(
			[{ json: { success: true }, pairedItem: { item: itemIndex } }],
			headers,
			itemIndex,
		);
	}
	const converted = await applyTypeConversion(
		unwrapV2CallResult(response, extractResult(response), target.functionName),
		context,
		itemIndex,
		target,
	);
	const entries = Array.isArray(converted) ? converted : [converted];
	return withSapMessages(
		entries.map((entry) => toJsonResult(entry, itemIndex)[0]),
		headers,
		itemIndex,
	);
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

/**
 * Format a value for SAP OData based on its type (datetime, GUID, decimal, etc.)
 */
export function formatSapODataValue(
	value: ODataValue,
	typeHint: string | undefined,
	node: INode,
	odataVersion?: 'v2' | 'v4',
): string {
	return formatODataValue(value, typeHint, { autoDetect: true, odataVersion }, node);
}

/**
 * URL form of a formatted literal. The content of a quoted literal is
 * percent-encoded, so a reserved character in a value cannot end the
 * parameter or the URL (the same rule as for bound function parameters).
 * A typed literal (guid'…', datetime'…') keeps its colons readable; a bare
 * literal only encodes '+', which a query would read as a space.
 */
export function toUrlLiteral(literal: string): string {
	const quoted = /^([A-Za-z]*)'([\s\S]*)'$/.exec(literal);
	if (!quoted) return literal.replace(/\+/g, '%2B');
	const [, prefix, content] = quoted;
	const encoded = encodeURIComponent(content);
	return `${prefix}'${prefix ? encoded.replace(/%3A/g, ':') : encoded}'`;
}

/** Form of an ETag as a server sends it: "…" or W/"…" */
const ETAG_FORM = /^(W\/)?"[^"]*"$/;

/**
 * ETag of the input item (__metadata.etag of V2, @odata.etag of V4), or
 * undefined without one. It must have the form of an ETag: "*" is only
 * an explicit choice in the ETag field.
 */
function itemEtag(
	context: IExecuteFunctions,
	itemIndex: number,
	field: string,
): string | undefined {
	const json = (context.getInputData()[itemIndex]?.json ?? {}) as IDataObject;
	const metadata = json.__metadata as IDataObject | undefined;
	const value = metadata?.etag ?? json['@odata.etag'];
	if (typeof value !== 'string' || !value.trim()) return undefined;
	const etag = value.trim();
	if (!ETAG_FORM.test(etag)) {
		throw new NodeOperationError(
			context.getNode(),
			'The ETag of the input item does not have the form of an ETag',
			{
				description: `Enter the ETag in the ${field} field, or "*" to send the request without a version check`,
				itemIndex,
			},
		);
	}
	return validateEtagHeader(etag, context.getNode(), field);
}

/** The ETag option of the operation (Options > ETag), empty when not set */
export function etagOption(context: IExecuteFunctions, itemIndex: number): string {
	const options = context.getNodeParameter('advancedOptions', itemIndex, {}) as IDataObject;
	return String(options.etag ?? '').trim();
}

/**
 * If-Match for Update, Delete and an action on an entity, three-way: the
 * ETag option when given ("*" only as an explicit choice), else the ETag of
 * the input item, else no header.
 */
export function ifMatchHeader(
	context: IExecuteFunctions,
	itemIndex: number,
	field = 'ETag',
): IDataObject {
	const option = etagOption(context, itemIndex);
	if (option === '*') return { headers: { 'If-Match': '*' } };
	if (option) {
		return { headers: { 'If-Match': validateEtagHeader(option, context.getNode(), field) } };
	}
	const etag = itemEtag(context, itemIndex, field);
	return etag ? { headers: { 'If-Match': etag } } : {};
}
