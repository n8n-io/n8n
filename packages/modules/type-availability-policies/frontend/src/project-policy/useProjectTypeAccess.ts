import type { ProjectTypeAccess } from '@n8n/api-types';
import { computed, onMounted } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import { PROJECT_ACCESS_OPTIONS } from '../policy-access/accessOptions';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { useTypeAccessChanges } from '../policy-access/useTypeAccessChanges';
import { accessOptionsOf, isLockedByInstance, setByOf } from './typeAccessSetBy';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

type ProjectTypeAccessRow = TypeAccessRow & { setBy: TypeAccessSetBy };

// Only the instance can leave a type to projects.
const PROJECT_ACTIONS = PROJECT_ACCESS_OPTIONS.map(({ access }) => access);

/**
 * The access of every type of one kind in the open project, for a tab of the project page. A tab
 * adds its own bulk selection.
 */
export function useProjectTypeAccess(kind: RestrictedTypeKind) {
	const store = useProjectPolicyStore();
	const { loadAccess, setAccessMany } = usePolicyAccess(store, [kind]);

	const { pending } = store.pendingAccess[kind];
	const { isChecking, changeAccess, changeAccessMany } = useTypeAccessChanges(kind, {
		usage: store,
		pending: store.pendingAccess[kind],
		rowOf: (name) => rowOf(name),
		actions: PROJECT_ACTIONS,
		// The server decides which project rules give each type the access.
		save: async (names, access) => await setAccessMany(kind, names, access),
	});

	const toRow = (type: ProjectTypeAccess): ProjectTypeAccessRow => {
		const pick = pending.get(type.name);
		return {
			name: type.name,
			access: pick?.access ?? type.access,
			matchedRuleId: type.matchedRuleId,
			editable: !isLockedByInstance(type),
			options: accessOptionsOf(type),
			checking: isChecking(type.name),
			setBy: setByOf(type, pick?.access),
		};
	};

	const types = computed(() => Array.from(store.typeAccess[kind]?.types.values() ?? [], toRow));

	const rowOf = (name: string) => {
		const type = store.typeAccess[kind]?.types.get(name);
		return type && toRow(type);
	};

	const loading = computed(() => store.accessLoading[kind] || store.loadStates[kind] === 'loading');

	// A read that failed before the tab or a dialog opened gets another try.
	onMounted(() => {
		void loadAccess();
	});

	return {
		types,
		rowOf,
		loading,
		changeAccess,
		changeAccessMany,
	};
}
