/**
 * RequestBuilder - HTTP Request Configuration
 * Handles building HTTP request options with proper headers and security
 */

import type {
	ICredentialDataDecryptedObject,
	IDataObject,
	IHttpRequestOptions,
	INode,
} from 'n8n-workflow';
import { getCredentialAllowedDomains, NodeOperationError } from 'n8n-workflow';
import { HEADERS, DEFAULT_TIMEOUT } from '../constants';
import type { ISapOdataCredentials } from '../types';
import { getApiKeyHeader } from '../helpers/ApiKeyAuth';
import { buildSecureUrl, validateUrl, sanitizeHeaderValue } from '../helpers/SecurityUtils';

/** Logon fields the SAP ICF reads from headers; only the credential and the node options set them */
const ICF_LOGON_FIELDS = ['sap-client', 'sap-language', 'sap-user', 'sap-password', 'sap-alias'];

/** Methods that change data and need CSRF protection on SAP Gateway */
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE', 'MERGE'];
/** Methods whose JSON body is the payload; an empty object is sent as {} */
const BODY_METHODS = ['POST', 'PUT', 'PATCH', 'MERGE'];

/** A plain object without own enumerable keys: {} */
function isEmptyPlainObject(value: unknown): boolean {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return (
		(proto === Object.prototype || proto === null) && Object.keys(value as object).length === 0
	);
}

/** The value of a header, whatever its casing */
function headerValue(headers: IDataObject | undefined, name: string): string | undefined {
	const lower = name.toLowerCase();
	const entry = Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === lower);
	return entry ? String(entry[1]) : undefined;
}
/** Marker header for services that issue no CSRF token */
export const REQUESTED_WITH_HEADER = 'x-requested-with';
export const REQUESTED_WITH_VALUE = 'X';

/** Set a header, replacing any existing one of the same name in any casing */
function setHeader(
	headers: IDataObject | undefined,
	name: string,
	value: IDataObject[string],
): IDataObject {
	const lower = name.toLowerCase();
	const kept: IDataObject = {};
	for (const [key, existing] of Object.entries(headers ?? {})) {
		if (key.toLowerCase() !== lower) kept[key] = existing;
	}
	return { ...kept, [name]: value };
}

/**
 * Resolve and validate a pagination nextLink URL.
 *
 * nextLink values come from the server response and are requested with
 * credentials attached — without an origin check a compromised or
 * misconfigured server could redirect them (SSRF / credential exfiltration).
 * V2 __next links are absolute; V4 @odata.nextLink may be relative and is
 * resolved against the service root.
 */
export function resolveAndValidateNextLink(
	uri: string,
	host: string,
	servicePath: string,
	node: INode,
): string {
	const hostUrl = new URL(host);
	const isAbsolute = /^https?:\/\//i.test(uri);
	let resolved: URL;
	try {
		if (isAbsolute) {
			resolved = new URL(uri);
		} else {
			// Relative links resolve against the service root as the node
			// requests it: origin, a path prefix of the credential host (a
			// gateway such as SAP API Management) and the service path.
			// Root-relative links (/path) are taken as given, per RFC 3986.
			const base = buildSecureUrl(host, servicePath, '/', node);
			resolved = new URL(uri, base);
		}
	} catch {
		throw new NodeOperationError(node, `Invalid pagination nextLink URL: ${uri}`);
	}

	if (resolved.origin !== hostUrl.origin) {
		throw new NodeOperationError(
			node,
			'Pagination nextLink points to a different origin than the configured SAP host',
			{
				description:
					`The server returned a nextLink with origin "${resolved.origin}" while the credential origin is "${hostUrl.origin}". ` +
					'Requests to foreign origins are blocked because they would carry your SAP credentials. ' +
					'If your SAP system is behind a reverse proxy that emits internal hostnames in __next links, ' +
					'align the credential host with that hostname or page manually using $skip/$top.',
			},
		);
	}

	validateUrl(resolved.toString(), node);

	// Keep the original string for absolute links to avoid re-encoding
	// server-generated skip tokens
	return isAbsolute ? uri : resolved.toString();
}

