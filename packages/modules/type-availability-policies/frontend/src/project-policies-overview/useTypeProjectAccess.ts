import type {
	PolicyAction,
	TeamProjectTypeAccess,
	TypeProjectAccessResponse,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, shallowRef, watch } from 'vue';

import { fetchTypeProjectAccess } from '../type-availability-policies.api';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

export type PickedType = { kind: RestrictedTypeKind; name: string; displayName: string };

/** What the access column of the overview shows for the picked type. */
export type TypeAccessColumn = {
	displayName: string;
	state: 'loading' | 'failed' | 'loaded';
	/** The instance policy alone, so it can be `delegate`. */
	instance?: PolicyAction;
	projects: ReadonlyMap<string, TeamProjectTypeAccess>;
};

/** The access of the picked type in every team project. `column` is `null` while no type is picked. */
export function useTypeProjectAccess() {
	const rootStore = useRootStore();
	const reads = useLatestFetch();

	const picked = shallowRef<PickedType | null>(null);
	const result = shallowRef<TypeProjectAccessResponse | null>(null);
	const failed = shallowRef(false);

	async function refresh(): Promise<void> {
		const type = picked.value;
		const isLatest = reads.next();
		if (!type) return;
		try {
			const response = await fetchTypeProjectAccess(rootStore.restApiContext, type.kind, type.name);
			if (!isLatest()) return;
			result.value = response;
			failed.value = false;
		} catch {
			if (!isLatest()) return;
			// A failed refresh must not leave the result of an older read on screen.
			result.value = null;
			failed.value = true;
		}
	}

	watch(picked, () => {
		result.value = null;
		failed.value = false;
		void refresh();
	});

	const column = computed<TypeAccessColumn | null>(() => {
		const type = picked.value;
		if (!type) return null;
		const response = result.value;
		return {
			displayName: type.displayName,
			state: response ? 'loaded' : failed.value ? 'failed' : 'loading',
			instance: response?.instance.access,
			projects: new Map(response?.projects.map((project) => [project.projectId, project])),
		};
	});

	return { picked, column, refresh };
}
