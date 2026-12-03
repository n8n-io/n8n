import type { PolicyAction } from '@n8n/api-types';

import type { PolicySaveResult } from './policyAccessState';
import {
	useRestrictReviewStore,
	type ReviewUsageSource,
} from './restrict-review/restrict-review.store';
import type { TypeAccessRow } from './typeAccessTable.types';
import { useBulkSelection, type SelectedType } from './useBulkSelection';
import {
	usePendingTypeAccess,
	type PendingChange,
	type PendingTypeAccess,
} from './usePendingTypeAccess';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

type TypeAccessChangeOptions = (
	| {
			/** The version of the access that the page shows, or `undefined` before the first read. */
			accessVersion: () => number | undefined;
	  }
	| {
			/** Picks that another view of the same types also shows. */
			pending: PendingTypeAccess;
	  }
) & {
	/** The counts that the review shows before a type in use is restricted. */
	usage: ReviewUsageSource;
	/** The rows that the page shows, with the pending picks applied. */
	rows: () => readonly TypeAccessRow[];
	/** The access values that this page can set. All of them when not set. */
	actions?: readonly PolicyAction[];
	save: (names: string[], access: PolicyAction) => Promise<PolicySaveResult>;
};

/** Changes the access of the types of one kind, for one row or for the selected rows. */
export function useTypeAccessChanges(kind: RestrictedTypeKind, options: TypeAccessChangeOptions) {
	const restrictReview = useRestrictReviewStore();
	const { pending, start, settle, isUnsaved } =
		'pending' in options ? options.pending : usePendingTypeAccess(options.accessVersion);

	/**
	 * Gives the types the same access in one save. Types that cannot change here, or that already
	 * have the access, are left out. A restriction saves only when `review` approves it. Returns
	 * `true` when the save went through.
	 */
	async function applyChange(
		selected: readonly SelectedType[],
		access: PolicyAction,
		review: (toChange: SelectedType[]) => Promise<boolean>,
	): Promise<boolean> {
		if (options.actions && !options.actions.includes(access)) return false;

		const byName = new Map(options.rows().map((row) => [row.name, row]));
		const editable = selected.filter(({ name }) => byName.get(name)?.editable);
		// A restriction that still waits for its review does not show yet, so the filter below
		// would drop the choice that replaces it.
		if (access !== 'deny') {
			restrictReview.supersede(
				kind,
				editable.map(({ name }) => name),
			);
		}

		// A save of the current access is not a no-op: the server can add a rule that names the type.
		const toChange = editable.filter(
			({ name }) => byName.get(name)?.access !== access || isUnsaved(name),
		);
		if (toChange.length === 0) return false;
		// A refused review leaves no pending entry, so the rows keep their access.
		if (access === 'deny' && !(await review(toChange))) return false;

		const names = toChange.map(({ name }) => name);
		const changes = names.map((name): [string, PendingChange] => [name, start(name, access)]);
		const result = await options.save(names, access);
		settle(changes, result.status === 'saved' ? result.version : undefined);
		return result.status === 'saved';
	}

	/** `label` names the type in the review that asks before a type in use is restricted. */
	async function changeAccess(typeName: string, access: PolicyAction, label: string) {
		await applyChange(
			[{ name: typeName, label }],
			access,
			async ([type]) =>
				await restrictReview.reviewChange(options.usage, kind, type.name, type.label),
		);
	}

	/** A bulk restriction asks once for all the selected types in use. */
	async function changeAccessMany(
		selected: readonly SelectedType[],
		access: PolicyAction,
	): Promise<boolean> {
		return await applyChange(
			selected,
			access,
			async (toChange) => await restrictReview.reviewBulkRestrict(options.usage, kind, toChange),
		);
	}

	const isChecking = (typeName: string) => restrictReview.isChecking(kind, typeName);

	return {
		pending,
		isChecking,
		changeAccess,
		changeAccessMany,
		...useBulkSelection(changeAccessMany),
	};
}
