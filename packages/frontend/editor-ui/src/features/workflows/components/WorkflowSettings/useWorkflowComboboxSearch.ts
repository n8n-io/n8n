import { ref, shallowRef } from 'vue';
import { useDebounce } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';

/**
 * Options for one workflow combobox search.
 * Each field supplies its own filters and the shape of its choices.
 */
export type WorkflowComboboxSearchOptions<T> = {
	/** Loads the choices for one query. `current` is the list on screen. Do not change it. */
	search: (query: string | undefined, current: T[]) => Promise<T[]>;
	/** Maps the input text to a query. Undefined means the text is not a search. */
	toQuery: (term: string, current: T[]) => string | undefined;
	/** Runs when a search started from the field fails. `load` still rejects for that failure. */
	onError?: (error: unknown) => void;
};

/**
 * Remote search for a workflow combobox.
 * Call it once for each field. A failed search keeps the list on screen, and the same text can try again.
 */
export function useWorkflowComboboxSearch<T>(options: WorkflowComboboxSearchOptions<T>) {
	const { search, toQuery, onError } = options;
	// shallowRef keeps the element type as T. A deep ref unwraps a generic element.
	const results = shallowRef<T[]>([]);
	const loading = ref(false);
	// The query the field last asked for. It matches `loadedQuery` only after that search applies.
	const searchTerm = ref<string | undefined>(undefined);
	// Query of the list on screen. A failed search must leave this in place.
	let loadedQuery: string | undefined;
	let requestId = 0;

	const { debounce } = useDebounce();

	async function load(query?: string): Promise<void> {
		const id = ++requestId;
		loading.value = true;
		try {
			const next = await search(query, results.value);
			// Ignore this response. The query changed, a newer search started, or the field was cancelled.
			if (id !== requestId) return;
			results.value = next;
			loadedQuery = query;
			searchTerm.value = query;
		} catch (error) {
			// A newer search replaced this one, or the field was cancelled. Do not report it.
			if (id !== requestId) return;
			// This query did not load. Restore the query of the list on screen so the same text can try again.
			if (searchTerm.value === query) {
				searchTerm.value = loadedQuery;
			}
			throw error;
		} finally {
			if (id === requestId) loading.value = false;
		}
	}

	const debouncedLoad = debounce(
		(query: string | undefined) => {
			void load(query).catch((error: unknown) => {
				onError?.(error);
			});
		},
		{ debounceTime: DEBOUNCE_TIME.API.RESOURCE_SEARCH, trailing: true },
	);

	function onSearchTerm(term: string) {
		const query = toQuery(term, results.value);
		if (query === searchTerm.value) return;
		searchTerm.value = query;
		// Drop the active request before the next load is scheduled.
		// Its response must not replace the list for this query.
		requestId += 1;
		void debouncedLoad(query);
	}

	function cancel() {
		requestId += 1;
		debouncedLoad.cancel();
		loading.value = false;
	}

	return { results, loading, load, onSearchTerm, cancel };
}
