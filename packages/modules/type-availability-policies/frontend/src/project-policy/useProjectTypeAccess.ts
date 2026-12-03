import type { PolicyAction } from '@n8n/api-types';
import { computed, onMounted } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import { useRestrictReviewStore } from '../policy-access/restrict-review/restrict-review.store';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { useBulkSelection, type SelectedType } from '../policy-access/useBulkSelection';
import { usePendingTypeAccess, type PendingChange } from '../policy-access/usePendingTypeAccess';
import { isLockedByInstance, setByOf } from './typeAccessSetBy';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

type ProjectTypeAccessRow = TypeAccessRow & { setBy: TypeAccessSetBy };

/** The access of every type of one kind in the open project, for a tab of the project page. */
export function useProjectTypeAccess(kind: RestrictedTypeKind) {
	const store = useProjectPolicyStore();
	const { loadAccess, setAccessMany } = usePolicyAccess(store, [kind]);
	const restrictReview = useRestrictReviewStore();
	const { pending, start, settle } = usePendingTypeAccess(() => store.typeAccess[kind]?.version);

	const types = computed<ProjectTypeAccessRow[]>(() =>
		Array.from(store.typeAccess[kind]?.types.values() ?? [], (type) => {
			const pick = pending.get(type.name);
			return {
				name: type.name,
				access: pick?.access ?? type.access,
				matchedRuleId: type.matchedRuleId,
				editable: !isLockedByInstance(type),
				checking: restrictReview.isChecking(kind, type.name),
				setBy: setByOf(type, pick?.access),
			};
		}),
	);

	const loading = computed(() => store.accessLoading[kind] || store.loadStates[kind] === 'loading');

	// A read that failed before the tab opened gets another try. A read that still runs does not.
	onMounted(() => {
		if (!loading.value) void loadAccess();
	});

	/**
	 * Restricts the types, or allows them again, in one save. Types that a project cannot change, or
	 * that already have the access, are left out. A restriction saves only when `review` approves it.
	 * Allowed removes the rule of the project, because a project can only restrict more: an `allow`
	 * rule would show the type as set by the project. Returns `true` when the save went through.
	 */
	async function applyChange(
		selected: readonly SelectedType[],
		access: PolicyAction,
		review: (toChange: SelectedType[]) => Promise<boolean>,
	): Promise<boolean> {
		if (access !== 'allow' && access !== 'deny') return false;

		const byName = new Map(types.value.map((type) => [type.name, type]));
		const editable = selected.filter(({ name }) => byName.get(name)?.editable);
		// A restriction that still waits for its review does not show yet, so the filter below
		// would drop the Allowed choice that replaces it.
		if (access === 'allow') {
			restrictReview.supersede(
				kind,
				editable.map(({ name }) => name),
			);
		}

		const toChange = editable.filter(({ name }) => {
			// A save that still runs can fail, so its access does not count as the current access.
			const change = pending.get(name);
			const unsaved = change !== undefined && change.savedVersion === undefined;
			return byName.get(name)?.access !== access || unsaved;
		});
		if (toChange.length === 0) return false;
		// A refused review leaves no pending entry, so the rows keep their access.
		if (access === 'deny' && !(await review(toChange))) return false;

		const names = toChange.map(({ name }) => name);
		const changes = names.map((name): [string, PendingChange] => [name, start(name, access)]);
		const result = await setAccessMany(kind, names, access === 'allow' ? 'inherit' : 'deny');
		settle(changes, result.status === 'saved' ? result.version : undefined);
		return result.status === 'saved';
	}

	async function changeAccess(typeName: string, access: PolicyAction, label: string) {
		await applyChange(
			[{ name: typeName, label }],
			access,
			async ([type]) =>
				await restrictReview.reviewChange(store, kind, type.name, 'deny', type.label),
		);
	}

	/** A bulk restriction asks once for all the selected types that this project uses. */
	async function changeAccessMany(
		selected: readonly SelectedType[],
		access: PolicyAction,
	): Promise<boolean> {
		return await applyChange(
			selected,
			access,
			async (toChange) => await restrictReview.reviewBulkRestrict(store, kind, toChange),
		);
	}

	const { selection, bulkBusy, bulkChange } = useBulkSelection(changeAccessMany);

	return { types, loading, changeAccess, changeAccessMany, selection, bulkBusy, bulkChange };
}
