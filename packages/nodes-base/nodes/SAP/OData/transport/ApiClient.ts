/**
 * ApiClient - SAP OData API Request Handler
 * Handles API requests with retry logic
 */

import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	IDataObject,
	IHttpRequestOptions,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { resolveServicePath } from '../helpers/ServicePathResolver';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { getApiKeyHeader } from '../helpers/ApiKeyAuth';
import {
	ERROR_MESSAGES,
	MAX_RETRY_ATTEMPTS,
	INITIAL_RETRY_DELAY,
	MAX_RETRY_DELAY,
	NO_PRE_AUTHENTICATION_RETRY,
	RETRY_STATUS_CODES,
} from '../constants';
import type { ISapCredentialInfo } from '../helpers/CredentialResolver';
import { getSapCredentialInfo } from '../helpers/CredentialResolver';
import { ODataErrorHandler } from '../helpers/ErrorHandler';
import { normalizeHttpError } from '../helpers/HttpStatus';
import { RetryHandler } from '../helpers/RetryUtils';
import { SapGatewayCompat } from '../helpers/SapGatewayCompat';
import { SapGatewaySessionManager } from '../helpers/SapGatewaySession';
import { buildCsrfTokenRequest, buildRequestOptions } from './RequestBuilder';

/**
 * Configuration for API client
 */
export interface IApiClientConfig {
	method: string;
	resource: string;
	body?: IDataObject;
	qs?: IDataObject;
	uri?: string;
	option?: IDataObject;
	csrfToken?: string;
	/** Why fetching csrfToken failed, if it did */
	csrfFetchFailure?: string;
	/** The token fetch succeeded but the service issued no token */
	csrfTokenMissing?: boolean;
	servicePath?: string;
	/** Item whose connection options (language, custom headers) the request carries */
	itemIndex?: number;
	/** Credential that the request entry point resolved; loaded here when absent */
	credentialInfo?: ISapCredentialInfo;
	/** Receives the response headers of a successful write (sap-message) */
	onResponseHeaders?: (headers: Record<string, unknown>) => void;
}

/** An HTML document, such as a logon, SAML or proxy page */
const HTML_DOCUMENT = /^\s*<(?:!doctype\s+html|html)\b/i;

/**
 * An OData answer arrives parsed, empty or as XML text such as an Atom entry
 * or $metadata; an HTML document is a page of something else in front of the
 * service, so the request did not reach it
 */
function assertNotHtmlPage(
	body: unknown,
	kind: 'read' | 'write',
	node: ReturnType<IExecuteFunctions['getNode']>,
	itemIndex: number | undefined,
): void {
	if (typeof body !== 'string' || !HTML_DOCUMENT.test(body)) return;
	throw new NodeOperationError(node, `The ${kind} was answered with a page instead of OData`, {
		description:
			'The host answered with an HTML page, such as a logon or SAML page or a proxy page, so the request did not reach the OData service. Check the credential host and the service path.',
		itemIndex,
	});
}

/**
 * Make an API request to SAP OData service with automatic retry
 *
 * @param context - n8n execution context
 * @param config - API request configuration
 * @returns API response data
 *
 * @example
 * const response = await executeRequest.call(this, {
 *   method: 'GET',
 *   resource: 'ProductSet',
 *   qs: { $top: 10 }
 * });
 */
