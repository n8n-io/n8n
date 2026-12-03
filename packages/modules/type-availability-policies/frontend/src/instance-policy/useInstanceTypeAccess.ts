import { computed, onMounted } from 'vue';

import { useInstancePolicyStore, type InstanceTypeAccessEntry } from './instance-policy.store';
import { isTypeAccessEditable } from './typeAccessRule';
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

	const { pending, isChecking, changeAccess, changeAccessMany } = useTypeAccessChanges(kind, {
		usage: instancePolicy,
		pending: instancePolicy.pendingAccess[kind],
		rows: () => types.value,
		save: async (names, access) => await setAccessMany(kind, names, access),
	});

	const toRow = (type: InstanceTypeAccessEntry): InstanceTypeAccessRow => ({
		name: type.name,
		access: pending.get(type.name)?.access ?? type.access,
		matchedRuleId: type.matchedRuleId,
		editable: isTypeAccessEditable(type),
		checking: isChecking(type.name),
		community: type.community,
	});

	const types = computed(() =>
		Array.from(instancePolicy.typeAccess[kind]?.types.values() ?? [], toRow),
	);

	// A dialog reads a few types, so it does not build the rows of the whole kind.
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

	const isCurrent = () => instancePolicy.isCurrent(kind);
	const isPicked = (name: string) => pending.has(name);

	return {
		types,
		rowOf,
		isCurrent,
		isPicked,
		loading,
		changeAccess,
		changeAccessMany,
	};
}
