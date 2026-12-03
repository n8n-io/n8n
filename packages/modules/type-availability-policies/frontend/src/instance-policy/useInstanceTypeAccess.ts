import { computed, onMounted } from 'vue';

import { useInstancePolicyStore } from './instance-policy.store';
import { isTypeAccessEditable } from './typeAccessRule';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import { useTypeAccessChanges } from '../policy-access/useTypeAccessChanges';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

export type InstanceTypeAccessRow = TypeAccessRow;

/** The access of every type of one kind under the instance policy, for a tab of the admin page. */
export function useInstanceTypeAccess(kind: RestrictedTypeKind) {
	const instancePolicy = useInstancePolicyStore();
	const { loadAccess, setAccessMany } = usePolicyAccess(instancePolicy, [kind]);

	const { pending, isChecking, changeAccess, changeAccessMany, selection, bulkBusy, bulkChange } =
		useTypeAccessChanges(kind, {
			usage: instancePolicy,
			accessVersion: () => instancePolicy.typeAccess[kind]?.version,
			pending: instancePolicy.pendingAccess[kind],
			rows: () => types.value,
			save: async (names, access) => await setAccessMany(kind, names, access),
		});

	const types = computed<InstanceTypeAccessRow[]>(() =>
		Array.from(instancePolicy.typeAccess[kind]?.types.values() ?? [], (type) => ({
			name: type.name,
			access: pending.get(type.name)?.access ?? type.access,
			matchedRuleId: type.matchedRuleId,
			editable: isTypeAccessEditable(type),
			checking: isChecking(type.name),
			community: type.community,
		})),
	);

	const loading = computed(
		() => instancePolicy.accessLoading[kind] || instancePolicy.loadStates[kind] === 'loading',
	);

	// A read that failed before the tab opened gets another try. A read that still runs does not.
	onMounted(() => {
		if (!loading.value) void loadAccess();
	});

	return { types, loading, changeAccess, changeAccessMany, selection, bulkBusy, bulkChange };
}
