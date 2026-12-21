import { nextTick, ref } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import McpTrialEntry from './McpTrialEntry.vue';

const trackView = vi.fn();
vi.mock('@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store', () => ({
	useMcpTrialStore: () => ({ trackView }),
}));
const inView = ref(false);
const tab = ref<DocumentVisibilityState>('visible');
vi.mock('@vueuse/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@vueuse/core')>()),
	useElementVisibility: () => inView,
	useDocumentVisibility: () => tab,
}));

const render = createComponentRenderer(McpTrialEntry);

describe('McpTrialEntry', () => {
	it.each(['sidebar', 'canvas'] as const)(
		'records a %s view only when the entry is on screen in the active tab',
		async (surface) => {
			trackView.mockClear();
			inView.value = false;
			tab.value = 'visible';
			render({ props: { surface } });
			await nextTick();
			expect(trackView).not.toHaveBeenCalled();

			tab.value = 'hidden';
			inView.value = true;
			await nextTick();
			expect(trackView).not.toHaveBeenCalled();

			tab.value = 'visible';
			await nextTick();
			expect(trackView).toHaveBeenCalledExactlyOnceWith(surface);
		},
	);
});
