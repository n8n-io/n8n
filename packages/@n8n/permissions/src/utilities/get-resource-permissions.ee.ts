import { RESOURCES } from '../constants.ee';
import type { Scope } from '../types.ee';

type ExtractScopePrefixSuffix<T> = T extends `${infer Prefix}:${infer Suffix}`
	? [Prefix, Suffix]
	: never;
type ActionBooleans<T extends readonly string[]> = {
	[K in T[number]]?: boolean;
};
export type PermissionsRecord = {
	[K in keyof typeof RESOURCES]: ActionBooleans<(typeof RESOURCES)[K]>;
};

const RESOURCE_NAMES = Object.keys(RESOURCES);

// The editor calls this for each project and each menu, so it reads each scope only once.
export const getResourcePermissions = (
	resourceScopes: readonly Scope[] = [],
): PermissionsRecord => {
	const permissions: Record<string, Record<string, boolean>> = {};
	for (const resource of RESOURCE_NAMES) permissions[resource] = {};

	for (const scope of resourceScopes) {
		const [resource, action] = scope.split(':') as ExtractScopePrefixSuffix<Scope>;
		if (Object.hasOwn(permissions, resource)) permissions[resource][action] = true;
	}

	return permissions as PermissionsRecord;
};
