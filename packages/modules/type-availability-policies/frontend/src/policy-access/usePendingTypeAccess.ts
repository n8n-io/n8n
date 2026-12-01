import type { PolicyAction } from '@n8n/api-types';
import { shallowReactive, watch } from 'vue';

export type PendingChange = { access: PolicyAction; savedVersion?: number };

type PendingVersions = {
	/** The version of the access that the page shows, or `undefined` before the first read. */
	accessVersion: () => number | undefined;
	/** The version of the policy that the last save returned. */
	policyVersion: () => number | undefined;
};

/**
 * The picks that an admin made and the server has not confirmed yet. A pick stays on screen until
 * the access of the version that it saved arrives, so a row does not flip back for a moment.
 */
export function usePendingTypeAccess({ accessVersion, policyVersion }: PendingVersions) {
	// A save that does not apply drops its entry, so the row goes back to the server value.
	const pending = shallowReactive(new Map<string, PendingChange>());

	// A saved change shows until the access of the version that it saved arrives.
	watch(accessVersion, (version) => {
		if (version === undefined) return;
		for (const [name, change] of pending) {
			if (change.savedVersion !== undefined && version >= change.savedVersion) {
				pending.delete(name);
			}
		}
	});

	/** Shows `access` for the type until the save settles. */
	function start(typeName: string, access: PolicyAction): PendingChange {
		const change: PendingChange = { access };
		pending.set(typeName, change);
		return change;
	}

	/** Keeps a saved change until its version arrives, or drops it so the row shows the server value. */
	function settle(changes: Array<[string, PendingChange]>, saved: boolean) {
		const savedVersion = policyVersion();
		const currentAccessVersion = accessVersion() ?? -1;
		const keep = saved && savedVersion !== undefined && currentAccessVersion < savedVersion;
		for (const [name, change] of changes) {
			// A later pick on the same row owns the entry now.
			if (pending.get(name) !== change) continue;
			if (keep) change.savedVersion = savedVersion;
			else pending.delete(name);
		}
	}

	return { pending, start, settle };
}
