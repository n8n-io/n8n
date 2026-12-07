import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { onScopeDispose, ref, shallowRef } from 'vue';
import type { Ref, ShallowRef } from 'vue';

import { useDebounce } from './useDebounce';
import { useLatestFetch } from './useLatestFetch';

/** Options for `useRemoteSearch`. */
export type RemoteSearchOptions<T> = {
	/** Loads the items for one query. An empty string means no filter. */
	fetch: (query: string) => Promise<T[]>;
	/** Runs when the latest request fails. The list on screen stays. */
	onError?: (error: unknown) => void;
	/** Debounce for `search`. Default: DEBOUNCE_TIME.INPUT.SEARCH. */
	debounceTime?: number;
};

/**
 * Loads the options of a select or combobox from the server as the user types.
 * Only the latest request changes `results`, `loading` and calls `onError`.
 */
export function useRemoteSearch<T>(options: RemoteSearchOptions<T>): {
	results: ShallowRef<T[]>;
	loading: Ref<boolean>;
	load: (query?: string) => Promise<void>;
	search: (term: string) => void;
	cancel: () => void;
} {
	// shallowRef keeps a generic T as it is, without deep unwrapping.
	const results = shallowRef<T[]>([]);
	const loading = ref(false);
	const { next, invalidate } = useLatestFetch();
	const { debounce } = useDebounce();
	let disposed = false;

	async function fetchLatest(query: string): Promise<void> {
		const isLatest = next();
		loading.value = true;
		try {
			const items = await options.fetch(query);
			if (!isLatest()) return;
			results.value = items;
		} catch (error) {
			if (!isLatest()) return;
			options.onError?.(error);
		} finally {
			if (isLatest()) loading.value = false;
		}
	}

	const debouncedLoad = debounce(fetchLatest, {
		debounceTime: options.debounceTime ?? DEBOUNCE_TIME.INPUT.SEARCH,
		trailing: true,
	});

	async function load(query = ''): Promise<void> {
		if (disposed) return;
		// A pending search must not fire later and replace the result of this call.
		debouncedLoad.cancel();
		await fetchLatest(query);
	}

	function search(term: string): void {
		if (disposed) return;
		// Drop older responses now, so they cannot replace the list during the wait.
		invalidate();
		loading.value = true;
		void debouncedLoad(term);
	}

	function cancel(): void {
		invalidate();
		debouncedLoad.cancel();
		loading.value = false;
	}

	// An unmounted component must get no late result, no late onError and no timer.
	onScopeDispose(() => {
		disposed = true;
		cancel();
	}, true);

	return { results, loading, load, search, cancel };
}
