import { computed, readonly, ref, shallowRef } from 'vue';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

/**
 * Starts or joins the shared credential types load, and reports its state.
 *
 * Startup does not wait for the credential types. Use this composable in each place that needs
 * them. The store shares one request between callers, so this never sends a second request.
 * It uses no lifecycle hooks, so it also works inside other composables.
 */
export function useCredentialTypesLoad() {
	const credentialsStore = useCredentialsStore();

	const isSettled = ref(false);
	const error = shallowRef<unknown>();

	let load: Promise<void>;
	let settled: Promise<void>;

	function start() {
		isSettled.value = false;
		error.value = undefined;
		const current = (async () => {
			await credentialsStore.fetchCredentialTypes(false);
		})();
		load = current;
		// Handles the rejection, so a caller that only reads the state causes no unhandled rejection.
		// Only the newest load writes the state.
		settled = current.then(
			() => {
				if (load === current) isSettled.value = true;
			},
			(loadError: unknown) => {
				if (load !== current) return;
				error.value = loadError;
				isSettled.value = true;
			},
		);
	}

	start();

	/** The store holds the credential types. */
	const isLoaded = computed(() => credentialsStore.allCredentialTypes.length > 0);
	/** The credential types are not in the store, and the load has not ended. */
	const isLoading = computed(() => !isLoaded.value && !isSettled.value);

	return {
		isLoaded,
		isLoading,
		/** The error of the load that this instance joined, or `undefined`. */
		error: readonly(error),
		/** Resolves when the load succeeds. Rejects with the load error. */
		whenLoaded: async () => await load,
		/** Resolves when the load ends, also when it fails. Never rejects. */
		whenSettled: async () => await settled,
		/**
		 * Starts or joins the shared load again, for example after a failed load. Clears `error` first.
		 * Sends no request when the store holds the credential types. Resolves when the load ends. Never rejects.
		 */
		retry: async () => {
			start();
			await settled;
		},
	};
}
