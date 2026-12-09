import type { TypeUsage } from '@n8n/api-types';
import { singleFlight } from '@n8n/utils/promise/single-flight';
import { shallowRef } from 'vue';

import type { RestrictedTypeKind } from '../type-availability-policies.constants';

const NO_USAGE: TypeUsage = { uses: 0, workflows: 0, activeWorkflows: 0, projects: 0 };

/**
 * The usage counts of one type kind for a policy page, of the instance or of one project. A type with no entry has no
 * usage. `usageOf` returns `null` until the counts load, or when they do not load, so that the
 * usage cells and lines show no value.
 */
export function useTypeUsage(fetchUsage: () => Promise<Record<string, TypeUsage>>) {
	const usage = shallowRef<Record<string, TypeUsage> | null>(null);

	// Overlapping calls share one request, so two answers cannot race.
	const load = singleFlight(async () => {
		try {
			usage.value = await fetchUsage();
		} catch {
			// Old counts can hide a type that is now in use, so callers treat the usage as unknown.
			usage.value = null;
		}
	});

	function usageOf(typeName: string): TypeUsage | null {
		if (usage.value === null) return null;
		// An own key only: a type name can be an `Object.prototype` key, such as `constructor`.
		return Object.hasOwn(usage.value, typeName) ? usage.value[typeName] : NO_USAGE;
	}

	const isLoaded = () => usage.value !== null;

	return { load, usageOf, isLoaded };
}

/** Reads the usage counts of each kind that has none yet, for example after a failed read. */
export async function loadMissingUsage(
	usage: Record<RestrictedTypeKind, ReturnType<typeof useTypeUsage>>,
	kinds: readonly RestrictedTypeKind[],
): Promise<void> {
	await Promise.all(
		kinds.filter((kind) => !usage[kind].isLoaded()).map(async (kind) => await usage[kind].load()),
	);
}
