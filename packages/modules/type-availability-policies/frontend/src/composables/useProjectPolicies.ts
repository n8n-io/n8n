import type { ProjectPoliciesResponse, ProjectPolicySummary } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { shallowRef } from 'vue';

import { fetchProjectPolicies } from '../type-availability-policies.api';

/**
 * `projects` stays `null` until a read succeeds. `instance` is what a project without a policy can
 * use. `load` returns `false` when the latest read failed, so a caller that changed a policy can say
 * that the list is stale. A read that a newer one replaced never reports a failure: the newer read
 * decides.
 */
export function useProjectPolicies() {
	const rootStore = useRootStore();
	const projects = shallowRef<ProjectPolicySummary[] | null>(null);
	const instance = shallowRef<ProjectPoliciesResponse['instance'] | null>(null);
	let latestLoad = 0;

	async function load(): Promise<boolean> {
		const thisLoad = ++latestLoad;
		try {
			const response = await fetchProjectPolicies(rootStore.restApiContext);
			// A read that ends after a newer one must not replace the newer list.
			if (thisLoad === latestLoad) {
				projects.value = response.projects;
				instance.value = response.instance;
			}
			return true;
		} catch {
			// A failed read keeps the last list, so the page shows nothing it cannot back up.
			return thisLoad !== latestLoad;
		}
	}

	return { projects, instance, load };
}
