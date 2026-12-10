import type { NonDelegatingPolicyAction, PolicyAction, ProjectTypeAccess } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import { useProjectPolicyStore } from './project-policy.store';
import { PROJECT_ACCESS_OPTIONS } from '../policy-access/accessOptions';
import type { TypeAccessRow } from '../policy-access/typeAccessTable.types';
import { useTypeAccessChanges } from '../policy-access/useTypeAccessChanges';
import { accessOptionsOf, isLockedByInstance, projectChangeOf, setByOf } from './typeAccessSetBy';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

type ProjectTypeAccessRow = TypeAccessRow & { setBy: TypeAccessSetBy; blockedAllow: boolean };

// Only the instance can leave a type to projects.
const PROJECT_ACTIONS = PROJECT_ACCESS_OPTIONS.map(({ access }) => access);

const BULK_SAVED_KEY: Record<NonDelegatingPolicyAction, Record<RestrictedTypeKind, BaseTextKey>> = {
	allow: {
		node: 'typeAvailabilityPolicies.projectPolicy.bulk.allowed.node',
		credential: 'typeAvailabilityPolicies.projectPolicy.bulk.allowed.credential',
	},
	deny: {
		node: 'typeAvailabilityPolicies.projectPolicy.bulk.restricted.node',
		credential: 'typeAvailabilityPolicies.projectPolicy.bulk.restricted.credential',
	},
};

/**
 * The access of every type of one kind in the open project, for a tab of the project page. A tab
 * adds its own bulk selection.
 */
export function useProjectTypeAccess(kind: RestrictedTypeKind, projectName: () => string) {
	const i18n = useI18n();
	const toast = useToast();
	const store = useProjectPolicyStore();
	const { loadAccess, setAccess } = usePolicyAccess(store, [kind]);
	const changeOf = (type: ProjectTypeAccess, access: PolicyAction) =>
		projectChangeOf(type, access, kind, store.policies[kind]?.rules);

	function showBulkSaved(access: PolicyAction, count: number) {
		if (access === 'delegate') return;
		toast.showMessage({
			type: 'success',
			title: i18n.baseText(BULK_SAVED_KEY[access][kind], {
				adjustToNumber: count,
				interpolate: {
					count: String(count),
					project: projectName(),
				},
			}),
		});
	}

	const { pending } = store.pendingAccess[kind];
	const { isChecking, changeAccess, changeAccessMany } = useTypeAccessChanges(kind, {
		usage: store,
		pending: store.pendingAccess[kind],
		rowOf: (name) => rowOf(name),
		actions: PROJECT_ACTIONS,
		// Each type gets its own change, so a bulk change of mixed types still saves in one write.
		save: async (names, access) => {
			const types = store.typeAccess[kind]?.types;
			return await setAccess(
				kind,
				names.flatMap((name) => {
					const type = types?.get(name);
					return type ? [{ type: name, access: changeOf(type, access) }] : [];
				}),
			);
		},
		onBulkSaved: showBulkSaved,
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
			setBy: setByOf(type, pick && changeOf(type, pick.access)),
			blockedAllow: type.blockedAllow,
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
