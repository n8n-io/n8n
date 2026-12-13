/**
 * SapRequest - the request entry points of the node: service path
 * resolution, CSRF token for writes, then ApiClient. Lives in lib so that
 * lib modules (metadata cache, version detection) depend on nothing under
 * nodes/; the actions import them directly.
 */
import type { IExecuteFunctions, ILoadOptionsFunctions, IDataObject } from 'n8n-workflow';
import type { IApiClientConfig } from './ApiClient';
import { executeRequest } from './ApiClient';
import type { IPaginationConfig, IPaginationResult } from './PaginationHandler';
import { fetchAllItems } from './PaginationHandler';
import { buildCsrfTokenRequest } from './RequestBuilder';
import { getApiKeyHeader } from '../helpers/ApiKeyAuth';
import type { ISapCredentialInfo } from '../helpers/CredentialResolver';
import { getSapCredentialInfo } from '../helpers/CredentialResolver';
import { ODataErrorHandler } from '../helpers/ErrorHandler';
import { resolveServicePath } from '../helpers/ServicePathResolver';
import { SapGatewayCompat } from '../helpers/SapGatewayCompat';

/**
 * Make an API request to SAP OData service.
 * Resolves service path and handles CSRF tokens for write operations.
 * The item index selects the connection options (language, custom headers,
 * version) of that item; requests without an item use item 0.
 * The credential is loaded once here and passed down to the token fetch
 * and the request.
 */
export async function sapODataApiRequest<T = unknown>(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: string,
	resource: string,
	body: IDataObject = {},
	qs: IDataObject = {},
	uri?: string,
	option: IDataObject = {},
	customServicePath?: string,
	onResponseHeaders?: (headers: Record<string, unknown>) => void,
	itemIndex = 0,
): Promise<T> {
	const resolvedServicePath = resolveServicePath(this, customServicePath);
	const credentialInfo = await getSapCredentialInfo(this, itemIndex);
	let csrfToken: string | undefined;
	let csrfFetchFailure: string | undefined;
	let csrfTokenMissing = false;
	if (method !== 'GET') {
		const { credentials } = credentialInfo;
		if (credentials) {
			const host = credentials.host.replace(/\/$/, '');
			csrfToken = await getCsrfToken.call(
				this,
				host,
				resolvedServicePath,
				(reason) => {
					csrfFetchFailure = reason;
				},
				itemIndex,
				credentialInfo,
			);
			// The fetch answered without a token; a failed fetch is a
			// different case and is reported as csrfFetchFailure
			csrfTokenMissing = csrfToken === '' && !csrfFetchFailure;
		}
	}

	const config: IApiClientConfig = {
		method,
		resource,
		body,
		qs,
		uri,
		option,
		csrfToken,
		csrfFetchFailure,
		csrfTokenMissing,
		servicePath: resolvedServicePath,
		itemIndex,
		credentialInfo,
		...(onResponseHeaders ? { onResponseHeaders } : {}),
	};

	return executeRequest.call(this, config) as T;
}

/**
 * Get CSRF token for write operations (cached). Uses the credential of the
 * request entry point; loads it only when called without one. A 401 on the
 * fetch fails here, so the write is not sent.
 */
export async function getCsrfToken(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	host: string,
	servicePath: string,
	onFailure?: (reason: string) => void,
	itemIndex = 0,
	credentialInfo?: ISapCredentialInfo,
): Promise<string> {
	const { credentialType, credentials } =
		credentialInfo ?? (await getSapCredentialInfo(this, itemIndex));

	try {
		return await SapGatewayCompat.fetchCsrfToken(
			this,
			host,
			servicePath,
			(h, sp) => buildCsrfTokenRequest(h, sp, credentials, this.getNode()),
			credentialType,
			onFailure,
			getApiKeyHeader(credentials)?.name,
		);
	} catch (error) {
		// Reported like the 401 of any other request
		return ODataErrorHandler.handleApiError(error, this.getNode(), {
			operation: 'GET',
			resource: servicePath,
			itemIndex,
			apiKeyHeader: getApiKeyHeader(credentials)?.name,
		});
	}
}

/** Make an API request with automatic pagination (OData V2 __next / V4 @odata.nextLink). */
export async function sapODataApiRequestAllItems(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: string,
	resource: string,
	body: IDataObject = {},
	query: IDataObject = {},
	maxItems = 0,
	customServicePath?: string,
	onPage?: IPaginationConfig['onPage'],
	pageSize?: number,
	itemIndex = 0,
): Promise<IDataObject[] | IPaginationResult> {
	const resolvedServicePath = resolveServicePath(this, customServicePath);
	// Loaded once for all pages
	const credentialInfo = await getSapCredentialInfo(this, itemIndex);
	let csrfToken: string | undefined;
	let csrfFetchFailure: string | undefined;
	let csrfTokenMissing = false;
	if (method !== 'GET') {
		const { credentials } = credentialInfo;
		if (credentials) {
			const host = credentials.host.replace(/\/$/, '');
			csrfToken = await getCsrfToken.call(
				this,
				host,
				resolvedServicePath,
				(reason) => {
					csrfFetchFailure = reason;
				},
				itemIndex,
				credentialInfo,
			);
			// The fetch answered without a token; a failed fetch is a
			// different case and is reported as csrfFetchFailure
			csrfTokenMissing = csrfToken === '' && !csrfFetchFailure;
		}
	}

	const requestFunction = async (qs?: IDataObject, uri?: string) => {
		const config: IApiClientConfig = {
			method,
			resource: uri ? '' : resource,
			body,
			// nextLink URLs already carry the full query string — appending the
			// original query again would duplicate $filter/$top on page 2+
			qs: uri ? {} : qs ? { ...query, ...qs } : query,
			uri,
			option: {},
			csrfToken,
			csrfFetchFailure,
			csrfTokenMissing,
			servicePath: resolvedServicePath,
			itemIndex,
			credentialInfo,
		};
		return await executeRequest.call(this, config);
	};

	// Paging by $skip continues from a $skip the caller already set
	const skipOffset = Number(query.$skip);
	const config: IPaginationConfig = {
		maxItems,
		...(onPage ? { onPage } : {}),
		...(pageSize && pageSize > 0
			? { pageSize, skipOffset: Number.isFinite(skipOffset) && skipOffset > 0 ? skipOffset : 0 }
			: {}),
	};

	return await fetchAllItems(requestFunction, config);
}
