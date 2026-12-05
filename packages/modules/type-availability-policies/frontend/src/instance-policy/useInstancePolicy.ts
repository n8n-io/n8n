import { useInstancePolicyStore } from './instance-policy.store';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

export function useInstancePolicy() {
	const store = useInstancePolicyStore();
	const { manageableKinds, canManageProjectPolicies } = usePolicyAdminAccess();
	const { load } = usePolicyAccess(store, manageableKinds);

	/** Reads the usage counts of each manageable kind that has none yet, for an access dialog. */
	async function loadMissingUsage(): Promise<void> {
		await store.loadMissingUsage(manageableKinds.value);
	}

	/**
	 * Reads the project lists of one kind. The server asks only for the scope of that kind, but the
	 * Projects column shows only with both scopes: its dialog links to the project policy pages,
	 * which need both. So without both scopes, it reads nothing.
	 */
	async function loadProjectPolicies(kind: RestrictedTypeKind): Promise<void> {
		if (canManageProjectPolicies.value) await store.loadProjectPolicies(kind);
	}

	return {
		typeAccess: store.typeAccess,
		load,
		loadUsage: store.loadUsage,
		loadMissingUsage,
		usageOf: store.usageOf,
		canManageProjectPolicies,
		loadProjectPolicies,
		restrictedByOf: store.restrictedByOf,
		projectOf: store.projectOf,
		projectCountOf: store.projectCountOf,
	};
}
