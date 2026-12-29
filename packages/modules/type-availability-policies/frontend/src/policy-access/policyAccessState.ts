import type { TypeAccessChange } from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { ResponseError } from '@n8n/rest-api-client';
import { markRaw, shallowReactive } from 'vue';

import { usePendingTypeAccess } from './usePendingTypeAccess';
import type { PolicyRuleWarnings } from '../type-availability-policies.api';
import { POLICY_KINDS, type RestrictedTypeKind } from '../type-availability-policies.constants';

type PolicyLoadState = 'idle' | 'loading' | 'loaded' | 'failed';

export type PolicySaveResult =
	| { status: 'saved'; version: number; warnings: PolicyRuleWarnings }
	/**
	 * The state now holds the newer policy, and nothing was saved. `accessError` is set when the
	 * access of its types could not be read.
	 */
	| { status: 'changed'; accessError?: unknown }
	/** Queued before a `changed` save of the same kind, so it was not sent. */
	| { status: 'dropped' }
	/**
	 * The server edits a policy in place only when it has one document of its own. `sent` is false
	 * when the state already knew this and did not send the save.
	 */
	| { status: 'notEditable'; sent: boolean }
	| { status: 'failed'; error: unknown };

export type PolicyLoadResult = { errors: unknown[]; accessErrors: unknown[] };

type LoadKindResult = { error: unknown; accessError: unknown };

/** The access of each type, read from the server for one policy version. */
export type TypeAccessSnapshot<E extends { name: string }> = {
	version: number;
	types: ReadonlyMap<string, E>;
};

export function toTypeAccessSnapshot<E extends { name: string }>(
	version: number,
	types: readonly E[],
): TypeAccessSnapshot<E> {
	return { version, types: new Map(types.map((type) => [type.name, type])) };
}

/**
 * Where the policy and the access of its types come from, and where a change goes. A scope (the
 * instance, or one project) supplies one source, so the state itself does not know the scope.
 * `P` is the policy of one scope, and `E` is one entry of the access of its types.
 */
export type PolicyAccessSource<
	P extends { version: number; scopeId: string | null },
	E extends { name: string },
> = {
	readPolicy: (kind: RestrictedTypeKind) => Promise<P>;
	readAccess: (kind: RestrictedTypeKind) => Promise<TypeAccessSnapshot<E>>;
	/**
	 * Returns the saved policy and the access of its types under that version. Fails with 409 when
	 * `version` is not the current version of the policy.
	 */
	writeAccess: (
		kind: RestrictedTypeKind,
		changes: readonly TypeAccessChange[],
		version: number,
	) => Promise<{ policy: P & { warnings: PolicyRuleWarnings }; access: TypeAccessSnapshot<E> }>;
	/**
	 * Runs when a read or a save brings a newer policy version than the state held, or the policy of
	 * another scope.
	 */
	onPolicyChanged?: (kind: RestrictedTypeKind) => void;
};

const isConflict = (error: unknown) =>
	error instanceof ResponseError && error.httpStatusCode === 409;

/**
 * Loads, reads and saves the policy of one scope. Saves of one kind run one at a time, and a
 * conflict reloads the policy. Call it inside a store, because it holds state.
 */
export function usePolicyAccessState<
	P extends { version: number; scopeId: string | null },
	E extends { name: string },
