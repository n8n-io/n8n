import type { PolicyAction } from '@n8n/api-types';
import { computed, onMounted } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { usePendingTypeAccess } from '../policy-access/usePendingTypeAccess';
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
	 * Restricts the type, or allows it again. Allowed removes the rule of the project, because a
	 * project can only restrict more: an `allow` rule would show the type as set by the project.
	 */
	async function changeAccess(typeName: string, access: PolicyAction) {
		if (access !== 'allow' && access !== 'deny') return;

		const change = start(typeName, access);
		const result = await setAccessMany(kind, [typeName], access === 'allow' ? 'inherit' : 'deny');
		settle([[typeName, change]], result.status === 'saved');
	}

	return { types, loading, changeAccess };
}
