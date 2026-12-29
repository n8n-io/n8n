import { ref, watch } from 'vue';

/** Reactive inputs and delay in milliseconds for a loading indicator. */
interface DeferredLoadingProps {
	loading: () => boolean;
	hasItems: () => boolean;
	delay?: number;
}

/** Show the loading state immediately only when there are no items to display. */
export function useDeferredLoading({ loading, hasItems, delay = 1_000 }: DeferredLoadingProps) {
	const showLoading = ref(false);

	watch(
		[loading, hasItems],
		([isLoading, hasResults], _, onCleanup) => {
			if (!isLoading || !hasResults) {
				showLoading.value = isLoading;
				return;
			}

			showLoading.value = false;

			const timer = setTimeout(() => {
				showLoading.value = true;
			}, delay);
			onCleanup(() => clearTimeout(timer));
		},
		{ immediate: true },
	);

	return { showLoading };
}