export async function executeRequest(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	config: IApiClientConfig,
): Promise<IDataObject> {
	const { method, resource, body = {}, qs = {}, uri, option = {} } = config;
	let { csrfToken, csrfFetchFailure, csrfTokenMissing } = config;

	// Get credentials for the configured authentication method. The entry
	// points in SapRequest pass them in, so each request loads them once.
	const { credentialType, credentials } =
		config.credentialInfo ?? (await getSapCredentialInfo(this, config.itemIndex ?? 0));

	if (!credentials) {
		return ODataErrorHandler.handleValidationError(ERROR_MESSAGES.NO_CREDENTIALS, this.getNode());
	}

	const host = credentials.host.replace(/\/$/, '');

	// Use explicit service path from config (if provided), otherwise resolve from context
	// This ensures DiscoveryService and other helpers can override the service path
	const servicePath = config.servicePath ?? resolveServicePath(this);

	let csrfRetried = false;
	/** Headers of the last write response; handed over once the request succeeded */
	let lastResponseHeaders: Record<string, unknown> | undefined;

	// Only reads may be retried on transient errors. A write (POST create, PATCH
	// or PUT update, DELETE, function import or action POST) can be committed by
	// SAP even when the gateway then answers 502, 503 or 504 or the connection
	// drops, so a retry could duplicate it. Writes retry on 429 only, never on
	// network errors. The one-time CSRF token refresh on 403 is not a retry.
	const isReadMethod = ['GET', 'HEAD'].includes(method.toUpperCase());
	const retryableStatusCodes = isReadMethod ? RETRY_STATUS_CODES : [429];

	// Every request goes through n8n's authenticated helper: it applies the
	// credential's authenticate function (Basic Auth / API key) or injects and
	// refreshes the OAuth2 bearer token, depending on the resolved credential
	const dispatchRequest = async (options: IHttpRequestOptions): Promise<unknown> => {
		try {
			return await this.helpers.httpRequestWithAuthentication.call(
				this,
				credentialType,
				options,
				NO_PRE_AUTHENTICATION_RETRY,
			);
		} catch (error) {
			throw normalizeHttpError(error);
		}
	};

	// Create request function that will be executed with or without retry
	const makeRequest = async (): Promise<IDataObject> => {
		// Build request options
		const requestOptions = buildRequestOptions({
			method,
			resource,
			host,
			servicePath,
			body,
			qs,
			uri,
			options: option,
			credentials,
			csrfToken,
			node: this.getNode(),
		});

		// Debug logging removed

		try {
			// Get session cookies for write operations
			// This ensures the CSRF token matches the session
			let cookieHeader: string | null = null;
			if (method !== 'GET') {
				cookieHeader = SapGatewaySessionManager.getCookieHeader(this, host, servicePath);
				if (cookieHeader) {
					requestOptions.headers = {
						...requestOptions.headers,
						Cookie: cookieHeader,
					};
				}
			}

			// OData query parameters ($filter, $select, etc.) are already built into the URL
			// by RequestBuilder.buildODataQueryString() to preserve the $ prefix

			// For write operations the full response is needed: SAP rotates the
			// session cookies (SAP_SESSIONID) on writes and the next request's
			// CSRF token must match that session
			if (method !== 'GET') {
				requestOptions.returnFullResponse = true;
				const fullResponse = (await dispatchRequest(requestOptions)) as {
					body?: unknown;
					headers?: Record<string, unknown>;
					statusCode?: number;
				};
				lastResponseHeaders = fullResponse.headers ?? {};
				const setCookie = fullResponse.headers?.['set-cookie'];
				if (setCookie) {
					SapGatewaySessionManager.updateCookies(
						this,
						host,
						servicePath,
						setCookie as string | string[],
					);
				}
				assertNotHtmlPage(fullResponse.body, 'write', this.getNode(), config.itemIndex);
				return (fullResponse.body ?? {}) as IDataObject;
			}

			// With json: true the http helper hands back a page as plain text,
			// which Get Many would otherwise output as an item
			const data = await dispatchRequest(requestOptions);
			assertNotHtmlPage(data, 'read', this.getNode(), config.itemIndex);
			return data as IDataObject;
		} catch (error: unknown) {
			// Our own error about the answer, not a transport failure
			if (error instanceof NodeOperationError) throw error;
			const failure = normalizeHttpError(error);
			const statusCode = failure.statusCode;

			// A 404 for an entity set, callable, $metadata or the service means the
			// metadata may be stale; a 404 for one entity key does not
			if (statusCode === 404 && !uri && !resource.includes('(')) {
				// A 404 for $metadata itself is a failed schema lookup: the schema
				// cache records it as a short negative entry, which invalidating
				// here would discard, so every item would fetch again
				if (resource !== '/$metadata') MetadataSchemaCache.invalidate(host, servicePath);
			}

			// Refresh once only on an explicit SAP CSRF rejection. A missing token
			// or missing error headers do not authorize replaying a write.
			const isWriteMethod = ['POST', 'PUT', 'PATCH', 'DELETE', 'MERGE'].includes(
				method.toUpperCase(),
			);
			if (statusCode === 403 && isWriteMethod && !csrfRetried && failure.csrfRequired) {
				csrfRetried = true;
				await SapGatewayCompat.clearSession(this, host, servicePath);
				csrfFetchFailure = undefined;
				const freshToken = await SapGatewayCompat.fetchCsrfToken(
					this,
					host,
					servicePath,
					(h, sp) => buildCsrfTokenRequest(h, sp, credentials, this.getNode()),
					credentialType,
					(reason) => {
						csrfFetchFailure = reason;
					},
					getApiKeyHeader(credentials)?.name,
				);
				// The renewal decides the marker anew: a fresh token clears it, a
				// renewal that issued none sets it
				csrfTokenMissing = !freshToken && !csrfFetchFailure;
				if (freshToken) {
					csrfToken = freshToken;
					return await makeRequest();
				}
			}

			// A 403 after a failed token fetch must name that fetch, not only
			// suggest missing authorizations
			if (statusCode === 403 && isWriteMethod && csrfFetchFailure) {
				failure.csrfFetchFailure = csrfFetchFailure;
			}
			if (statusCode === 403 && isWriteMethod) {
				// A write the service rejected for CSRF reasons: the explicit
				// Required marker (repeated after renewal) or a recognized
				// rejection text. A missing token alone proves nothing.
				if (failure.csrfRequired || failure.csrfRejection) failure.csrfRejected = true;
				if (csrfTokenMissing) failure.csrfTokenMissing = true;
			}

			// Keep the normalized transport fields until retries are exhausted.
			throw failure;
		}
	};

	// Apply retry logic (always enabled with fixed defaults)
	const retryHandler = new RetryHandler({
		maxAttempts: MAX_RETRY_ATTEMPTS,
		initialDelay: INITIAL_RETRY_DELAY,
		maxDelay: MAX_RETRY_DELAY,
		backoffFactor: 2,
		retryableStatusCodes,
		retryNetworkErrors: isReadMethod,
	});

	let result: IDataObject;
	try {
		result = await retryHandler.execute(makeRequest);
	} catch (error) {
		// Request validation already produces a safe, contextual node error.
		if (error instanceof NodeOperationError) throw error;
		return ODataErrorHandler.handleApiError(error, this.getNode(), {
			operation: method,
			resource,
			itemIndex: config.itemIndex,
			apiKeyHeader: getApiKeyHeader(credentials)?.name,
		});
	}
	// Only after the final success, so a listener can never replay a write
	if (lastResponseHeaders && config.onResponseHeaders)
		config.onResponseHeaders(lastResponseHeaders);
	return result;
}
