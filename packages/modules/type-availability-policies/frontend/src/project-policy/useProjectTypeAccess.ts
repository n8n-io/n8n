import type { PolicyAction } from '@n8n/api-types';
import { computed, onMounted } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { useTypeAccessChanges } from '../policy-access/useTypeAccessChanges';
import { isLockedByInstance, setByOf } from './typeAccessSetBy';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

type ProjectTypeAccessRow = TypeAccessRow & { setBy: TypeAccessSetBy; blockedAllow: boolean };

// A project can only restrict more than the instance.
const PROJECT_ACTIONS: readonly PolicyAction[] = ['allow', 'deny'];

/**
 * The access of every type of one kind in the open project, for a tab of the project page. A tab
 * adds its own bulk selection.
 */
export function useProjectTypeAccess(kind: RestrictedTypeKind) {
	const store = useProjectPolicyStore();
	const { loadAccess, setAccessMany } = usePolicyAccess(store, [kind]);

	const { pending, isChecking, changeAccess, changeAccessMany } = useTypeAccessChanges(kind, {
		usage: store,
		accessVersion: () => store.typeAccess[kind]?.version,
		rows: () => types.value,
		actions: PROJECT_ACTIONS,
		// Allowed removes the rule of the project: an `allow` rule would show the type as set by
		// the project.
		save: async (names, access) =>
			await setAccessMany(kind, names, access === 'allow' ? 'inherit' : 'deny'),
	});

	const types = computed<ProjectTypeAccessRow[]>(() =>
		Array.from(store.typeAccess[kind]?.types.values() ?? [], (type) => {
			const pick = pending.get(type.name);
			const locked = isLockedByInstance(type);
			return {
				name: type.name,
				access: pick?.access ?? type.access,
				matchedRuleId: type.matchedRuleId,
				editable: !locked,
				checking: isChecking(type.name),
				setBy: setByOf(type, pick?.access),
				blockedAllow: type.blockedAllow,
			};
		}),
	);

	const loading = computed(() => store.accessLoading[kind] || store.loadStates[kind] === 'loading');

	// A read that failed before the tab or a dialog opened gets another try.
	onMounted(() => {
		void loadAccess();
	});

	return { types, loading, changeAccess, changeAccessMany };
}
