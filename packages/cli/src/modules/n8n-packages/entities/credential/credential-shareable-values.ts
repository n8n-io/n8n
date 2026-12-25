import type { SerializedCredential, SerializedCredentialData } from '@n8n/api-types';
import isEqual from 'lodash/isEqual';
import {
	DOMAIN_RESTRICTION_DOMAINS_FIELD,
	DOMAIN_RESTRICTION_DOMAINS_MODE,
	DOMAIN_RESTRICTION_MODE_FIELD,
	type INodeProperties,
} from 'n8n-workflow';

import type { CredentialTypes } from '@/credential-types';

import {
	isExpressionOnly,
	NEVER_EXPORTED_KEYS,
	omitNeverExportedKeys,
} from './credential-export-policy';

/**
 * The rule for which credential values travel in a package. The exporter, the check before the
 * write and the package readers all use it, so what goes into a file can also come out of it.
 *
 * A value travels when it is an expression, a setting, or the allowed domains list together with
 * its mode. A setting is a plain value of a toggle, dropdown, multi-select or number field that the
 * credential type declares and that has no password flag. The password flag marks the secrets.
 * A number can still be an identifier of the source environment, such as an account id, and
 * it travels with the other settings.
 */

/**
 * The fields of a credential type, with the fields of its parent types (`extends`), as the
 * credential runtime reads them. Returns `undefined` when this instance does not know the type or
 * cannot load it, or one of its parent types: a broken community credential cannot abort an import.
 */
export function resolveCredentialProperties(
	credentialTypes: CredentialTypes,
	typeName: string,
): INodeProperties[] | undefined {
	if (!credentialTypes.recognizes(typeName)) return undefined;

	try {
		return credentialTypes.getProperties(typeName);
	} catch {
		return undefined;
	}
}

function optionValues(property: INodeProperties): unknown[] {
	return (property.options ?? []).flatMap((option) => ('value' in option ? [option.value] : []));
}

/** Whether a plain value is a setting: a value that the declared field can hold. */
export function isSettingValue(
	properties: INodeProperties[],
	name: string,
	value: unknown,
): value is string | number | boolean | string[] {
	const property = properties.find((candidate) => candidate.name === name);
	if (!property || property.typeOptions?.password === true) return false;

	switch (property.type) {
		case 'boolean':
			return typeof value === 'boolean';
		case 'number':
			return (
				typeof value === 'number' &&
				Number.isFinite(value) &&
				(property.typeOptions?.minValue === undefined || value >= property.typeOptions.minValue) &&
				(property.typeOptions?.maxValue === undefined || value <= property.typeOptions.maxValue)
			);
		case 'options':
			return optionValues(property).includes(value);
		case 'multiOptions':
			return Array.isArray(value) && value.every((entry) => optionValues(property).includes(entry));
		default:
			return false;
	}
}

/**
 * The domain list travels only with the mode that uses it, so a restricted credential stays
 * restricted. The type must declare both fields as n8n does: a type with its own field of the
 * same name and another meaning gets no special treatment.
 */
function isDomainListValue(
	properties: INodeProperties[],
	data: Record<string, unknown>,
	name: string,
	value: unknown,
): value is string {
	if (name !== DOMAIN_RESTRICTION_DOMAINS_FIELD || typeof value !== 'string') return false;

	const list = properties.find((property) => property.name === name);
	if (list?.type !== 'string' || list.typeOptions?.password === true) return false;

	const mode = data[DOMAIN_RESTRICTION_MODE_FIELD];
	return (
		mode === DOMAIN_RESTRICTION_DOMAINS_MODE &&
		isSettingValue(properties, DOMAIN_RESTRICTION_MODE_FIELD, mode)
	);
}

/** Whether a plain (non-expression) value may travel in a package. */
export function isShareablePlainValue(
	properties: INodeProperties[],
	data: Record<string, unknown>,
	name: string,
	value: unknown,
): value is string | number | boolean | string[] {
	return (
		isSettingValue(properties, name, value) || isDomainListValue(properties, data, name, value)
	);
}

