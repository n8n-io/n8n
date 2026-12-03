import type { PolicyAction } from '@n8n/api-types';

import type { PolicySaveResult } from './policyAccessState';
import {
	useRestrictReviewStore,
	type ReviewedAccess,
	type ReviewUsageSource,
} from './restrict-review/restrict-review.store';
import type { TypeAccessRow } from './typeAccessTable.types';
import type { SelectedType } from './useBulkSelection';
import type { PendingChange, PendingTypeAccess } from './usePendingTypeAccess';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

type TypeAccessChangeOptions = {
	pending: PendingTypeAccess;
	/** The counts that the review shows before a type in use is restricted. */
	usage: ReviewUsageSource;
	/** The row that the page shows for a type, with its pending pick applied. */
	rowOf: (name: string) => TypeAccessRow | undefined;
	/** The access values that this page can set. All of them when not set. */
	actions?: readonly PolicyAction[];
	save: (names: string[], access: PolicyAction) => Promise<PolicySaveResult>;
	/** Runs after a bulk change saves. `count` is how many types the save changed. */
	onBulkSaved?: (access: PolicyAction, count: number) => void;
};

/** Changes the access of the types of one kind, for one row or for the selected rows. */
export function useTypeAccessChanges(kind: RestrictedTypeKind, options: TypeAccessChangeOptions) {
	const restrictReview = useRestrictReviewStore();
	const { start, settle, isUnsaved } = options.pending;

	/**
	 * Gives the types the same access in one save. Types that cannot change here, or that already
	 * have the access, are left out. A change that takes an allowed type away from workflows saves
	 * only when `review` approves it. Returns how many types the save changed, or `null` when
	 * nothing saved.
	 */
	async function applyChange(
		selected: readonly SelectedType[],
		access: PolicyAction,
		review: (toReview: SelectedType[], access: ReviewedAccess, total: number) => Promise<boolean>,
	): Promise<number | null> {
		if (options.actions && !options.actions.includes(access)) return null;

		const editable = selected.flatMap((type) => {
			const row = options.rowOf(type.name);
			return row?.editable ? [{ type, current: row.access }] : [];
		});
		const reviewed: ReviewedAccess | null = access === 'allow' ? null : access;
		// Projects decide restricts an allowed type in every project without an allow rule, but
		// loosens a restricted one.
		const needsReview = ({ current }: { current: PolicyAction }) =>
			access === 'deny' || (access === 'delegate' && current === 'allow');
		// A change that still waits for its review does not show yet, so the filter below would drop
		// the choice that replaces it.
		restrictReview.supersede(
			kind,
			editable.filter((entry) => !needsReview(entry)).map(({ type }) => type.name),
		);

		// A save of the current access is not a no-op: the server can add a rule that names the type.
		const toChange = editable.filter(
			({ type, current }) => current !== access || isUnsaved(type.name),
		);
		if (toChange.length === 0) return null;
		const toReview = toChange.filter(needsReview).map(({ type }) => type);
		// A refused review leaves no pending entry, so the rows keep their access.
		if (reviewed && toReview.length > 0 && !(await review(toReview, reviewed, toChange.length))) {
			return null;
		}

		const names = toChange.map(({ type }) => type.name);
		const changes = names.map((name): [string, PendingChange] => [name, start(name, access)]);
		const result = await options.save(names, access);
		settle(changes, result.status === 'saved' ? result.version : undefined);
		return result.status === 'saved' ? names.length : null;
	}

	/** `label` names the type in the review that asks before a type in use is restricted. */
	async function changeAccess(typeName: string, access: PolicyAction, label: string) {
		await applyChange(
			[{ name: typeName, label }],
			access,
			async ([type], reviewed) =>
				await restrictReview.reviewChange(options.usage, kind, reviewed, type.name, type.label),
		);
	}

	/** A bulk change that needs a review asks once for all the selected types in use. */
	async function changeAccessMany(
		selected: readonly SelectedType[],
		access: PolicyAction,
	): Promise<boolean> {
		const count = await applyChange(
			selected,
			access,
			async (toReview, reviewed, total) =>
				await restrictReview.reviewBulkRestrict(options.usage, kind, reviewed, toReview, total),
		);
		if (count === null) return false;
		options.onBulkSaved?.(access, count);
		return true;
	}

	const isChecking = (typeName: string) => restrictReview.isChecking(kind, typeName);

	return {
		isChecking,
		changeAccess,
		changeAccessMany,
	};
}
