import type { PolicyAction } from '@n8n/api-types';
import { computed, onMounted } from 'vue';

import { isTypeAccessEditable } from './typeAccessRule';
import { useInstancePolicy } from './useInstancePolicy';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { useTypeAccessChanges } from '../policy-access/useTypeAccessChanges';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

export type InstanceTypeAccessRow = TypeAccessRow;

const INSTANCE_ACTIONS: readonly PolicyAction[] = ['allow', 'deny', 'delegate'];

/** The access of every type of one kind under the instance policy, for a tab of the admin page. */
export function useInstanceTypeAccess(kind: RestrictedTypeKind) {
	const instancePolicy = useInstancePolicy();

	const { pending, isChecking, changeAccess, changeAccessMany, selection, bulkBusy, bulkChange } =
		useTypeAccessChanges(kind, {
			usage: instancePolicy,
			accessVersion: () => instancePolicy.typeAccess[kind]?.version,
			rows: () => types.value,
			actions: INSTANCE_ACTIONS,
			save: async (names, access) => await instancePolicy.setAccessMany(kind, names, access),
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

	// A read that failed before the tab opened gets another try.
	onMounted(() => {
		void instancePolicy.loadAccess();
	});

	return { types, loading, changeAccess, changeAccessMany, selection, bulkBusy, bulkChange };
}
