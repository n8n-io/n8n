import { computed, onMounted } from 'vue';

import { useInstancePolicyStore, type InstanceTypeAccessEntry } from './instance-policy.store';
import { INSTANCE_ACCESS_OPTIONS } from '../policy-access/accessOptions';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import { useTypeAccessChanges } from '../policy-access/useTypeAccessChanges';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

export type InstanceTypeAccessRow = TypeAccessRow;

/**
 * The access of every type of one kind under the instance policy, for a tab of the admin page and
 * for the access dialogs. A tab adds its own bulk selection.
 */
export function useInstanceTypeAccess(kind: RestrictedTypeKind) {
	const instancePolicy = useInstancePolicyStore();
	const { loadAccess, setAccessMany } = usePolicyAccess(instancePolicy, [kind]);

	const { pending } = instancePolicy.pendingAccess[kind];
	const { isChecking, changeAccess, changeAccessMany } = useTypeAccessChanges(kind, {
		usage: instancePolicy,
		pending: instancePolicy.pendingAccess[kind],
		rowOf: (name) => rowOf(name),
		save: async (names, access) => await setAccessMany(kind, names, access),
	});

	const toRow = (type: InstanceTypeAccessEntry): InstanceTypeAccessRow => ({
		name: type.name,
		access: pending.get(type.name)?.access ?? type.access,
		matchedRuleId: type.matchedRuleId,
		editable: true,
		options: INSTANCE_ACCESS_OPTIONS,
		checking: isChecking(type.name),
		community: type.community,
	});

	const types = computed(() =>
		Array.from(instancePolicy.typeAccess[kind]?.types.values() ?? [], toRow),
	);

	const rowOf = (name: string) => {
		const type = instancePolicy.typeAccess[kind]?.types.get(name);
		return type && toRow(type);
	};

	const loading = computed(
		() => instancePolicy.accessLoading[kind] || instancePolicy.loadStates[kind] === 'loading',
	);

	// A read that failed before the tab or a dialog opened gets another try.
	onMounted(() => {
		void loadAccess();
	});

	return { types, rowOf, loading, changeAccess, changeAccessMany };
}
