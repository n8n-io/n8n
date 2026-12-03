import type { PolicyAction } from '@n8n/api-types';
import { shallowReactive, watch } from 'vue';

export type PendingChange = { access: PolicyAction; savedVersion?: number };

/**
 * The picks that an admin made and the server has not confirmed yet. A pick stays on screen until
 * the access of the version that it saved arrives, so a row does not flip back for a moment.
 */
export function usePendingTypeAccess(
	/** The version of the access that the page shows, or `undefined` before the first read. */
	accessVersion: () => number | undefined,
) {
	// A save that does not apply drops its entry, so the row goes back to the server value.
	const pending = shallowReactive(new Map<string, PendingChange>());

	function dropSavedThrough(version: number) {
		for (const [name, change] of pending) {
			if (change.savedVersion !== undefined && change.savedVersion <= version) pending.delete(name);
		}
	}

	// A saved change shows until the access of the version that it saved arrives.
	watch(accessVersion, (version) => {
		if (version !== undefined) dropSavedThrough(version);
	});

	/** Shows `access` for the type until the save settles. */
	function start(typeName: string, access: PolicyAction): PendingChange {
		const change: PendingChange = { access };
		pending.set(typeName, change);
		return change;
	}

	/**
	 * Keeps a change until the access of `savedVersion` arrives, or drops it so the row shows the
	 * server value. `savedVersion` is the version that this save returned, and `undefined` when the
	 * save did not apply.
	 */
	function settle(changes: Array<[string, PendingChange]>, savedVersion: number | undefined) {
		const keep = savedVersion !== undefined && (accessVersion() ?? -1) < savedVersion;
		for (const [name, change] of changes) {
			// A later pick on the same row owns the entry now.
			if (pending.get(name) !== change) continue;
			if (keep) change.savedVersion = savedVersion;
			else pending.delete(name);
		}
	}

	/**
	 * A save that still runs can fail, so its access does not count as the current access. A change
	 * to the shown access still saves while this is `true`.
	 */
	function isUnsaved(typeName: string): boolean {
		const change = pending.get(typeName);
		return change !== undefined && change.savedVersion === undefined;
	}

	/** Drops the saved picks when `version` is newer than each of them. */
	function dropSavedBefore(version: number) {
		for (const change of pending.values()) {
			if (change.savedVersion !== undefined && change.savedVersion >= version) return;
		}
		dropSavedThrough(version - 1);
	}

	return { pending, start, settle, isUnsaved, dropSavedBefore, clear: () => pending.clear() };
}

export type PendingTypeAccess = ReturnType<typeof usePendingTypeAccess>;
