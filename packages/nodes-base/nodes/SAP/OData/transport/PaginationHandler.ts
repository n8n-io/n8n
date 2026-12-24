/**
 * PaginationHandler - OData Pagination Support
 * Handles automatic pagination for large result sets with streaming support
 */

import type { IDataObject } from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';
import { sanitizeErrorMessage } from '../helpers/SecurityUtils';

export const MAX_PAGES = 1000;

/**
 * Result from paginated request
 */
export interface IPaginationResult {
	data: IDataObject[];
	partial?: boolean;
	limitReached?: boolean;
	/** Stopped after MAX_PAGES requests while more pages were available */
	pageLimitReached?: boolean;
	/**
	 * Stopped because the service answered $skip with the same page again
	 * after a full first page: it ignores $skip, and rows may be missing
	 */
	skipIgnored?: boolean;
	errors?: Array<{
		page: number;
		error: string;
		itemsFetchedSoFar: number;
	}>;
	message?: string;
}

/**
 * Configuration for pagination
 */
export interface IPaginationConfig {
	continueOnFail?: boolean;
	maxItems?: number;
	/** Called with every raw page response after a successful request, before any limit check */
	onPage?: (response: Record<string, unknown>, pageNumber: number) => void;
	/**
	 * Page size the caller sent as $top. Enables paging by $skip when a
	 * non-empty page comes without a next link; 0 disables it.
	 */
	pageSize?: number;
	/** $skip the caller's query already carries; offsets continue from it */
	skipOffset?: number;
}

/**
 * Extract items from OData response
 * Supports both OData V2 (d.results) and V4 (value) formats. Throws for a page
 * with neither, such as a 200 with an empty body: taken as the last page it
 * would end the paging with rows missing.
 *
 * @param responseData - Raw response from OData API
 * @returns Array of items from the response
 */
export function extractItemsFromResponse(responseData: Record<string, unknown>): IDataObject[] {
	let items: IDataObject[] = [];

	if ((responseData.d as Record<string, unknown>)?.results) {
		// OData V2 format
		items = (responseData.d as Record<string, unknown>).results as IDataObject[];
	} else if (Array.isArray(responseData.d)) {
		// OData V1 format, which some V2 services still send: d is the array itself
		items = responseData.d as IDataObject[];
	} else if (responseData.value) {
		// OData V4 format
		items = responseData.value as IDataObject[];
	} else if (responseData.d) {
		// Single item in OData V2 format
		items = [responseData.d as IDataObject];
	} else {
		throw new OperationalError(
			'The service answered a page without OData content (no "d" or "value"), so the result would be incomplete',
		);
	}

	return items;
}

/**
 * Extract next page link from OData response
 * Supports both OData V2 (__next) and V4 (@odata.nextLink)
 *
 * @param responseData - Raw response from OData API
 * @returns Next page URL or undefined if no more pages
 */
export function extractNextLink(responseData: Record<string, unknown>): string | undefined {
	if ((responseData.d as Record<string, unknown>)?.__next) {
		return (responseData.d as Record<string, unknown>).__next as string;
	} else if (responseData['@odata.nextLink']) {
		return responseData['@odata.nextLink'] as string;
	}
	return undefined;
}

/**
 * Row ids of a page as the service sends them: __metadata.uri in V2,
 * @odata.id in V4. Undefined when a row has none, for example a V4 row in
 * minimal metadata, so that pages are never compared by their values.
 */
function pageRowIds(items: IDataObject[]): Set<string> | undefined {
	if (items.length === 0) return undefined;
	const ids = new Set<string>();
	for (const item of items) {
		const metadata = item?.__metadata as IDataObject | undefined;
		const id = metadata?.uri ?? item?.['@odata.id'];
		if (typeof id !== 'string' || !id) return undefined;
		ids.add(id);
	}
	return ids;
}

/** The same rows by id as the page before, in any order */
function isSamePage(ids: Set<string>, previousIds: Set<string>): boolean {
	if (ids.size !== previousIds.size) return false;
	for (const id of ids) if (!previousIds.has(id)) return false;
	return true;
}

/**
 * Fetch all items with automatic pagination
 * Handles both OData V2 and V4 pagination formats
 *
 * @param requestFunction - Async function that makes the API request
 * @param config - Pagination configuration
 * @returns All items or pagination result with metadata
 *
 * @example
 * const result = await fetchAllItems(
 *   async (query) => sapODataApiRequest.call(this, 'GET', 'ProductSet', {}, query),
 *   { maxItems: 100, continueOnFail: true }
 * );
 */
