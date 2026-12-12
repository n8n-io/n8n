/**
 * Type definitions for SAP OData Node
 */

import type { IDataObject } from 'n8n-workflow';

/**
 * OData Query Options
 */
export interface IODataQueryOptions {
	$filter?: string;
	$select?: string | string[];
	$expand?: string | string[];
	$orderby?: string;
	$top?: number;
	$skip?: number;
	$count?: boolean;
	$search?: string;
	$apply?: string;
	batchSize?: number;
}

/**
 * Credential Data
 *
 * Covers both credential shapes:
 * - sapODataApi: authentication is 'basicAuth' (username/password) or 'apiKey'
 * - sapODataOAuth2Api (extends n8n's oAuth2Api): authentication/username/
 *   password are absent — token injection is handled by n8n via
 *   httpRequestWithAuthentication
 */
export interface ISapOdataCredentials {
	host: string;
	authentication?: 'basicAuth' | 'apiKey';
	// Basic Auth fields
	username?: string;
	password?: string;
	// API Key fields
	apiKey?: string;
	headerName?: string;
	// OAuth2 fields (sapODataOAuth2Api, inherited from n8n's oAuth2Api)
	clientId?: string;
	accessTokenUrl?: string;
	// Common fields
	ignoreSSLIssues?: boolean;
	sapClient?: string;
	/** Connection options merged in from the node by getSapCredentialInfo, not stored on the credential */
	sapLanguage?: string;
	customHeaders?: string | IDataObject;
	version?: 'auto' | 'v2' | 'v4';
}

/**
 * Error Context
 */
export interface IErrorContext {
	operation?: string;
	resource?: string;
	itemIndex?: number;
	statusCode?: number;
	/** API key header name configured on the credential, masked in the error texts */
	apiKeyHeader?: string;
}

/**
 * Service Catalog Entry
 * Represents a discovered SAP OData service for caching and display
 */
export interface IServiceCatalogEntry {
	id: string;
	title: string;
	technicalName: string;
	servicePath: string;
	version: string;
	description?: string;
}

/**
 * Service Catalog Cache Entry
 */
export interface IServiceCatalogCacheEntry {
	services: IServiceCatalogEntry[];
	expires: number;
}
