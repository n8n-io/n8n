import type { PolicyAction, ProjectTypeAccess } from '@n8n/api-types';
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
		pending: store.pendingAccess[kind],
		rows: () => types.value,
		actions: PROJECT_ACTIONS,
		// Allowed removes the rule of the project: an `allow` rule would show the type as set by
		// the project.
		save: async (names, access) =>
			await setAccessMany(kind, names, access === 'allow' ? 'inherit' : 'deny'),
	});

	const toRow = (type: ProjectTypeAccess): ProjectTypeAccessRow => {
		const pick = pending.get(type.name);
		return {
			name: type.name,
			access: pick?.access ?? type.access,
			matchedRuleId: type.matchedRuleId,
			editable: !isLockedByInstance(type),
			checking: isChecking(type.name),
			setBy: setByOf(type, pick?.access),
			blockedAllow: type.blockedAllow,
		};
	};

	const types = computed(() => Array.from(store.typeAccess[kind]?.types.values() ?? [], toRow));

	// A dialog reads a few types, so it does not build the rows of the whole kind.
	const rowOf = (name: string) => {
		const type = store.typeAccess[kind]?.types.get(name);
		return type && toRow(type);
	};

	const loading = computed(() => store.accessLoading[kind] || store.loadStates[kind] === 'loading');

	// A read that failed before the tab or a dialog opened gets another try.
	onMounted(() => {
		void loadAccess();
	});

	const isCurrent = () => store.isCurrent(kind);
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
