import type { ILoadOptionsFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { getSapCredentialInfo } from './CredentialResolver';
import { normalizeHttpError } from './HttpStatus';
import { sanitizeErrorMessage } from './SecurityUtils';
import { MAX_PAGES } from '../transport/PaginationHandler';
import { sapODataApiRequestAllItems } from '../transport/SapRequest';

/**
 * DiscoveryService - SAP OData Service Discovery
 *
 * Provides methods to discover available SAP OData services using the SAP Gateway Catalog Service.
 * The CATALOGSERVICE endpoint lists all activated OData services on the SAP system.
 *
 * @module DiscoveryService
 */

const CATALOGSERVICE_PATH = '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/';

export interface ISapODataService {
	id: string;
	title: string;
	technicalName: string;
	servicePath: string;
	version: string;
	description?: string;
}

export interface IServiceCollectionEntry {
	ID?: string;
	Title?: string;
	TechnicalServiceName?: string;
	TechnicalServiceVersion?: string;
	Description?: string;
	ServiceUrl?: string;
	BaseUrl?: string;
	MetadataUrl?: string;
	Namespace?: string;
}

/**
 * Fetch all available OData services from SAP Gateway Catalog Service
 *
 * @param context - n8n Load Options context
 * @returns Array of available SAP OData services
 */
export async function discoverServices(
	context: ILoadOptionsFunctions,
): Promise<ISapODataService[]> {
	const { credentials } = await getSapCredentialInfo(context);
	const host = parseHost(String(credentials.host ?? ''));
	try {
		// Query the catalog service for all services; it pages like any V2
		// collection, the __next links are followed up to the transport's page cap
		// Note: We don't use $select to ensure we get all available fields
		// Some SAP versions may not have ServiceUrl/BaseUrl/Namespace fields
		const result = await sapODataApiRequestAllItems.call(
			context,
			'GET',
			'/ServiceCollection',
			{},
			// Only basic query parameters that work on all SAP versions
			{ $orderby: 'Title asc' },
			0,
			CATALOGSERVICE_PATH, // customServicePath - Override service path to use CATALOGSERVICE
		);
		const results = (Array.isArray(result) ? result : result.data) as IServiceCollectionEntry[];
		// A catalog cut off at the page cap still offers the services read so
		// far; a service on a later page can be entered in "By Path" mode
		if (!Array.isArray(result) && result.pageLimitReached) {
			context.logger?.warn(
				`SAP OData: the service catalog stopped after ${MAX_PAGES} pages with ${results.length} entries; services on later pages are not listed`,
			);
		}

		// Transform catalog entries to our service format; an entry needs an
		// ID and a path source
		const services: ISapODataService[] = [];
		for (const entry of results) {
			if (!entry.ID) continue;
			const servicePath = resolveServicePath(entry, host);
			if (!servicePath) continue;
			services.push({
				id: entry.ID,
				title: entry.Title || entry.TechnicalServiceName || entry.ID,
				technicalName: entry.TechnicalServiceName ?? '',
				servicePath,
				version: entry.TechnicalServiceVersion || '1',
				description: entry.Description,
			});
		}

		return services;
	} catch (error) {
		// No silent fallback list: the editor shows why the catalog could not be
		// read, and the service path can always be entered in "By Path" mode
		const normalized = normalizeHttpError(error);
		const status = normalized.statusCode ? ` (HTTP ${normalized.statusCode})` : '';
		const reason =
			normalized.statusCode === 403
				? `the user may not read the catalog service ${CATALOGSERVICE_PATH}`
				: normalized.statusCode === 404
					? `the catalog service ${CATALOGSERVICE_PATH} is not active on this system`
					: sanitizeErrorMessage(normalized.message, 200);
		throw new NodeOperationError(
			context.getNode(),
			`The SAP service catalog could not be read${status}: ${reason}. Enter the service path in "By Path" mode.`,
		);
	}
}

/** Dropdown label: title plus technical name when the catalog has one */
export function serviceLabel(service: ISapODataService): string {
	return service.technicalName ? `${service.title} (${service.technicalName})` : service.title;
}

/** A catalog title usable as URL name, optionally with a /NS/ prefix */
const URL_NAME_REGEX = /^(?:\/[A-Za-z0-9_]+\/)?[A-Za-z0-9_]+$/;

/**
 * Service path of a catalog entry. Priority: ServiceUrl, BaseUrl,
 * the path of MetadataUrl without $metadata, then the Title as URL name.
 * The technical name is no path source: on SAP systems it often differs
 * from the URL name (ZUI_X behind /sap/opu/odata/sap/UI_X); it only
 * contributes a namespace prefix such as /IWBEP/. Returns undefined when
 * no source yields a path.
 */
function resolveServicePath(
	entry: IServiceCollectionEntry,
	host: URL | undefined,
): string | undefined {
	for (const url of [entry.ServiceUrl, entry.BaseUrl]) {
		const path = url ? withTrailingSlash(extractPathFromUrl(url, host)) : undefined;
		if (path && path !== '/') return path;
	}

	if (entry.MetadataUrl) {
		const path = servicePathFromMetadataUrl(entry.MetadataUrl, host);
		if (path) return path;
	}

	const title = entry.Title?.trim();
	if (title && URL_NAME_REGEX.test(title)) {
		const fromTitle = splitTechnicalName(title, undefined);
		const titlePrefixed = title.startsWith('/');
		const namespace = titlePrefixed
			? fromTitle.namespace
			: splitTechnicalName(entry.TechnicalServiceName ?? '', entry.Namespace).namespace;
		return constructServicePath(fromTitle.name, entry.TechnicalServiceVersion, namespace);
	}

	return undefined;
}

/**
 * Service path from a $metadata URL: query and fragment dropped, the final
 * $metadata segment removed; matrix parameters such as ;v=0002 or
 * ;o=LOCAL on the service segment stay
 */
function servicePathFromMetadataUrl(
	metadataUrl: string,
	host: URL | undefined,
): string | undefined {
	const path = extractPathFromUrl(metadataUrl, host).split(/[?#]/)[0];
	const match = /^(.*?)\/?(?:\$|%24)metadata$/i.exec(path);
	if (!match || !match[1] || match[1] === '/') return undefined;
	return withTrailingSlash(match[1]);
}

function withTrailingSlash(path: string): string {
	return path.endsWith('/') ? path : `${path}/`;
}

/** The credential host as URL; undefined when it is not a valid URL */
function parseHost(host: string): URL | undefined {
	try {
		return new URL(host.trim());
	} catch {
		return undefined;
	}
}

/**
 * Path of a full catalog URL, relative to the credential host. A gateway
 * that rewrites catalog URLs to its own address (SAP API Management) puts
 * the host's path prefix in them, and host + path would hold it twice.
 * The prefix is removed only from a URL on the host's own origin, and only
 * when a Gateway path (/sap/...) follows it: behind a proxy that removes
 * a /sap prefix, the /sap at the start is part of the SAP path and stays
 */
function pathRelativeToHost(url: URL, host: URL | undefined): string {
	const prefix = host?.pathname.replace(/\/+$/, '');
	if (!prefix || url.origin !== host?.origin || !url.pathname.startsWith(`${prefix}/sap/`)) {
		return url.pathname;
	}
	return url.pathname.slice(prefix.length);
}

/**
 * Extract path from a URL string
 * If the input is a full URL (http://host:port/path), returns only the path portion,
 * relative to the credential host
 * If the input is already just a path, returns it unchanged
 *
 * @param urlOrPath - Full URL or path string
 * @param host - The credential host
 * @returns Path portion only (e.g., "/sap/opu/odata/sap/SERVICE/")
 */
function extractPathFromUrl(urlOrPath: string, host: URL | undefined): string {
	try {
		// Check if it's a full URL (starts with http:// or https://)
		if (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')) {
			return pathRelativeToHost(new URL(urlOrPath), host);
		}
		// Already a path - return as-is
		return urlOrPath;
	} catch {
		// If URL parsing fails, return original string
		return urlOrPath;
	}
}

/**
 * Namespace and URL name of a technical service name. A prefix such as
 * /IWBEP/FOO names the namespace and wins over the catalog's Namespace
 * field; otherwise that field (without slashes) or 'sap' applies.
 */
function splitTechnicalName(
	technicalName: string,
	namespaceField?: string,
): { namespace: string; name: string } {
	const trimmed = technicalName.trim();
	const prefixed = /^\/([^/]+)\/(.+)$/.exec(trimmed);
	if (prefixed) return { namespace: prefixed[1], name: prefixed[2] };
	const namespace = (namespaceField ?? '').replace(/^\/+|\/+$/g, '') || 'sap';
	return { namespace, name: trimmed };
}

/**
 * Construct SAP OData service path from service name, version and namespace
 *
 * @param serviceName - URL name of the service (catalog Title)
 * @param version - Service version (optional)
 * @param namespace - Service namespace (default: 'sap')
 * @returns Full service path (e.g., "/sap/opu/odata/sap/API_SALES_ORDER_SRV/")
 */
function constructServicePath(serviceName: string, version?: string, namespace = 'sap'): string {
	// Standard SAP OData service path pattern
	// The URL name of the service (catalog Title), never the catalog ID
	let path = `/sap/opu/odata/${namespace}/${serviceName}/`;

	// Some services include version in the path
	// Example: /sap/opu/odata/sap/SERVICE_NAME;v=2/
	if (version && version !== '1' && version !== '0001') {
		// Remove the trailing slash before adding version
		path = `/sap/opu/odata/${namespace}/${serviceName};v=${version}/`;
	}

	return path;
}
