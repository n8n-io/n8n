import { useInstancePolicyStore } from './instance-policy.store';
import { useInstancePolicy } from './useInstancePolicy';
import { useInstanceTypeAccess } from './useInstanceTypeAccess';
import { catalogNodeOf } from '../policy-access/communityNode';
import type { TypeAccessScope } from '../policy-access/typeAccessScope';
import { useTypeAccessScope } from '../policy-access/useTypeAccessScope';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

/** The access dialogs' view of the instance policy. */
export function useInstanceTypeAccessScope(): TypeAccessScope {
	const store = useInstancePolicyStore();
	const instancePolicy = useInstancePolicy();
	const scope = useTypeAccessScope(
		{ node: useInstanceTypeAccess('node'), credential: useInstanceTypeAccess('credential') },
		{
			usageOf: (kind, name) => instancePolicy.usageOf(kind, name),
			catalogNodeOf: (name) => catalogNodeOf(store.typeAccess.node?.types.get(name)),
			reload: () => {
				// A failed earlier read leaves the dropdowns disabled, so each open tries again.
				void instancePolicy.loadAccess();
				void instancePolicy.loadMissingUsage();
			},
		},
	);

	// After a failed read the access can be older than the policy, and a change can have unlocked a
	// type since. Only a pick that still waits for its version shows then.
	const isCurrent = (kind: RestrictedTypeKind) =>
		store.typeAccess[kind]?.version === store.policies[kind]?.version;

	return {
		...scope,
		accessOf: (kind, name) =>
			isCurrent(kind) || store.pendingAccess[kind].pending.has(name)
				? scope.accessOf(kind, name)
				: undefined,
		isLocked: (kind, name) => isCurrent(kind) && scope.isLocked(kind, name),
	};
}
