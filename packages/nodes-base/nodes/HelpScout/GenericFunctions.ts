import get from 'lodash/get';
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	ILoadOptionsFunctions,
	JsonObject,
	IRequestOptions,
	IHttpRequestMethods,
	INode,
	RequestPath,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, requestUrl } from 'n8n-workflow';

export async function helpscoutApiRequest(
	this: IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions,
	method: IHttpRequestMethods,
	resource: RequestPath,

	body: any = {},
	qs: IDataObject = {},
	uri?: string,
	option: Pick<IRequestOptions, 'resolveWithFullResponse'> = {},
): Promise<any> {
	let options: Omit<IRequestOptions, 'uri' | 'url' | 'baseURL'> = {
		headers: {
			'Content-Type': 'application/json',
		},
		method,
		body,
		qs,
		json: true,
	};
	try {
		if (Object.keys(option).length !== 0) {
			options = Object.assign({}, options, option);
		}
		if (Object.keys(body as IDataObject).length === 0) {
			delete options.body;
		}
		return await this.helpers.requestOAuth2.call(
			this,
			'helpScoutOAuth2Api',
			uri
				? { ...options, uri }
				: { ...options, uri: requestUrl`https://api.helpscout.net${resource}` },
		);
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject);
	}
}

export async function helpscoutApiRequestAllItems(
	this: IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions,
	propertyName: string,
	method: IHttpRequestMethods,
	endpoint: RequestPath,

	body: any = {},
	query: IDataObject = {},
	maxItems?: number,
): Promise<any> {
	const returnData: IDataObject[] = [];
	// Callers on the v2 endpoints still pass the limit inside the query string; the v3 endpoints
	// reject unknown parameters, so v3 callers pass it as `maxItems` instead.
	const limit = maxItems ?? (query.limit as number | undefined);

	let responseData;
	let uri: undefined | string = undefined;

	do {
		// When using pagination URL (uri), don't pass query params as they're already in the URL
		const requestQuery: IDataObject = uri ? {} : query;
		responseData = await helpscoutApiRequest.call(this, method, endpoint, body, requestQuery, uri);
		uri = get(responseData, '_links.next.href');
		returnData.push.apply(returnData, get(responseData, propertyName) as IDataObject[]);
		if (limit && limit <= returnData.length) {
			return returnData;
		}
	} while (responseData._links?.next?.href !== undefined);

	return returnData;
}

/**
 * Options the v2 list endpoints accepted that the v3 endpoints don't. A workflow saved before the
 * v3 migration may still set one, so it fails loudly instead of returning different results.
 */
const REMOVED_V2_OPTIONS: Record<'conversation' | 'customer', Record<string, string>> = {
	conversation: { folder: 'Folder ID' },
	customer: { mailbox: 'Mailbox ID', sortField: 'Sort Field', sortOrder: 'Sort Order' },
};

export const CONVERSATION_V3_SORT_FIELDS = ['createdAt', 'modifiedAt', 'waitingSince', 'number'];

const isSet = (value: unknown) => value !== undefined && value !== null && value !== '';

export function assertNoRemovedV2Options(
	node: INode,
	resource: 'conversation' | 'customer',
	options: IDataObject,
	itemIndex: number,
) {
	const removed = (displayName: string, detail = '') =>
		new NodeOperationError(
			node,
			`The "${displayName}" option${detail} is no longer supported: it was removed when the Help Scout node moved to the v3 API, ahead of the v2 list endpoints being retired on 2027-03-01. Remove it from the node's options.`,
			{ itemIndex },
		);

	for (const [name, displayName] of Object.entries(REMOVED_V2_OPTIONS[resource])) {
		if (isSet(options[name])) throw removed(displayName);
	}
	if (
		resource === 'conversation' &&
		isSet(options.sortField) &&
		!CONVERSATION_V3_SORT_FIELDS.includes(options.sortField as string)
	) {
		throw removed('Sort Field', ` value "${options.sortField as string}"`);
	}
}

/** Quotes a value for a v3 search query, escaping the characters that would end the quote. */
export const quoteSearchValue = (value: string) => `"${value.replace(/["\\]/g, '\\$&')}"`;

/** A v3 search query takes full UTC timestamps without milliseconds, e.g. 2024-02-27T00:00:00Z. */
export function toSearchTimestamp(node: INode, value: string, itemIndex: number) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw new NodeOperationError(node, `"${value}" is not a valid date`, { itemIndex });
	}
	return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const group = (field: string, values: string[]) =>
	values.length === 1 ? `${field}:${values[0]}` : `${field}:(${values.join(' OR ')})`;

const splitList = (value: unknown) =>
	String(value)
		.split(',')
		.map((v) => v.trim())
		.filter((v) => v !== '');

/**
 * Search Conversations (v3) takes no typed filters, so every filter set next to `query` becomes a
 * clause of the query, as the v3 migration guide describes. v2 limited a `query` to active
 * conversations unless a status was sent, and v3 search has no default status, so `status:active`
 * is added when no status is set.
 */
export function buildConversationSearchQuery(
	node: INode,
	query: string,
	filters: IDataObject,
	itemIndex: number,
) {
	const clauses = [`(${query})`];
	if (isSet(filters.mailbox)) clauses.push(group('inboxId', splitList(filters.mailbox)));

	const status = (filters.status as string | undefined) || 'active';
	if (status === 'open') clauses.push('status:(active OR pending)');
	else if (status !== 'all') clauses.push(`status:${status}`);

	const tags = Array.isArray(filters.tags)
		? (filters.tags as string[])
		: splitList(filters.tags ?? '');
	if (tags.length) clauses.push(group('tag', tags.map(quoteSearchValue)));
	if (filters.assignTo) clauses.push(`assignedId:${filters.assignTo as number}`);
	if (filters.number) clauses.push(`number:${filters.number as number}`);
	if (isSet(filters.modifiedSince)) {
		const since = toSearchTimestamp(node, filters.modifiedSince as string, itemIndex);
		clauses.push(`modifiedAt:[${since} TO *]`);
	}
	return clauses.join(' AND ');
}

/** Search Customers (v3) takes only `query`, so the name and date filters become clauses. */
export function buildCustomerSearchQuery(
	node: INode,
	query: string,
	filters: IDataObject,
	itemIndex: number,
) {
	const clauses = [`(${query})`];
	if (isSet(filters.firstName))
		clauses.push(`firstName:${quoteSearchValue(filters.firstName as string)}`);
	if (isSet(filters.lastName))
		clauses.push(`lastName:${quoteSearchValue(filters.lastName as string)}`);
	if (isSet(filters.modifiedSince)) {
		const since = toSearchTimestamp(node, filters.modifiedSince as string, itemIndex);
		clauses.push(`modifiedAt:[${since} TO *]`);
	}
	return clauses.join(' AND ');
}