/**
 * Configuration for building HTTP requests
 */
export interface IRequestConfig {
	method: string;
	resource: string;
	host: string;
	servicePath: string;
	body?: IDataObject;
	qs?: IDataObject;
	uri?: string;
	options?: IDataObject;
	credentials: ISapOdataCredentials;
	csrfToken?: string;
	node: INode;
}

/**
 * Build base HTTP request options for SAP OData API calls
 *
 * @param config - Request configuration
 * @returns Configured HTTP request options ready for execution
 *
 * @example
 * const options = buildRequestOptions({
 *   method: 'GET',
 *   resource: 'ProductSet',
 *   host: 'https://api.sap.com',
 *   servicePath: '/sap/opu/odata/sap/API_PRODUCT',
 *   credentials: { ... },
 *   node: this.getNode()
 * });
 */
export function buildRequestOptions(config: IRequestConfig): IHttpRequestOptions {
	const {
		method,
		resource,
		host,
		servicePath,
		body = {},
		qs = {},
		uri,
		options = {},
		credentials,
		csrfToken,
		node,
	} = config;

	// The host must be a parseable HTTP(S) URL; private targets are the instance's decision
	validateUrl(host, node);

	// Build secure URL; explicit URIs (pagination nextLinks) are validated
	// against the credential host and are self-contained — never append the
	// original query string to them
	let url = uri
		? resolveAndValidateNextLink(uri, host, servicePath, node)
		: buildSecureUrl(host, servicePath, resource, node);

	// The SAP client travels as the sap-client query parameter (not as a
	// header), only when the credential sets one and the URL does not carry
	// it yet: Gateway echoes it into __next links
	const sapClient = credentials.sapClient ? sanitizeHeaderValue(String(credentials.sapClient)) : '';
	const clientInUrl = /[?&]sap-client=/i.test(url);
	const clientInQuery = Object.keys(qs).some((key) => key.toLowerCase() === 'sap-client');
	const addClient = Boolean(sapClient) && !clientInUrl && !clientInQuery;
	const query: IDataObject = addClient ? { 'sap-client': sapClient, ...qs } : qs;
	// Build query string manually to avoid encoding $ in OData parameters
	// n8n's default behavior encodes $ to %24, which SAP doesn't understand
	const queryString = uri
		? addClient
			? `sap-client=${encodeURIComponent(sapClient)}`
			: ''
		: buildODataQueryString(query);
	if (queryString) {
		url = url.includes('?') ? `${url}&${queryString}` : `${url}?${queryString}`;
	}

	// Special handling for $metadata requests (XML response)
	const isMetadataRequest = resource.includes('$metadata');
	// DELETE requests return 204 No Content (empty body) - don't parse as JSON
	const isDeleteRequest = method === 'DELETE';

	// Build HTTP request options
	// Note: We don't pass qs here because we've already built the query string into the URL
	// This avoids n8n encoding the $ character in OData parameters
	const requestOptions: IHttpRequestOptions = {
		method,
		url,
		headers: {
			Accept: isMetadataRequest ? 'application/xml' : HEADERS.ACCEPT,
			'Content-Type': HEADERS.CONTENT_TYPE,
		},
		body,
		// qs is intentionally NOT passed - query params are in the URL to preserve $ characters
		// $metadata returns XML, DELETE returns 204 No Content - don't parse as JSON
		json: !isMetadataRequest && !isDeleteRequest,
		returnFullResponse: false,
		skipSslCertificateValidation: credentials.ignoreSSLIssues === true,
		timeout: DEFAULT_TIMEOUT,
		// Redirects are not followed: every request carries credentials, and the
		// HTTP client only strips Authorization and Cookie on a cross-host hop —
		// a custom API key header would travel to the redirect target. Following
		// them would also bypass the origin check in resolveAndValidateNextLink.
		disableFollowRedirect: true,
	} as IHttpRequestOptions & { agent?: Record<string, unknown> };

	// The credential's Allowed HTTP Request Domains, applied the way n8n's
	// declarative nodes apply them to their own endpoint. All and None leave
	// the node as it is: None keeps the credential out of the HTTP Request
	// node, not out of its own node. Specific Domains allows the list plus the
	// credential host, and n8n checks every request against it before sending.
	const allowedDomains = getCredentialAllowedDomains({
		node,
		credentialData: credentials as unknown as ICredentialDataDecryptedObject,
		credentialOwnedSurface: true,
		nodeEndpointUrl: host,
	});
	if (allowedDomains) requestOptions.allowedDomains = allowedDomains;

	// Basic Auth and the API key header are applied by n8n through the
	// credential's authenticate function — see SapOdataApi.credentials.ts

	// Add CSRF token for write operations
	if (method !== 'GET' && csrfToken) {
		// Sanitize CSRF token to prevent header injection
		requestOptions.headers = {
			...requestOptions.headers,
			'X-CSRF-Token': sanitizeHeaderValue(csrfToken),
		};
	}

	// Some services issue no CSRF token on the fetch and instead require the
	// X-Requested-With marker on writes. Sent only when no token is at
	// hand, so services with a token see unchanged requests; a credential
	// custom header of the same name takes precedence below.
	if (WRITE_METHODS.includes(method.toUpperCase()) && !csrfToken) {
		requestOptions.headers = setHeader(
			requestOptions.headers,
			REQUESTED_WITH_HEADER,
			REQUESTED_WITH_VALUE,
		);
	}

	// Language of texts and messages: ICF (Gateway) reads sap-language, CAP,
	// API Management and the Business Accelerator Hub read Accept-Language.
	// Both carry the same language; a custom Accept-Language header below wins
	if (credentials.sapLanguage) {
		const language = sanitizeHeaderValue(credentials.sapLanguage);
		requestOptions.headers = {
			...requestOptions.headers,
			'sap-language': language,
			'Accept-Language': language.toLowerCase(),
		};
	}

	// The key itself is injected by the credential's authenticate function; the
	// name is still needed here so neither custom nor option headers can claim it
	const apiKeyHeader = getApiKeyHeader(credentials);

	// Add custom headers from credentials
	if (credentials.customHeaders) {
		try {
			const customHeaders =
				typeof credentials.customHeaders === 'string'
					? JSON.parse(credentials.customHeaders)
					: credentials.customHeaders;

			// Validate custom headers for security
			// Authentication, session and the ICF logon fields never come from custom headers.
			// Neither do routing and method override headers: behind a Web Dispatcher or
			// API Management that routes by host, they could send the credential to
			// another backend or turn a read into a write.
			const forbiddenHeaders = [
				'authorization',
				'proxy-authorization',
				'x-csrf-token',
				'cookie',
				'set-cookie',
				'host',
				'forwarded',
				...ICF_LOGON_FIELDS,
			];
			const forbiddenHeaderPrefixes = ['x-forwarded-', 'x-http-method'];
			if (apiKeyHeader) {
				forbiddenHeaders.push(apiKeyHeader.name.toLowerCase());
			}
			for (const [key, value] of Object.entries(customHeaders)) {
				// Skip empty values
				if (!value) continue;

				// Validate header name (RFC 7230)
				const headerName = String(key).toLowerCase().trim();
				if (!/^[a-z0-9-]+$/i.test(headerName)) {
					// Invalid header name - skip
					continue;
				}

				// Block forbidden headers that could interfere with security
				if (
					forbiddenHeaders.includes(headerName) ||
					forbiddenHeaderPrefixes.some((prefix) => headerName.startsWith(prefix))
				) {
					// Forbidden header - skip
					continue;
				}

				requestOptions.headers = setHeader(
					requestOptions.headers,
					headerName,
					sanitizeHeaderValue(String(value)),
				);
			}
		} catch {
			// Failed to parse custom headers - ignore
		}
	}

	// Merge additional options using a whitelist to prevent overriding security-critical fields
	// Internal switch, never forwarded: callables with their parameters in the
	// URL (V2 function imports, V4 functions with an explicit POST) send no body
	const omitEmptyBody =
		options !== null &&
		typeof options === 'object' &&
		(options as IDataObject).emptyBody === 'omit';
	if (options && typeof options === 'object') {
		const { headers: optionHeaders, ...restOptions } = options as {
			headers?: IDataObject;
			[key: string]: unknown;
		};

		const safeOptionKeys = ['body', 'json', 'encoding', 'timeout'];
		const safeOptions: Record<string, unknown> = {};
		for (const key of safeOptionKeys) {
			if (key in restOptions) safeOptions[key] = restOptions[key];
		}
		Object.assign(requestOptions, safeOptions);

		// Deep merge headers, but protect security-critical ones
		if (optionHeaders && typeof optionHeaders === 'object') {
			const protectedHeaders = ['x-csrf-token', 'cookie', ...ICF_LOGON_FIELDS, 'authorization'];
			if (apiKeyHeader) {
				protectedHeaders.push(apiKeyHeader.name.toLowerCase());
			}
			for (const [key, value] of Object.entries(optionHeaders)) {
				if (!protectedHeaders.includes(key.toLowerCase())) {
					requestOptions.headers = setHeader(requestOptions.headers, key, value);
				}
			}
		}
	}

	// n8n passes an object body to the HTTP client only when it has keys, so a
	// create or update with {} went out without a body and SAP answered with a
	// parse error instead of its business message. An empty JSON
	// payload is sent as the string {}; only for the methods whose body is the
	// payload, with JSON parsing on and a JSON content type. Everything else
	// (GET, DELETE, the token fetch, callables with URL parameters) stays
	// without a body.
	if (isEmptyPlainObject(requestOptions.body)) {
		const contentType = headerValue(requestOptions.headers, 'content-type') ?? '';
		if (omitEmptyBody) {
			delete requestOptions.body;
		} else if (
			BODY_METHODS.includes(method.toUpperCase()) &&
			requestOptions.json === true &&
			/^application\/json\b/i.test(contentType)
		) {
			requestOptions.body = '{}';
		}
	}

	return requestOptions;
}

