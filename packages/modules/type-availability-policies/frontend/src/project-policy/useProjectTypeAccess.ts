import type { PolicyAction } from '@n8n/api-types';
import { computed, onMounted } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { useBulkSelection } from '../policy-access/useBulkSelection';
import { usePendingTypeAccess, type PendingChange } from '../policy-access/usePendingTypeAccess';
import { isLockedByInstance, setByOf } from './typeAccessSetBy';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

type ProjectTypeAccessRow = TypeAccessRow & { setBy: TypeAccessSetBy };

/** The access of every type of one kind in the open project, for a tab of the project page. */
export function useProjectTypeAccess(kind: RestrictedTypeKind) {
	const store = useProjectPolicyStore();
	const { loadAccess, setAccessMany } = usePolicyAccess(store, [kind]);
	const { pending, start, settle } = usePendingTypeAccess({
		accessVersion: () => store.typeAccess[kind]?.version,
		policyVersion: () => store.policies[kind]?.version,
	});

	const types = computed<ProjectTypeAccessRow[]>(() =>
		Array.from(store.typeAccess[kind]?.types.values() ?? [], (type) => {
			const pick = pending.get(type.name);
			return {
				name: type.name,
				access: pick?.access ?? type.access,
				matchedRuleId: type.matchedRuleId,
				editable: !isLockedByInstance(type),
				checking: false,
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
	 * that already have the access, are left out. Allowed removes the rule of the project, because a
	 * project can only restrict more: an `allow` rule would show the type as set by the project.
	 * Returns `true` when the save went through.
	 */
	async function changeAccessMany(
		selected: ReadonlyArray<{ name: string }>,
		access: PolicyAction,
	): Promise<boolean> {
		if (access !== 'allow' && access !== 'deny') return false;

		const byName = new Map(types.value.map((type) => [type.name, type]));
		const names = selected.flatMap(({ name }) => {
			const type = byName.get(name);
			// A save that still runs can fail, so its access does not count as the current access.
			const change = pending.get(name);
			const unsaved = change !== undefined && change.savedVersion === undefined;
			return type?.editable && (type.access !== access || unsaved) ? [name] : [];
		});
		if (names.length === 0) return false;

		const changes = names.map((name): [string, PendingChange] => [name, start(name, access)]);
		const result = await setAccessMany(kind, names, access === 'allow' ? 'inherit' : 'deny');
		const saved = result.status === 'saved';
		settle(changes, saved);
		return saved;
	}

	async function changeAccess(typeName: string, access: PolicyAction) {
		await changeAccessMany([{ name: typeName }], access);
	}

	const { selection, bulkBusy, bulkChange } = useBulkSelection(changeAccessMany);

	return { types, loading, changeAccess, changeAccessMany, selection, bulkBusy, bulkChange };
}
