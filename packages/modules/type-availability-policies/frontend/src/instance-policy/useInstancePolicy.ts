import { useInstancePolicyStore } from './instance-policy.store';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';

export function useInstancePolicy() {
	const store = useInstancePolicyStore();
	const { manageableKinds } = usePolicyAdminAccess();
	const { load, loadAccess, setAccess, setAccessMany } = usePolicyAccess(store, manageableKinds);

	/** Reads the usage counts of each manageable kind that has none yet, for an access dialog. */
	async function loadMissingUsage(): Promise<void> {
		await store.loadMissingUsage(manageableKinds.value);
	}

	return {
		policies: store.policies,
		loadStates: store.loadStates,
		notEditable: store.notEditable,
		typeAccess: store.typeAccess,
		accessLoading: store.accessLoading,
		load,
		loadAccess,
		loadUsage: store.loadUsage,
		loadMissingUsage,
		usageOf: store.usageOf,
		setAccess,
		setAccessMany,
	};
}