/**
 * Build request options specifically for CSRF token fetching
 *
 * @param host - SAP host URL
 * @param servicePath - OData service path
 * @param credentials - SAP OData credentials
 * @param node - n8n node for error context
 * @returns HTTP request options for CSRF token fetch
 */
export function buildCsrfTokenRequest(
	host: string,
	servicePath: string,
	credentials: ISapOdataCredentials,
	node: INode,
): IHttpRequestOptions {
	// Fetch from the canonical service root with trailing slash. SAP Gateway
	// answers the root without slash with a 307, and redirects are not followed.
	const options = buildRequestOptions({
		method: 'GET',
		resource: '/',
		host,
		servicePath,
		credentials,
		node,
	});
	delete options.body;
	options.headers = { ...options.headers, 'X-CSRF-Token': 'Fetch' };
	options.returnFullResponse = true;

	return options;
}

/**
 * Build OData query string without encoding the $ prefix
 *
 * This is necessary because n8n's default query string encoding converts
 * $search to %24search, which SAP OData services don't understand.
 * OData parameters like $filter, $select, $expand, etc. must keep their $ prefix.
 *
 * @param qs - Query string parameters object
 * @returns Properly formatted query string
 *
 * @example
 * buildODataQueryString({ $filter: "Name eq 'John'", $top: 10 })
 * // Returns: "$filter=Name%20eq%20'John'&$top=10"
 */
export function buildODataQueryString(qs: IDataObject): string {
	if (!qs || Object.keys(qs).length === 0) {
		return '';
	}

	const parts: string[] = [];

	for (const [key, value] of Object.entries(qs)) {
		// Skip null, undefined, or empty values
		if (value === null || value === undefined || value === '') {
			continue;
		}

		// For boolean false, we still want to include it
		if (value === false && key !== '$count' && key !== '$inlinecount') {
			continue;
		}

		// OData parameters start with $, don't encode the $
		// But DO encode the value to handle special characters
		const encodedValue = encodeURIComponent(String(value));

		// The key should not be encoded for OData parameters
		// Keys like $filter, $select, $expand must remain as-is
		parts.push(`${key}=${encodedValue}`);
	}

	return parts.join('&');
}
