import { useInstancePolicyStore } from './instance-policy.store';
import { useInstancePolicy } from './useInstancePolicy';
import { useInstanceTypeAccess } from './useInstanceTypeAccess';
import { catalogNodeOf } from '../policy-access/communityNode';
import type { TypeAccessScope } from '../policy-access/typeAccessScope';
import { useTypeAccessScope } from '../policy-access/useTypeAccessScope';

/** The access dialogs' view of the instance policy. */
export function useInstanceTypeAccessScope(): TypeAccessScope {
	const store = useInstancePolicyStore();
	const instancePolicy = useInstancePolicy();
	return useTypeAccessScope(
		{ node: useInstanceTypeAccess('node'), credential: useInstanceTypeAccess('credential') },
		{
			usageOf: store.usageOf,
			catalogNodeOf: (name) => catalogNodeOf(store.typeAccess.node?.types.get(name)),
			reload: () => {
				void instancePolicy.loadMissingUsage();
			},
		},
		store,
	);
}
