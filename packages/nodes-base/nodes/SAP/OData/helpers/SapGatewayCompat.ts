/**
 * SAP Gateway Compatibility Utility
 * Provides enhanced compatibility with SAP Gateway including session management
 * and SAP-specific HTTP headers
 */

import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	IDataObject,
	IHttpRequestOptions,
} from 'n8n-workflow';
import { CREDENTIAL_TYPE, NO_PRE_AUTHENTICATION_RETRY } from '../constants';
import type { SapCredentialType } from './CredentialResolver';
import { SapGatewaySessionManager } from './SapGatewaySession';
import { sanitizeErrorMessage } from './SecurityUtils';
import { normalizeHttpError } from './HttpStatus';

/**
 * SAP Gateway Response
 */
export interface ISapGatewayResponse {
	/** Response body */
	body: unknown;
	/** HTTP status code */
	statusCode: number;
	/** Response headers */
	headers: IDataObject;
	/** CSRF token from response */
	csrfToken?: string;
}

/**
 * SAP Gateway Compatibility Utility
 */
export class SapGatewayCompat {
	/**
	 * Enhance request options with SAP Gateway-specific headers
	 */
	static async enhanceRequestOptions(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		requestOptions: IHttpRequestOptions,
		host: string,
		servicePath: string,
	): Promise<IHttpRequestOptions> {
		const enhancedOptions = { ...requestOptions };
		const headers = { ...(requestOptions.headers || {}) };

		// Add session cookies
		const cookieHeader = SapGatewaySessionManager.getCookieHeader(context, host, servicePath);
		if (cookieHeader) {
			headers['Cookie'] = cookieHeader;
		}

		// Add Prefer header for better response handling
		// Full representation - returns the created/updated entity
		headers['Prefer'] = 'return=representation';

		// The service root negotiates the OData version. Do not force V2 headers:
		// this path also serves V4 and auto-detected connections.

		enhancedOptions.headers = headers;

		// Enable full response to capture headers
		enhancedOptions.returnFullResponse = true;

		return enhancedOptions;
	}

	/**
	 * Get header value case-insensitively
	 * HTTP headers are case-insensitive, but libraries may store them in different cases
	 */
	private static getHeader(headers: IDataObject, name: string): unknown {
		const lowerName = name.toLowerCase();
		for (const [key, value] of Object.entries(headers)) {
			if (key.toLowerCase() === lowerName) {
				return value;
			}
		}
		return undefined;
	}

	/**
	 * Process response and extract SAP Gateway-specific information
	 */
	static async processResponse(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		response: unknown,
		host: string,
		servicePath: string,
	): Promise<ISapGatewayResponse> {
		// Handle full response format
		let body: unknown;
		let statusCode = 200;
		let headers: IDataObject = {};

		if (response && typeof response === 'object' && 'body' in response) {
			const fullResponse = response as {
				body: unknown;
				statusCode: number;
				headers: IDataObject;
			};
			body = fullResponse.body;
			statusCode = fullResponse.statusCode;
			headers = fullResponse.headers || {};
		} else {
			body = response;
		}

		const result: ISapGatewayResponse = {
			body,
			statusCode,
			headers,
		};

		// Update session with cookies (case-insensitive header lookup)
		const setCookie = this.getHeader(headers, 'set-cookie');
		if (setCookie) {
			SapGatewaySessionManager.updateCookies(
				context,
				host,
				servicePath,
				setCookie as string | string[],
			);
		}

		// Extract CSRF token if present (case-insensitive)
		const csrfTokenHeader = this.getHeader(headers, 'x-csrf-token');
		if (csrfTokenHeader) {
			const csrfToken = String(csrfTokenHeader);
			// Only update if it's not the "Required" message
			if (csrfToken && csrfToken !== 'Required' && csrfToken !== 'Fetch') {
				result.csrfToken = csrfToken;
				SapGatewaySessionManager.updateCsrfToken(context, host, servicePath, csrfToken);
			}
		}

		return result;
	}

	/**
	 * Fetch CSRF token with enhanced session management
	 *
	 * @param onFailure - Receives the sanitized reason when the fetch fails, so a
	 * later rejection of the write can name it
	 * @param apiKeyHeader - API key header name configured on the credential,
	 * masked in that reason
	 */
	static async fetchCsrfToken(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
		requestBuilder: (host: string, servicePath: string) => IHttpRequestOptions,
		credentialType: SapCredentialType = CREDENTIAL_TYPE,
		onFailure?: (reason: string) => void,
		apiKeyHeader?: string,
	): Promise<string> {
		// Try to get token from session first
		const cachedToken = SapGatewaySessionManager.getCsrfToken(context, host, servicePath);
		if (cachedToken) {
			return cachedToken;
		}
		// The service issued no token on an earlier fetch: fetch again only
		// after a 403 with x-csrf-token: Required, which clears the session
		if (SapGatewaySessionManager.isCsrfNotIssued(context, host, servicePath)) {
			return '';
		}

		try {
			// Build request options
			const requestOptions = requestBuilder(host, servicePath);

			// Enhance with session support
			const enhancedOptions = await this.enhanceRequestOptions(
				context,
				requestOptions,
				host,
				servicePath,
			);

			const tokenRequestOptions: IHttpRequestOptions = {
				...enhancedOptions,
				returnFullResponse: true,
			};

			// Same authenticated helper and options as every other request — n8n
			// applies Basic Auth / API key or the OAuth2 bearer token
			const response = await context.helpers.httpRequestWithAuthentication.call(
				context,
				credentialType,
				tokenRequestOptions,
				NO_PRE_AUTHENTICATION_RETRY,
			);

			// Process response to extract token and session data
			const processedResponse = await this.processResponse(context, response, host, servicePath);

			if (processedResponse.csrfToken) {
				return processedResponse.csrfToken;
			}

			// Fallback: try to extract from headers directly
			if (processedResponse.headers['x-csrf-token']) {
				const token = String(processedResponse.headers['x-csrf-token']);
				if (token && token !== 'Required' && token !== 'Fetch') {
					SapGatewaySessionManager.updateCsrfToken(context, host, servicePath, token);
					return token;
				}
			}

			// Some services answer the fetch without a token and protect writes
			// with X-Requested-With instead; the request builder adds it
			context.logger?.debug(`SAP OData: service ${servicePath} issued no CSRF token on fetch`);
			SapGatewaySessionManager.markCsrfNotIssued(context, host, servicePath);
			return '';
		} catch (error) {
			const failure = normalizeHttpError(error);
			// Without a logon the write cannot succeed: sending it anyway only adds
			// a failed logon, and SAP locks the user after login/fails_to_user_lock
			// of them. The caller reports the 401.
			if (failure.statusCode === 401) throw failure;
			// Any other failed CSRF fetch must not break the request flow (GETs
			// work without a token), but it must be visible for diagnostics
			const reason = sanitizeErrorMessage(
				failure.sapMessage ?? failure.description ?? failure.message,
				undefined,
				apiKeyHeader,
			);
			context.logger?.warn(`SAP OData: CSRF token fetch failed: ${reason}`);
			onFailure?.(reason);
			return '';
		}
	}

	/**
	 * Clear session (useful for testing or explicit logout)
	 */
	static async clearSession(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
	): Promise<void> {
		SapGatewaySessionManager.clearSession(context, host, servicePath);
	}
}
