/**
 * Constants for SAP OData Node
 */

import type { IAdditionalCredentialOptions } from 'n8n-workflow';

// Pagination
export const DEFAULT_PAGE_SIZE = 100;
export const MAX_PAGE_SIZE = 1000;
export const MIN_PAGE_SIZE = 1;

// Timeouts (in milliseconds)
export const DEFAULT_TIMEOUT = 120000; // 2 minutes

// Cache
export const METADATA_CACHE_TTL = 300000; // 5 minutes

// SAP Gateway Session
export const SAP_GATEWAY_SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes
export const SAP_GATEWAY_CSRF_TIMEOUT = 10 * 60 * 1000; // 10 minutes

// HTTP Headers
export const HEADERS = {
	ACCEPT: 'application/json',
	CONTENT_TYPE: 'application/json',
} as const;

// Error Messages
export const ERROR_MESSAGES = {
	NO_CREDENTIALS: 'No credentials configured. Please add SAP OData credentials.',
	RATE_LIMIT_EXCEEDED: 'Rate limit exceeded. Please try again later.',
	AUTH_FAILED: 'Authentication failed. Please check your credentials.',
} as const;

// Credential Types
// CREDENTIAL_TYPE is the default/fallback (Basic Auth / API Key); the actual
// type per node is resolved via helpers/CredentialResolver
export const CREDENTIAL_TYPE = 'sapODataApi';
export const CLOUD_CREDENTIAL_TYPE = 'sapODataOAuth2Api';

/**
 * Options for every httpRequestWithAuthentication call. Core resends a request
 * once on 401 for credentials with an authenticate function, even when there
 * is nothing to refresh. For Basic Auth and API key that sends a wrong
 * password twice, and SAP counts two failed logons. An empty list turns that
 * resend off; the OAuth2 token refresh is not affected.
 */
export const NO_PRE_AUTHENTICATION_RETRY: IAdditionalCredentialOptions = {
	preAuthenticationRetryStatusCode: [],
};

// Retry Configuration
export const MAX_RETRY_ATTEMPTS = 3;
export const INITIAL_RETRY_DELAY = 1000; // 1 second
export const MAX_RETRY_DELAY = 10000; // 10 seconds
export const RETRY_STATUS_CODES = [429, 502, 503, 504]; // Rate limit, Bad gateway, Service unavailable, Gateway timeout

// Security Limits
export const MAX_JSON_SIZE = 10 * 1024 * 1024; // 10MB max JSON input size
export const MAX_NESTING_DEPTH = 100; // Maximum JSON nesting depth
