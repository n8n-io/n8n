import type { SerializedCredential, SerializedCredentialData } from '@n8n/api-types';
import isEqual from 'lodash/isEqual';
import type { INodeProperties } from 'n8n-workflow';

import type { CredentialTypes } from '@/credential-types';

import {
	isExpressionOnly,
	NEVER_EXPORTED_KEYS,
	omitNeverExportedKeys,
} from './credential-export-policy';
import { isSettingValue, resolveCredentialProperties } from './credential-shareable-values';

// A secret can never have one of these types, so a value of such a field may travel in a package.
const CONTROLLER_FIELD_TYPES = new Set<INodeProperties['type']>([
	'boolean',
	'options',
	'multiOptions',
]);

function isControllerField(property: INodeProperties): boolean {
	return CONTROLLER_FIELD_TYPES.has(property.type) && property.typeOptions?.password !== true;
}

/** Field names that a field's `displayOptions` read. Keys such as `@version` are not field names. */
function displayDependencies(property: INodeProperties): string[] {
	const { show, hide } = property.displayOptions ?? {};
	return [...Object.keys(show ?? {}), ...Object.keys(hide ?? {})].filter(
		(key) => !key.startsWith('@'),
	);
}

/**
 * Returns the names of the plain fields that decide whether the `seedFields` show.
 * Walks up the chain, because a controller can be hidden by another controller.
 * Returns only fields that cannot hold a secret.
 */
export function findDisplayControllers(
	properties: INodeProperties[],
	seedFields: Iterable<string>,
): Set<string> {
	const byName = new Map(properties.map((property) => [property.name, property]));
	const visited = new Set<string>();
	const controllers = new Set<string>();
	const queue = [...seedFields];

	while (queue.length > 0) {
		const name = queue.pop()!;
		if (visited.has(name)) continue;
		visited.add(name);

		const property = byName.get(name);
		if (!property) continue;

		for (const dependency of displayDependencies(property)) {
			const controller = byName.get(dependency);
			if (!controller) continue;
			if (isControllerField(controller)) controllers.add(dependency);
			queue.push(dependency);
		}
	}

	return controllers;
}

/**
 * Whether a plain value is one that a controller field can hold: a boolean for a toggle, and a
 * listed option value (or values) for an options field. It follows the setting rule of the
 * package readers, without numbers.
 */
export function isConfirmedControllerValue(
	properties: INodeProperties[],
	name: string,
	value: unknown,
): value is string | boolean | string[] {
	const property = properties.find((candidate) => candidate.name === name);
	return (
		property !== undefined &&
		CONTROLLER_FIELD_TYPES.has(property.type) &&
		isSettingValue(properties, name, value)
	);
}

/**
 * Keeps the values that may travel in a package: expressions, and plain values of fields that
 * decide which expression fields show. Drops every other value. Without the credential type
 * (`properties` is `undefined`), only expressions stay.
 */
export function keepConfirmedCredentialData(
	data: SerializedCredentialData,
	properties: INodeProperties[] | undefined,
): { data: SerializedCredentialData | undefined; dropped: string[] } {
	const expressionKeys = Object.keys(data).filter(
		(key) => !NEVER_EXPORTED_KEYS.has(key) && isExpressionOnly(data[key]),
	);
	const controllers =
		properties === undefined
			? new Set<string>()
			: findDisplayControllers(properties, expressionKeys);

	const kept: SerializedCredentialData = {};
	const dropped: string[] = [];
	for (const [key, value] of Object.entries(data)) {
		if (expressionKeys.includes(key)) {
			// A never-exported key inside an expression value is removed, as the exporter does.
			const cleaned = omitNeverExportedKeys(value);
			kept[key] = cleaned;
			if (!isEqual(cleaned, value)) dropped.push(key);
		} else if (
			properties !== undefined &&
			controllers.has(key) &&
			isConfirmedControllerValue(properties, key, value)
		) {
			kept[key] = value;
		} else {
			dropped.push(key);
		}
	}

	return { data: Object.keys(kept).length > 0 ? kept : undefined, dropped };
}

/**
 * Applies the package reader rule to a credential file: keep expressions and the values of fields
 * that control which expression fields show, and drop everything else. `dropped` names the fields,
 * never a value.
 */
export function dropUnconfirmedCredentialData(
	credential: SerializedCredential,
	credentialTypes: CredentialTypes,
): { credential: SerializedCredential; dropped: string[] } {
	if (credential.data === undefined) return { credential, dropped: [] };

	const properties = resolveCredentialProperties(credentialTypes, credential.type);
	const { data, dropped } = keepConfirmedCredentialData(credential.data, properties);
	if (dropped.length === 0) return { credential, dropped };

	const { data: _discarded, ...rest } = credential;
	return {
		credential: { ...rest, ...(data !== undefined ? { data } : {}), dataIsComplete: false },
		dropped,
	};
}
