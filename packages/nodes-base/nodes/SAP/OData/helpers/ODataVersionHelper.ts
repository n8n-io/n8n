import type { IExecuteFunctions, IDataObject } from 'n8n-workflow';
import { getSapCredentialInfo } from './CredentialResolver';
import { metadataDocument } from '../transport/MetadataLoader';

/**
 * The payload behind a top-level `value` of a V4 response: the entries of a
 * collection, or the scalar or complex result of an operation. Both carry
 * only `value` and annotations. An entity is returned as it is, even when it
 * has a property named `value`: its context ends in /$entity, or it has
 * other properties.
 */
export function unwrapV4Value(response: Record<string, unknown>): unknown {
	if (!('value' in response)) return response;
	const context = response['@odata.context'];
	if (typeof context === 'string' && context.endsWith('/$entity')) return response;
	const hasProperties = Object.keys(response).some((key) => key !== 'value' && !key.includes('@'));
	return hasProperties ? response : response.value;
}

/**
 * Helper class for handling OData V2 and V4 version-specific logic.
 * Provides methods for version detection, query parameter mapping,
 * and response parsing based on OData protocol version.
 */
export class ODataVersionHelper {
	/**
	 * The OData version of the item's service: the version set in the
	 * connection options, else the Version of the service's $metadata. The
	 * document comes from the schema cache, so the version, the type
	 * conversion and the key types share one download. Without a readable
	 * $metadata the version is V2; the schema cache retries a failed lookup
	 * after a short delay, not for every item.
	 *
	 * @param context - Execution context
	 * @param servicePath - Optional pre-resolved service path; resolved from
	 *   the node parameters when omitted
	 * @param itemIndex - Item whose connection options apply
	 * @returns The OData version ('v2' or 'v4')
	 */
	static async getODataVersion(
		context: IExecuteFunctions,
		servicePath?: string,
		itemIndex = 0,
	): Promise<'v2' | 'v4'> {
		const { credentials } = await getSapCredentialInfo(context, itemIndex);
		const configuredVersion = credentials.version || 'auto';

		// If explicitly configured, use that
		if (configuredVersion === 'v2' || configuredVersion === 'v4') {
			return configuredVersion;
		}

		try {
			const { lists } = await metadataDocument(context, itemIndex, servicePath);
			return lists.odataVersion ?? 'v2';
		} catch {
			return 'v2';
		}
	}

	/**
	 * Get version-specific query parameters
	 *
	 * @param version - OData version
	 * @param params - Common parameter names
	 * @returns Version-specific parameter mapping
	 */
	static getVersionSpecificParams(version: 'v2' | 'v4', params: IDataObject): IDataObject {
		const result: IDataObject = { ...params };

		// Handle count parameter
		if ('count' in params) {
			if (version === 'v4') {
				result['$count'] = params.count;
			} else {
				result['$inlinecount'] = params.count ? 'allpages' : 'none';
			}
			delete result.count;
		}

		// Handle pagination count
		if (params.includeCount === true) {
			if (version === 'v4') {
				result['$count'] = true;
			} else {
				result['$inlinecount'] = 'allpages';
			}
			delete result.includeCount;
		}

		return result;
	}

	/**
	 * Get total count from response
	 *
	 * @param response - OData response
	 * @param version - OData version
	 * @returns Total count or undefined
	 */
	static getTotalCount(
		response: Record<string, unknown>,
		version: 'v2' | 'v4',
	): number | undefined {
		// V2: d.__count, delivered as a string by SAP; V4: @odata.count as a number
		const raw =
			version === 'v2'
				? (response.d as Record<string, unknown> | undefined)?.__count
				: response['@odata.count'];
		// Only a non-negative safe integer is a count; anything else is reported as missing
		const value =
			typeof raw === 'string'
				? /^\d+$/.test(raw.trim())
					? Number(raw.trim())
					: NaN
				: typeof raw === 'number'
					? raw
					: NaN;
		return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
	}
}