export async function fetchAllItems(
	requestFunction: (query?: IDataObject, uri?: string) => Promise<Record<string, unknown>>,
	config: IPaginationConfig = {},
): Promise<IDataObject[] | IPaginationResult> {
	const { continueOnFail = false, maxItems = 0, onPage, pageSize = 0, skipOffset = 0 } = config;

	const returnData: IDataObject[] = [];
	const errors: Array<{ page: number; error: string; itemsFetchedSoFar: number }> = [];

	let nextLink: string | undefined;
	/** Offset of the next client-sized page; undefined for the first request */
	let nextSkip: number | undefined;
	let received = 0;
	let pageNumber = 1;
	let maxItemsReached = false;
	let pageLimitReached = false;
	let skipIgnored = false;
	let firstPageLength = 0;
	/** Row ids of the page before, for paging by $skip */
	let previousIds: Set<string> | undefined;

	for (;;) {
		try {
			// A next link is used as delivered; otherwise the caller's query, with
			// the offset of the following page when paging by $skip
			const bySkip = !nextLink && nextSkip !== undefined;
			const responseData = nextLink
				? await requestFunction(undefined, nextLink)
				: nextSkip === undefined
					? await requestFunction()
					: await requestFunction({ $skip: nextSkip });

			onPage?.(responseData, pageNumber);

			// Extract items from response
			const items = extractItemsFromResponse(responseData);
			if (pageNumber === 1) firstPageLength = items.length;

			// A page by $skip with the same row ids as the page before: the
			// service ignores $skip and sends that page again. After a full
			// first page more rows may exist that $skip cannot reach; after a
			// short or oversized first page everything is already there. Rows
			// without an id skip the check, so MAX_PAGES bounds the paging.
			const ids = pageSize > 0 ? pageRowIds(items) : undefined;
			if (bySkip && ids && previousIds && isSamePage(ids, previousIds)) {
				skipIgnored = firstPageLength === pageSize;
				break;
			}
			previousIds = ids;

			// Check if adding all items would exceed maxItems limit
			if (maxItems > 0 && returnData.length + items.length > maxItems) {
				// Only add items up to the limit
				const itemsToAdd = maxItems - returnData.length;
				for (let index = 0; index < itemsToAdd; index++) returnData.push(items[index]);
				maxItemsReached = true;
				break;
			}

			// A loop, not push(...items): the spread passes every row as an
			// argument, and a page of about 125,000 rows exceeds the call stack
			for (const item of items) returnData.push(item);
			received += items.length;

			// A next link always wins. Without one, a non-empty page may be a
			// client-sized batch (servers send no next link when the client sets
			// $top): ask for the following page by offset until a page
			// comes back empty. The offset counts every entity received so far,
			// so a next-link chain that ends early is continued correctly, and a
			// service that ignores $top but pages by $skip is read completely.
			nextLink = extractNextLink(responseData);
			const moreByOffset = !nextLink && pageSize > 0 && items.length > 0;
			if (!nextLink && !moreByOffset) break;

			if (maxItems > 0 && returnData.length >= maxItems) {
				maxItemsReached = true;
				break;
			}

			if (pageNumber >= MAX_PAGES) {
				pageLimitReached = true;
				break;
			}

			pageNumber++;
			nextSkip = nextLink ? undefined : skipOffset + received;
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : 'Unknown error';
			const sanitizedMessage = sanitizeErrorMessage(errorMessage);
			const paginationError = {
				page: pageNumber,
				error: sanitizedMessage,
				itemsFetchedSoFar: returnData.length,
			};

			if (continueOnFail) {
				// Collect error and stop with the partial result
				errors.push(paginationError);
				break;
			} else {
				// Re-throw error if not continuing on fail
				throw error;
			}
		}
	}

	// Return data with metadata if special conditions occurred
	if ((continueOnFail && errors.length > 0) || maxItemsReached || pageLimitReached || skipIgnored) {
		const result: IPaginationResult = {
			data: returnData,
			partial: false,
			message: '',
		};

		if (continueOnFail && errors.length > 0) {
			result.errors = errors;
			result.partial = true;
			result.message = `Fetched ${returnData.length} items before encountering ${errors.length} error(s)`;
		}

		if (maxItemsReached) {
			result.partial = true;
			result.limitReached = true;
			result.message = result.message
				? `${result.message}. Max items limit (${maxItems}) reached.`
				: `Fetched ${returnData.length} items. Max items limit (${maxItems}) reached - more data may be available.`;
		}

		if (pageLimitReached) {
			result.partial = true;
			result.pageLimitReached = true;
			result.message = `Fetched ${returnData.length} items. Page limit (${MAX_PAGES}) reached - more data may be available.`;
		}

		if (skipIgnored) {
			result.partial = true;
			result.skipIgnored = true;
			result.message = `Fetched ${returnData.length} items. The service answered $skip with the same page again - more data may be available.`;
		}

		return result;
	}

	return returnData;
}
