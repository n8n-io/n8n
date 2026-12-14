import { useProjectPolicyStore } from './project-policy.store';
import { useProjectTypeAccess } from './useProjectTypeAccess';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import type { TypeAccessScope } from '../policy-access/typeAccessScope';
import { useTypeAccessScope } from '../policy-access/useTypeAccessScope';

/** The access dialogs' view of the open project policy. `projectName` names the project in its texts. */
export function useProjectTypeAccessScope(projectName: () => string): TypeAccessScope {
	const store = useProjectPolicyStore();
	const { manageableKinds } = usePolicyAdminAccess();

	return useTypeAccessScope(
		{
			node: useProjectTypeAccess('node', projectName),
			credential: useProjectTypeAccess('credential', projectName),
		},
		{
			usageOf: (kind, name) => store.usageOf(kind, name),
			// The project access has no catalog data, so a node that is not installed shows its name.
			catalogNodeOf: () => undefined,
			reload: () => {
				void store.loadMissingUsage(manageableKinds.value);
			},
		},
		store,
	);
}
