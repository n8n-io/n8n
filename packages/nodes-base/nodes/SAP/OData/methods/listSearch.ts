/**
 * SAP OData Node - Load Options Methods
 *
 * This file contains all dynamic dropdown population logic.
 * Extracted from the main node file for better maintainability.
 */

import type {
	ILoadOptionsFunctions,
	INodeListSearchItems,
	INodeListSearchResult,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { sanitizeErrorMessage } from '../helpers/SecurityUtils';
import { getSapCredentialInfo } from '../helpers/CredentialResolver';
import { boundOperationValue, boundOperationsFor } from '../helpers/BoundOperations';
import { metadataDocument, metadataLists } from '../transport/MetadataLoader';
import { discoverServices, serviceLabel } from '../helpers/DiscoveryService';
import { CacheManager } from '../helpers/CacheManager';

/** Service path from the editor's current parameters (resource locator or legacy string) */
function currentServicePath(context: ILoadOptionsFunctions): string {
	const param = context.getCurrentNodeParameter('servicePath') as
		| string
		| { mode: string; value: string }
		| undefined;
	if (typeof param === 'object' && param !== null) return param.value || '';
	return typeof param === 'string' ? param : '';
}

/** Prefix of every catalog error shown in the editor */
const CATALOG_UNREADABLE = 'The SAP service catalog could not be read';

/** Prefix of the error for a catalog without a usable entry */
const NO_SERVICES_FOUND = 'No services found in the SAP catalog';

/**
 * Path prefix of the credential host, such as /s4hanacloud; empty when the
 * host has no path or is not a valid URL
 */
function hostPathPrefix(host: string): string {
	try {
		return new URL(host).pathname.replace(/\/+$/, '');
	} catch {
		return '';
	}
}

/**
 * A catalog path relative to the host. Behind a gateway that rewrites
 * catalog URLs to its own address (SAP API Management), the path already
 * carries the host's prefix, and host + path would hold it twice
 */
function relativeToHost(servicePath: string, prefix: string): string {
	if (!prefix || !servicePath.startsWith(`${prefix}/`)) return servicePath;
	const relative = servicePath.slice(prefix.length);
	return relative === '/' ? servicePath : relative;
}

/** Catalog entries of the credential host as list items; throws when the catalog cannot be read */
async function servicePathResults(
	context: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	const { credentials } = await getSapCredentialInfo(context);
	const host = String(credentials.host ?? '').trim();

	// The cached catalog of this connection, else one catalog request. A
	// catalog that cannot be read throws with the reason; there is no
	// built-in list of guessed services
	let services = await CacheManager.getServiceCatalog(context);
	if (!services || services.length === 0) {
		services = await discoverServices(context);
		if (services.length > 0) await CacheManager.setServiceCatalog(context, services);
	}

	// An error, not a hint row: a row with an empty value could be selected
	if (services.length === 0) {
		throw new NodeOperationError(
			context.getNode(),
			`${NO_SERVICES_FOUND}. Enter the service path in "By Path" mode.`,
		);
	}

	// Strip the host prefix before filtering, so the filter sees the shown
	// path. map copies, so the sort below never reorders the cached list
	const prefix = hostPathPrefix(host);
	services = services.map((service) => ({
		...service,
		servicePath: relativeToHost(service.servicePath, prefix),
	}));

	// Apply filter if provided
	let filteredServices = services;
	if (filter) {
		const lowerFilter = filter.toLowerCase();
		filteredServices = services.filter(
			(service) =>
				service.title.toLowerCase().includes(lowerFilter) ||
				service.technicalName.toLowerCase().includes(lowerFilter) ||
				service.servicePath.toLowerCase().includes(lowerFilter),
		);
	}

	// Sort: Standard SAP services first, then custom Z-services
	filteredServices.sort((a, b) => {
		const aIsStandard = a.technicalName.startsWith('API_') || a.technicalName.startsWith('C_');
		const bIsStandard = b.technicalName.startsWith('API_') || b.technicalName.startsWith('C_');
		if (aIsStandard && !bIsStandard) return -1;
		if (!aIsStandard && bIsStandard) return 1;
		return a.technicalName.localeCompare(b.technicalName);
	});

	const results: INodeListSearchItems[] = filteredServices.map((service) => ({
		name: serviceLabel(service),
		value: service.servicePath,
		url: `${host.replace(/\/+$/, '')}${service.servicePath}`,
	}));
	return { results };
}

export const sapODataListSearch = {
	/**
	 * Search SAP OData Services from Gateway Catalog with filtering support
	 *
	 * @param filter - Optional search filter string
	 * @param _paginationToken - Optional pagination token (not used)
	 * @returns Search results with service name, path, and URL
	 */
	async servicePathSearch(
		this: ILoadOptionsFunctions,
		filter?: string,
		_paginationToken?: unknown,
	): Promise<INodeListSearchResult> {
		try {
			return await servicePathResults(this, filter);
		} catch (error) {
			// Catalog errors already carry their reason; anything else (credentials,
			// transport) is shown sanitized, never a guessed list of services
			const message = error instanceof Error ? error.message : String(error);
			if (message.startsWith(CATALOG_UNREADABLE) || message.startsWith(NO_SERVICES_FOUND))
				throw error;
			throw new NodeOperationError(
				this.getNode(),
				`${CATALOG_UNREADABLE}: ${sanitizeErrorMessage(message, 200)}. Enter the service path in "By Path" mode.`,
			);
		}
	},

	/**
	 * Search Entity Sets from $metadata with filtering support
	 *
	 * @param filter - Optional search filter string
	 * @param paginationToken - Optional pagination token (not used for metadata)
	 * @returns Search results with name, value, and optional URL
	 */
	async entitySetSearch(
		this: ILoadOptionsFunctions,
		filter?: string,
		_paginationToken?: unknown,
	): Promise<INodeListSearchResult> {
		// Errors, not hint rows: a row with an empty value could be selected and
		// would save an empty entity set
		const servicePath = currentServicePath(this);
		if (
			!servicePath ||
			servicePath === '/sap/opu/odata/sap' ||
			servicePath === '/sap/opu/odata/sap/'
		) {
			throw new NodeOperationError(
				this.getNode(),
				'No service selected. Select a service first, or enter its path in "By Path" mode.',
			);
		}

		try {
			const { credentials } = await getSapCredentialInfo(this);

			// Shared with the other dropdowns: one $metadata fetch per connection
			const { entitySets } = await metadataLists(this, servicePath);

			// Apply filter if provided
			let filteredEntitySets = entitySets;
			if (filter) {
				const lowerFilter = filter.toLowerCase();
				filteredEntitySets = entitySets.filter((entitySet) =>
					entitySet.toLowerCase().includes(lowerFilter),
				);
			}

			// Build OData URL for each entity set
			const host = credentials.host as string;
			const results: INodeListSearchItems[] = filteredEntitySets.map((entitySet) => ({
				name: entitySet,
				value: entitySet,
				url: `${host}${servicePath}${entitySet}`,
			}));

			return { results };
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);

			// Check if this is a 403 Forbidden error
			const isForbidden =
				errorMessage.toLowerCase().includes('forbidden') ||
				errorMessage.toLowerCase().includes('403');

			if (isForbidden) {
				throw new NodeOperationError(
					this.getNode(),
					'Access forbidden: missing SAP authorizations for this service',
					{ description: sanitizeErrorMessage(errorMessage, 200) },
				);
			}

			throw new NodeOperationError(
				this.getNode(),
				`The entity sets could not be read: ${sanitizeErrorMessage(errorMessage, 200)}`,
			);
		}
	},

	// Bound V4 actions and functions of the selected entity set
	async boundOperationSearch(
		this: ILoadOptionsFunctions,
		filter?: string,
	): Promise<INodeListSearchResult> {
		// Errors, not hint rows: a row with an empty value could be selected
		const servicePath = currentServicePath(this);
		const entitySetParam = this.getCurrentNodeParameter('entitySet') as
			| string
			| { value?: string }
			| undefined;
		const entitySet =
			(typeof entitySetParam === 'object' && entitySetParam !== null
				? entitySetParam.value
				: entitySetParam) ?? '';
		if (!servicePath || !entitySet || /^https?:\/\//i.test(entitySet)) {
			throw new NodeOperationError(
				this.getNode(),
				'Select a service and an entity set first, or enter the action or function by name',
			);
		}
		const binding =
			this.getCurrentNodeParameter('operation') === 'callCollectionOperation'
				? 'collection'
				: 'entity';
		let document: Awaited<ReturnType<typeof metadataDocument>>;
		try {
			document = await metadataDocument(this, undefined, servicePath);
		} catch (error) {
			throw readFailure(this, 'The bound actions and functions', error);
		}
		const { schema, lists } = document;
		if (lists.odataVersion !== 'v4') {
			throw new NodeOperationError(
				this.getNode(),
				'Bound actions and functions exist in OData V4 only',
			);
		}
		const lowerFilter = filter?.toLowerCase();
		const operations = boundOperationsFor(schema, lists.boundOperations, entitySet, binding);
		// A name defined in two namespaces is shown with its namespace
		const namespacesByName = new Map<string, Set<string>>();
		for (const operation of operations) {
			namespacesByName.set(
				operation.name,
				(namespacesByName.get(operation.name) ?? new Set()).add(operation.namespace),
			);
		}
		const seen = new Set<string>();
		const results: INodeListSearchItems[] = [];
		for (const operation of operations) {
			const value = boundOperationValue(operation);
			if (
				seen.has(value) ||
				(lowerFilter && !operation.qualifiedName.toLowerCase().includes(lowerFilter))
			)
				continue;
			seen.add(value);
			const label =
				(namespacesByName.get(operation.name)?.size ?? 0) > 1
					? operation.qualifiedName
					: operation.name;
			results.push({ name: `[${operation.kind}] ${label}`, value });
		}
		return { results: results.sort((a, b) => a.name.localeCompare(b.name)) };
	},

	// Search Function Imports, Actions, and Functions from $metadata (for resourceLocator)
	async functionImportSearch(
		this: ILoadOptionsFunctions,
		filter?: string,
		_paginationToken?: unknown,
	): Promise<INodeListSearchResult> {
		// Errors, not hint rows: a row with an empty value could be selected
		const servicePath = currentServicePath(this);
		if (
			!servicePath ||
			servicePath === '/sap/opu/odata/sap' ||
			servicePath === '/sap/opu/odata/sap/'
		) {
			throw new NodeOperationError(
				this.getNode(),
				'No service selected. Select a service first, or enter its path in "By Path" mode.',
			);
		}

		// Callables with their type, from the cached $metadata
		let callables: Awaited<ReturnType<typeof metadataLists>>['callables'];
		try {
			({ callables } = await metadataLists(this, servicePath));
		} catch (error) {
			throw readFailure(this, 'The function imports', error);
		}

		// Apply filter if provided
		let filtered = callables;
		if (filter) {
			const lowerFilter = filter.toLowerCase();
			filtered = callables.filter((c) => c.name.toLowerCase().includes(lowerFilter));
		}

		const typeLabels: Record<string, string> = {
			FunctionImport: 'Function Import',
			Action: 'Action',
			Function: 'Function',
		};

		const results: INodeListSearchItems[] = filtered.map((c) => ({
			name: `[${typeLabels[c.type]}] ${c.name}`,
			value: `${c.type}::${c.name}`,
		}));

		return { results };
	},
};

/**
 * The error of a picker whose $metadata cannot be read. A 403 names the
 * missing SAP authorizations; any other reason is sanitized.
 */
function readFailure(
	context: ILoadOptionsFunctions,
	subject: string,
	error: unknown,
): NodeOperationError {
	const message = error instanceof Error ? error.message : String(error);
	const lower = message.toLowerCase();
	if (lower.includes('forbidden') || lower.includes('403')) {
		return new NodeOperationError(
			context.getNode(),
			'Access forbidden: missing SAP authorizations for this service',
			{ description: sanitizeErrorMessage(message, 200) },
		);
	}
	return new NodeOperationError(
		context.getNode(),
		`${subject} could not be read: ${sanitizeErrorMessage(message, 200)}`,
	);
}
