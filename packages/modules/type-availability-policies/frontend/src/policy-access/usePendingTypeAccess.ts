import type { PolicyAction } from '@n8n/api-types';
import { shallowReactive } from 'vue';

export type PendingChange = { access: PolicyAction };

/**
 * The picks that an admin made and the server has not confirmed yet. A save returns the access of
 * the version that it saved, so a pick shows until its save settles.
 */
export function usePendingTypeAccess() {
	const pending = shallowReactive(new Map<string, PendingChange>());

	/** Shows `access` for the type until the save settles. */
	function start(typeName: string, access: PolicyAction): PendingChange {
		const change: PendingChange = { access };
		pending.set(typeName, change);
		return change;
	}

	/** Drops the changes of a settled save, so the rows show the server value. */
	function settle(changes: Array<[string, PendingChange]>) {
		for (const [name, change] of changes) {
			// A later pick on the same row owns the entry now.
			if (pending.get(name) === change) pending.delete(name);
		}
	}

	/**
	 * A save that still runs can fail, so its access does not count as the current access. A change
	 * to the shown access still saves while this is `true`.
	 */
	const isUnsaved = (typeName: string) => pending.has(typeName);

	return { pending, start, settle, isUnsaved, clear: () => pending.clear() };
}

export type PendingTypeAccess = ReturnType<typeof usePendingTypeAccess>;
