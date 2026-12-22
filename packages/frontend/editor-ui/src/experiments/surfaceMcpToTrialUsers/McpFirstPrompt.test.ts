import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { nextTick, ref } from 'vue';
import McpFirstPrompt from './McpFirstPrompt.vue';

const trackPrompt = vi.hoisted(() => vi.fn());
vi.mock('@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store', () => ({
	useMcpTrialStore: () => ({ trackPrompt }),
}));

const visible = ref(false);
const tab = ref<DocumentVisibilityState>('hidden');
vi.mock('@vueuse/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@vueuse/core')>()),
	useElementVisibility: () => visible,
	useDocumentVisibility: () => tab,
}));

const render = createComponentRenderer(McpFirstPrompt);
const prompt =
	'Based on what you know about me and my work, suggest three tasks I could automate with n8n. When I pick one, build the workflow, test it, and ask me before you publish it.';

describe('McpFirstPrompt', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		visible.value = false;
		tab.value = 'hidden';
	});

	it('counts one view when the prompt is on screen in a visible tab', async () => {
		render({ props: { source: 'connected' } });
		visible.value = true;
		await nextTick();
		expect(trackPrompt).not.toHaveBeenCalled();

		visible.value = false;
		tab.value = 'visible';
		await nextTick();
		expect(trackPrompt).not.toHaveBeenCalled();

		visible.value = true;
		await nextTick();
		expect(trackPrompt).toHaveBeenCalledWith('connected', 'viewed');
		tab.value = 'hidden';
		await nextTick();
		tab.value = 'visible';
		await nextTick();
		expect(trackPrompt).toHaveBeenCalledTimes(1);
	});

	it.each(['consent', 'connected', 'reopen'] as const)(
		'copies only the displayed prompt and attributes the copy to %s',
		async (source) => {
			const user = userEvent.setup();
			const { getByRole, getByText } = render({ props: { source } });
			expect(getByText(prompt)).toBeVisible();
			expect(
				getByText(
					source === 'consent'
						? 'Paste it into your AI chat once n8n is connected'
						: 'Paste this into your AI chat',
				),
			).toBeVisible();

			await user.click(getByRole('button', { name: 'Copy prompt' }));

			expect(await navigator.clipboard.readText()).toBe(prompt);
			expect(getByRole('button', { name: 'Copied' })).toBeVisible();
			expect(trackPrompt).toHaveBeenCalledWith(source, 'copied');
		},
	);

	it('offers manual copy without recording a copy when the clipboard is blocked', async () => {
		const user = userEvent.setup();
		vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('Blocked'));
		const { getByRole } = render({ props: { source: 'consent' } });

		await user.click(getByRole('button', { name: 'Copy prompt' }));

		expect(getByRole('status')).toHaveTextContent('Select the text and copy it manually.');
		expect(window.getSelection()?.toString()).toBe(prompt);
		expect(getByRole('button', { name: 'Copy prompt' })).toBeEnabled();
		expect(trackPrompt).not.toHaveBeenCalledWith('consent', 'copied');

		await user.click(getByRole('button', { name: 'Copy prompt' }));
		expect(getByRole('button', { name: 'Copied' })).toBeVisible();
		expect(trackPrompt).toHaveBeenCalledWith('consent', 'copied');
	});
});