/**
 * Keeps the values that may travel in a package. Without the credential type (`properties` is
 * `undefined`), only expressions stay. Two kinds of loss are reported apart:
 * - `dropped`: the key does not travel at all.
 * - `cleaned`: the key travels, but a never-exported key inside its expression value does not.
 */
export function keepShareableCredentialData(
	data: SerializedCredentialData,
	properties: INodeProperties[] | undefined,
): { data: SerializedCredentialData | undefined; dropped: string[]; cleaned: string[] } {
	const kept: SerializedCredentialData = {};
	const dropped: string[] = [];
	const cleaned: string[] = [];
	for (const [key, value] of Object.entries(data)) {
		if (NEVER_EXPORTED_KEYS.has(key)) {
			dropped.push(key);
		} else if (isExpressionOnly(value)) {
			const withoutNeverExported = omitNeverExportedKeys(value);
			kept[key] = withoutNeverExported;
			if (!isEqual(withoutNeverExported, value)) cleaned.push(key);
		} else if (properties !== undefined && isShareablePlainValue(properties, data, key, value)) {
			kept[key] = value;
		} else {
			dropped.push(key);
		}
	}

	return { data: Object.keys(kept).length > 0 ? kept : undefined, dropped, cleaned };
}

/** Whether the data travels as it is: nothing is dropped and nothing is cleaned. */
export function isShareableCredentialData(
	data: SerializedCredentialData,
	properties: INodeProperties[] | undefined,
): boolean {
	const { dropped, cleaned } = keepShareableCredentialData(data, properties);
	return dropped.length === 0 && cleaned.length === 0;
}

function hasValue(value: unknown): boolean {
	if (value === undefined || value === null || value === '') return false;
	if (Array.isArray(value)) return value.length > 0;
	if (typeof value === 'object') return Object.keys(value).length > 0;
	return true;
}

/**
 * The names of the fields that have a value on the source and are not in the package as they
 * are. Never a value. With a known credential type, only declared fields count: a stored value
 * of a removed field is nothing that a user can enter.
 */
export function findOmittedFields(
	source: Record<string, unknown>,
	exported: SerializedCredentialData | undefined,
	properties: INodeProperties[] | undefined,
): string[] {
	const declared = properties && new Set(properties.map(({ name }) => name));
	return Object.entries(source)
		.filter(
			([key, value]) =>
				!NEVER_EXPORTED_KEYS.has(key) &&
				(declared === undefined || declared.has(key)) &&
				hasValue(value) &&
				!isEqual(exported?.[key], value),
		)
		.map(([key]) => key)
		.sort();
}

/**
 * Applies the rule to a credential file that a package reader opens. A field that loses content
 * joins `omittedFields` and makes the data incomplete. `omitted` names the fields, never a value.
 */
export function dropUnshareableCredentialData(
	credential: SerializedCredential,
	credentialTypes: CredentialTypes,
): { credential: SerializedCredential; omitted: string[] } {
	if (credential.data === undefined) return { credential, omitted: [] };

	const properties = resolveCredentialProperties(credentialTypes, credential.type);
	const { data, dropped, cleaned } = keepShareableCredentialData(credential.data, properties);
	const omitted = [...dropped, ...cleaned];
	const omittedFields =
		omitted.length > 0
			? [...new Set([...(credential.omittedFields ?? []), ...omitted])].sort()
			: credential.omittedFields;
	// An older file without the list keeps its own flag.
	if (omittedFields === undefined) return { credential, omitted };

	const { data: _discarded, ...rest } = credential;
	return {
		credential: {
			...rest,
			...(data !== undefined ? { data } : {}),
			omittedFields,
			// Completeness follows the list, so the file cannot contradict itself.
			dataIsComplete: omittedFields.length === 0,
		},
		omitted,
	};
}
