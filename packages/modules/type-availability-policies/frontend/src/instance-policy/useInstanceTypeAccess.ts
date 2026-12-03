import type { PolicyAction } from '@n8n/api-types';
import { computed, onMounted } from 'vue';

import { useRestrictReviewStore } from '../policy-access/restrict-review/restrict-review.store';
import { isTypeAccessEditable } from './typeAccessRule';
import { useInstancePolicy } from './useInstancePolicy';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { useBulkSelection } from '../policy-access/useBulkSelection';
import { usePendingTypeAccess, type PendingChange } from '../policy-access/usePendingTypeAccess';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

export type InstanceTypeAccessRow = TypeAccessRow;

/** The access of every type of one kind under the instance policy, for a tab of the admin page. */
export function useInstanceTypeAccess(kind: RestrictedTypeKind) {
	const instancePolicy = useInstancePolicy();
	const restrictReview = useRestrictReviewStore();

	const { pending, start, settle } = usePendingTypeAccess(
		() => instancePolicy.typeAccess[kind]?.version,
	);

	const types = computed<InstanceTypeAccessRow[]>(() =>
		Array.from(instancePolicy.typeAccess[kind]?.types.values() ?? [], (type) => ({
			name: type.name,
			access: pending.get(type.name)?.access ?? type.access,
			matchedRuleId: type.matchedRuleId,
			editable: isTypeAccessEditable(type),
			checking: restrictReview.isChecking(kind, type.name),
			community: type.community,
		})),
	);

	const loading = computed(
		() => instancePolicy.accessLoading[kind] || instancePolicy.loadStates[kind] === 'loading',
	);

	// A read that failed before the tab opened gets another try.
	onMounted(() => {
		void instancePolicy.loadAccess();
	});

	/**
	 * A save that still runs can fail, so its access does not count as the current access. A save
	 * of the current access is not a no-op: the server adds a rule that names the type.
	 */
	function needsChange(type: InstanceTypeAccessRow, access: PolicyAction): boolean {
		const change = pending.get(type.name);
		return type.access !== access || (change !== undefined && change.savedVersion === undefined);
	}

	/** `label` names the type in the review that asks before a type in use is restricted. */
	async function changeAccess(typeName: string, access: PolicyAction, label: string) {
		// A refused review leaves no pending entry, so the row keeps its access.
		const approved = restrictReview.reviewChange(instancePolicy, kind, typeName, access, label);
		if (approved !== true && !(await approved)) return;
		// Allowed can replace a restriction that waited for its review while the type stayed allowed.
		const type = types.value.find(({ name }) => name === typeName);
		if (type && !needsChange(type, access)) return;

		const change = start(typeName, access);
		const result = await instancePolicy.setAccess(kind, typeName, access);
		settle([[typeName, change]], result.status === 'saved' ? result.version : undefined);
	}

	/**
	 * Gives the selected types the same access in one save. Types that cannot change here, or that
	 * already have the access, are left out. A restriction asks once for all the types in use.
	 * Returns `true` when the save went through.
	 */
	async function changeAccessMany(
		selected: ReadonlyArray<{ name: string; label: string }>,
		access: PolicyAction,
	): Promise<boolean> {
		const byName = new Map(types.value.map((type) => [type.name, type]));
		const editable = selected.flatMap((item) => {
			const type = byName.get(item.name);
			return type?.editable ? [{ item, type }] : [];
		});
		if (access !== 'deny') {
			restrictReview.supersede(
				kind,
				editable.map(({ item }) => item.name),
			);
		}

		const toChange = editable
			.filter(({ type }) => needsChange(type, access))
			.map(({ item }) => item);
		if (toChange.length === 0) return false;
		const names = toChange.map(({ name }) => name);

		if (
			access === 'deny' &&
			!(await restrictReview.reviewBulkRestrict(instancePolicy, kind, toChange))
		) {
			return false;
		}

		const changes = names.map((name): [string, PendingChange] => [name, start(name, access)]);
		const result = await instancePolicy.setAccessMany(kind, names, access);
		settle(changes, result.status === 'saved' ? result.version : undefined);
		return result.status === 'saved';
	}

	const { selection, bulkBusy, bulkChange } = useBulkSelection(changeAccessMany);

	return { types, loading, changeAccess, changeAccessMany, selection, bulkBusy, bulkChange };
}