>(source: PolicyAccessSource<P, E>) {
	const policies: Record<RestrictedTypeKind, P | null> = shallowReactive({
		node: null,
		credential: null,
	});
	const loadStates = shallowReactive<Record<RestrictedTypeKind, PolicyLoadState>>({
		node: 'idle',
		credential: 'idle',
	});
	const notEditable = shallowReactive<Record<RestrictedTypeKind, boolean>>({
		node: false,
		credential: false,
	});

	// Saves of one kind run one at a time, so each sends the version that the previous save returned.
	const saveQueues: Record<RestrictedTypeKind, Promise<unknown>> = {
		node: Promise.resolve(),
		credential: Promise.resolve(),
	};
	// A conflict increments it, so a save queued before the conflict does not apply a change that
	// the admin made on the old policy.
	const generations: Record<RestrictedTypeKind, number> = { node: 0, credential: 0 };
	const loadRequests: Record<RestrictedTypeKind, number> = { node: 0, credential: 0 };
	// A reset increments it, so an answer to a request of the old scope is not taken into the new one.
	let epoch = 0;
	// The installed types can change while the policy version stays, so only the order of the reads
	// tells which answer is current.
	const accessReads = { node: useLatestFetch(), credential: useLatestFetch() };

	const typeAccess = shallowReactive<Record<RestrictedTypeKind, TypeAccessSnapshot<E> | null>>({
		node: null,
		credential: null,
	});
	const accessLoading = shallowReactive<Record<RestrictedTypeKind, boolean>>({
		node: false,
		credential: false,
	});
	/**
	 * `false` when a failed read left the access older than the policy. Old access misses the rules of
	 * the newer policy, so a reader that must not act on it checks it.
	 */
	const isCurrent = (kind: RestrictedTypeKind) =>
		typeAccess[kind]?.version === policies[kind]?.version;

	// The table and the access dialog share the picks of each kind, so both show a change that saves.
	const pendingAccess = markRaw({
		node: usePendingTypeAccess(),
		credential: usePendingTypeAccess(),
	});

	// A failed read can leave a snapshot of the current version that misses the types installed since.
	const accessReadFailed: Record<RestrictedTypeKind, boolean> = { node: false, credential: false };

	/**
	 * Reads the access of the types. Only the latest read of a kind stores its answer or returns its
	 * error, so a late answer to an older read changes nothing. Returns the read error, or `null`.
	 */
	async function loadTypeAccess(kind: RestrictedTypeKind): Promise<unknown> {
		const isLatest = accessReads[kind].next();
		accessLoading[kind] = true;
		try {
			const access = await source.readAccess(kind);
			if (isLatest()) {
				typeAccess[kind] = access;
				accessReadFailed[kind] = false;
			}
			return null;
		} catch (error) {
			if (!isLatest()) return null;
			accessReadFailed[kind] = true;
			return error;
		} finally {
			if (isLatest()) accessLoading[kind] = false;
		}
	}

	/**
	 * Stores the access that a save returned, and ends the reads that still run, so an older answer
	 * does not replace it.
	 */
	function acceptWrittenAccess(kind: RestrictedTypeKind, access: TypeAccessSnapshot<E>): void {
		// A newer policy came from a load, whose own read brings the access of that version.
		const newest = Math.max(typeAccess[kind]?.version ?? -1, policies[kind]?.version ?? -1);
		if (access.version < newest) return;

		accessReads[kind].invalidate();
		typeAccess[kind] = access;
		accessLoading[kind] = false;
		accessReadFailed[kind] = false;
	}

	function accept(kind: RestrictedTypeKind, policy: P): void {
		const current = policies[kind];
		// A scope that was deleted and added again restarts at version 1, so versions compare only
		// inside one scope. A policy that has no scope yet is at version 0.
		const newScope =
			current !== null && policy.scopeId !== null && policy.scopeId !== current.scopeId;
		// Versions only increase, so a late answer to an older request does not replace a newer policy.
		if (current && !newScope && policy.version < current.version) return;

		policies[kind] = policy;
		if (newScope) {
			// The access of the old scope does not describe the new policy, at any version.
			accessReads[kind].invalidate();
			typeAccess[kind] = null;
			accessLoading[kind] = false;
		}
		if (current && (newScope || policy.version > current.version)) {
			// A new version may come from a fix to the policy documents, so the next save tries again.
			notEditable[kind] = false;
			source.onPolicyChanged?.(kind);
		}
	}

	/**
	 * Reads the access of the types again when it is older than the policy, because the server
	 * evaluates the rules, or when the last read failed. Returns the read error, or `null`.
	 */
	async function syncTypeAccess(kind: RestrictedTypeKind): Promise<unknown> {
		const current = policies[kind];
		if (!current) return null;
		if (isCurrent(kind) && !accessReadFailed[kind]) return null;
		return await loadTypeAccess(kind);
	}

	async function loadKind(kind: RestrictedTypeKind): Promise<LoadKindResult> {
		// Only the latest load of a kind sets its state and reports errors, so an older load that ends
		// late does not mark a newer loaded policy as failed or show an outdated error.
		const request = ++loadRequests[kind];
		const requestEpoch = epoch;
		loadStates[kind] = 'loading';
		try {
			const policy = await source.readPolicy(kind);
			if (requestEpoch !== epoch) return { error: null, accessError: null };
			accept(kind, policy);
			const accessError = await loadTypeAccess(kind);
			if (request !== loadRequests[kind]) return { error: null, accessError: null };

			loadStates[kind] = 'loaded';
			return { error: null, accessError };
		} catch (error) {
			if (request !== loadRequests[kind]) return { error: null, accessError: null };

			loadStates[kind] = 'failed';
			return { error, accessError: null };
		}
	}

	/**
	 * Loads the policy of each kind. Returns the errors of the kinds that failed to load, and the
	 * errors of the access reads of the kinds that loaded.
	 */
	async function load(kinds: readonly RestrictedTypeKind[]): Promise<PolicyLoadResult> {
		const results = await Promise.all(kinds.map(async (kind) => await loadKind(kind)));
		return {
			errors: results.flatMap(({ error }) => (error === null ? [] : [error])),
			accessErrors: results.flatMap(({ accessError }) =>
				accessError === null ? [] : [accessError],
			),
		};
	}

	/**
	 * Reads the access of each kind again when it is missing, older than the policy, or its last read
	 * failed. A kind whose policy or access read still runs is left out, because that read is the
	 * current one. Returns the read errors.
	 */
	async function loadAccess(kinds: readonly RestrictedTypeKind[]): Promise<unknown[]> {
		const idle = kinds.filter((kind) => !accessLoading[kind] && loadStates[kind] !== 'loading');
		const errors = await Promise.all(idle.map(async (kind) => await syncTypeAccess(kind)));
		return errors.filter((error) => error !== null);
	}

	/**
	 * Gives each type in `changes` its access, in one write of the policy. The write sends the
	 * version when it starts, after the earlier writes of the same kind, so that it builds on their
	 * result. The server places the rules.
	 */
	async function setAccess(
		kind: RestrictedTypeKind,
		changes: readonly TypeAccessChange[],
	): Promise<PolicySaveResult> {
		const generation = generations[kind];
		const run = saveQueues[kind].then(async () => await runSave(kind, changes, generation));
		// A rejected save must not block the saves after it.
		saveQueues[kind] = run.catch(() => undefined);
		const result = await run;
		if (result.status !== 'changed') return result;

		// Outside the queue, so the next save does not wait for this read.
		const accessError = await syncTypeAccess(kind);
		return accessError === null ? result : { ...result, accessError };
	}

	async function runSave(
		kind: RestrictedTypeKind,
		changes: readonly TypeAccessChange[],
		generation: number,
	): Promise<PolicySaveResult> {
		if (generation !== generations[kind]) return { status: 'dropped' };
		if (notEditable[kind]) return { status: 'notEditable', sent: false };

		const current = policies[kind];
		if (!current) {
			return { status: 'failed', error: new Error(`The ${kind} policy is not loaded`) };
		}

		const saveEpoch = epoch;
		try {
			const { policy, access } = await source.writeAccess(kind, changes, current.version);
			if (saveEpoch !== epoch) return { status: 'dropped' };
			accept(kind, policy);
			acceptWrittenAccess(kind, access);
			return { status: 'saved', version: policy.version, warnings: policy.warnings };
		} catch (error) {
			// A write of the last project does not report to the page of the next one.
			if (saveEpoch !== epoch) return { status: 'dropped' };
			if (!isConflict(error)) return { status: 'failed', error };

			return await resolveConflict(kind, current.version, error, saveEpoch);
		}
	}

	async function resolveConflict(
		kind: RestrictedTypeKind,
		sentVersion: number,
		error: unknown,
		saveEpoch: number,
	): Promise<PolicySaveResult> {
		let latest: P;
		try {
			latest = await source.readPolicy(kind);
		} catch {
			return saveEpoch === epoch ? { status: 'failed', error } : { status: 'dropped' };
		}
		if (saveEpoch !== epoch) return { status: 'dropped' };

		// Only a new version means that the policy changed. A 409 at the same version is the server
		// refusing the in-place edit, which a load does not fix.
		if (latest.version === sentVersion) {
			notEditable[kind] = true;
			return { status: 'notEditable', sent: true };
		}

		generations[kind]++;
		accept(kind, latest);
		return { status: 'changed' };
	}

	/** Forgets the policy and the access of the old scope, for a source that now serves another one. */
	function reset(): void {
		epoch++;
		for (const kind of POLICY_KINDS) {
			policies[kind] = null;
			typeAccess[kind] = null;
			loadStates[kind] = 'idle';
			notEditable[kind] = false;
			accessLoading[kind] = false;
			accessReadFailed[kind] = false;
			pendingAccess[kind].clear();
			// A save that waits in the queue belongs to the old scope too.
			generations[kind]++;
			loadRequests[kind]++;
			// Ends the latest read of the kind, so a late answer does not store anything.
			accessReads[kind].next();
		}
	}

	return {
		policies,
		loadStates,
		notEditable,
		typeAccess,
		accessLoading,
		pendingAccess,
		isCurrent,
		load,
		loadAccess,
		setAccess,
		reset,
	};
}
