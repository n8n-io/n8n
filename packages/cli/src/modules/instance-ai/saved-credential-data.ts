import { Container } from '@n8n/di';
import { isNodeParameters, NodeHelpers } from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';

/**
 * Reads saved credential data as a node reads it. Stored data has no default values and
 * keeps the values of hidden fields, so the properties of the type and its parents apply.
 */
export function readSavedCredentialData(
	type: string,
	data: Record<string, unknown>,
): Record<string, unknown> {
	const properties = Container.get(CredentialTypes).getProperties(type);
	const values = isNodeParameters(data)
		? NodeHelpers.getNodeParameters(properties, data, true, false, null, null)
		: null;
	return values ?? data;
}
