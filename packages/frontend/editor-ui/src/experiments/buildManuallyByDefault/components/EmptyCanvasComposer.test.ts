import { reactive } from 'vue';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import { MCP_SETTINGS_VIEW } from '@n8n/frontend-module-mcp';

import { createComponentRenderer } from '@/__tests__/render';

import EmptyCanvasComposer from './EmptyCanvasComposer.vue';

const mocks = vi.hoisted(() => ({
	push: vi.fn(),
	startThread: vi.fn(),
	ensurePersonalProjectId: vi.fn(),
	openConnectPopover: vi.fn(),
	showError: vi.fn(),
	trackComposerShown: vi.fn(),
	trackComposerPromptSent: vi.fn(),
	minimizeComposer: vi.fn(),
	trackConnectOptionClicked: vi.fn(),
	refreshConnectedMcpClients: vi.fn(),
}));

const store = reactive({
	showConnectRow: true,
	trackComposerShown: mocks.trackComposerShown,
	trackComposerPromptSent: mocks.trackComposerPromptSent,
	minimizeComposer: mocks.minimizeComposer,
	trackConnectOptionClicked: mocks.trackConnectOptionClicked,
	refreshConnectedMcpClients: mocks.refreshConnectedMcpClients,
});

vi.mock('../stores/buildManuallyByDefault.store', () => ({
	useBuildManuallyByDefaultStore: () => store,
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiHandoff', () => ({
	ensurePersonalProjectId: mocks.ensurePersonalProjectId,
	useInstanceAiHandoff: () => ({ startThread: mocks.startThread }),
}));

const mcpStore = reactive({ mcpAccessEnabled: true, openConnectPopover: mocks.openConnectPopover });

vi.mock('@n8n/frontend-module-mcp', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/frontend-module-mcp')>()),
	useMCPStore: () => mcpStore,
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError }),
}));

let resizeObserverCallback:
	| ((entries: Array<{ contentRect: { width: number } }>) => void)
	| undefined;

vi.mock('@vueuse/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@vueuse/core')>()),
	useResizeObserver: (_target: unknown, callback: typeof resizeObserverCallback) => {
		resizeObserverCallback = callback;
	},
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push: mocks.push }),
}));

const render = createComponentRenderer(EmptyCanvasComposer);

describe('EmptyCanvasComposer', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		store.showConnectRow = true;
		mcpStore.mcpAccessEnabled = true;
		mocks.ensurePersonalProjectId.mockResolvedValue('project-1');
		mocks.startThread.mockResolvedValue('started');
	});

	it('shows the composer and tracks it on an empty canvas', () => {
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });

		expect(getByTestId('empty-canvas-composer')).toBeInTheDocument();
		expect(mocks.trackComposerShown).toHaveBeenCalledTimes(1);
		expect(mocks.refreshConnectedMcpClients).toHaveBeenCalledTimes(1);
	});

	it('renders nothing when the canvas has nodes', () => {
		const { queryByTestId } = render({ props: { isCanvasEmpty: false } });

		expect(queryByTestId('empty-canvas-composer')).not.toBeInTheDocument();
		expect(mocks.trackComposerShown).not.toHaveBeenCalled();
	});

	it('minimizes when the first node is added and comes back when all nodes are removed', async () => {
		const { rerender } = render({ props: { isCanvasEmpty: true } });

		await rerender({ isCanvasEmpty: false });
		expect(mocks.minimizeComposer).toHaveBeenCalledTimes(1);

		await rerender({ isCanvasEmpty: true });
		expect(mocks.trackComposerShown).toHaveBeenCalledTimes(2);
	});

	it('sends the prompt to a new Assistant thread', async () => {
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });

		await userEvent.type(getByTestId('empty-canvas-composer-input'), 'Send me a daily summary');
		await userEvent.click(getByTestId('empty-canvas-composer-send'));

		await waitFor(() =>
			expect(mocks.startThread).toHaveBeenCalledWith(
				'project-1',
				'Send me a daily summary',
				{ kind: 'user_typed' },
				{ source: 'empty_canvas_composer', origin: 'internal' },
			),
		);
		expect(mocks.trackComposerPromptSent).toHaveBeenCalledWith('Send me a daily summary');
	});

	it('does not track the prompt when the thread does not start', async () => {
		mocks.startThread.mockResolvedValue('busy');
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });

		await userEvent.type(getByTestId('empty-canvas-composer-input'), 'Send me a daily summary');
		await userEvent.click(getByTestId('empty-canvas-composer-send'));

		await waitFor(() => expect(mocks.startThread).toHaveBeenCalledTimes(1));
		expect(mocks.trackComposerPromptSent).not.toHaveBeenCalled();
		expect(getByTestId('empty-canvas-composer-input')).toHaveValue('Send me a daily summary');
	});

	it('collapses the connect row while the user types', async () => {
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });
		const row = getByTestId('empty-canvas-composer-connect-row');
		expect(row).toHaveAttribute('aria-hidden', 'false');

		await userEvent.type(getByTestId('empty-canvas-composer-input'), 'Hi');

		expect(row).toHaveAttribute('aria-hidden', 'true');
	});

	it('sends with Enter and adds a line with Shift+Enter', async () => {
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });
		const input = getByTestId('empty-canvas-composer-input');

		await userEvent.type(input, 'Line one{Shift>}{Enter}{/Shift}');
		expect(mocks.startThread).not.toHaveBeenCalled();
		expect(input).toHaveValue('Line one\n');

		await userEvent.type(input, '{Enter}');
		await waitFor(() => expect(mocks.startThread).toHaveBeenCalledTimes(1));
		expect(mocks.startThread.mock.calls[0][1]).toBe('Line one');
	});

	it('shows the Claude and MCP icons in the connect options', () => {
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });

		expect(getByTestId('empty-canvas-composer-connect-claude').querySelector('svg')).not.toBeNull();
		expect(getByTestId('empty-canvas-composer-connect-other').querySelector('svg')).not.toBeNull();
	});

	it('hides the connect row when a client is connected', () => {
		store.showConnectRow = false;
		const { queryByTestId } = render({ props: { isCanvasEmpty: true } });

		expect(queryByTestId('empty-canvas-composer-connect-row')).not.toBeInTheDocument();
	});

	it('opens the connect dialog on the MCP settings page for Claude', async () => {
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });

		await userEvent.click(getByTestId('empty-canvas-composer-connect-claude'));

		expect(mocks.trackConnectOptionClicked).toHaveBeenCalledWith('claude');
		expect(mocks.push).toHaveBeenCalledWith({ name: MCP_SETTINGS_VIEW });
		expect(mocks.openConnectPopover).toHaveBeenCalledTimes(1);
	});

	it('opens only the MCP settings page for Claude when MCP access is off', async () => {
		mcpStore.mcpAccessEnabled = false;
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });

		await userEvent.click(getByTestId('empty-canvas-composer-connect-claude'));

		expect(mocks.trackConnectOptionClicked).toHaveBeenCalledWith('claude');
		expect(mocks.push).toHaveBeenCalledWith({ name: MCP_SETTINGS_VIEW });
		expect(mocks.openConnectPopover).not.toHaveBeenCalled();
	});

	it('opens the MCP settings page for other assistants', async () => {
		const { getByTestId } = render({ props: { isCanvasEmpty: true } });

		await userEvent.click(getByTestId('empty-canvas-composer-connect-other'));

		expect(mocks.trackConnectOptionClicked).toHaveBeenCalledWith('other_assistants');
		expect(mocks.push).toHaveBeenCalledWith({ name: MCP_SETTINGS_VIEW });
		expect(mocks.openConnectPopover).not.toHaveBeenCalled();
	});

	describe('when the Assistant does not start', () => {
		async function sendPrompt() {
			const { getByTestId } = render({ props: { isCanvasEmpty: true } });
			await userEvent.type(getByTestId('empty-canvas-composer-input'), 'Send me a daily summary');
			await userEvent.click(getByTestId('empty-canvas-composer-send'));
			return getByTestId('empty-canvas-composer-input');
		}

		it('shows an error when the personal project is missing', async () => {
			mocks.ensurePersonalProjectId.mockResolvedValue(null);

			const input = await sendPrompt();

			await waitFor(() => expect(mocks.showError).toHaveBeenCalledTimes(1));
			expect(mocks.showError).toHaveBeenCalledWith(
				new Error('Try again.'),
				"Couldn't start the Assistant",
			);
			expect(mocks.startThread).not.toHaveBeenCalled();
			expect(input).toHaveValue('Send me a daily summary');
		});

		it('shows an error when the hand-off throws', async () => {
			mocks.startThread.mockRejectedValue(new Error('Network error'));

			const input = await sendPrompt();

			await waitFor(() => expect(mocks.showError).toHaveBeenCalledTimes(1));
			expect(mocks.trackComposerPromptSent).not.toHaveBeenCalled();
			expect(input).not.toBeDisabled();
		});

		it('adds no error when the hand-off already reported its failure', async () => {
			mocks.startThread.mockResolvedValue('failed');

			await sendPrompt();

			await waitFor(() => expect(mocks.startThread).toHaveBeenCalledTimes(1));
			expect(mocks.showError).not.toHaveBeenCalled();
		});
	});

	describe('input height', () => {
		const LINE_HEIGHT = 24;
		const getComputedStyle = window.getComputedStyle;

		beforeEach(() => {
			// jsdom has no layout: each line of the value is one line of content.
			vi.spyOn(window, 'getComputedStyle').mockImplementation(
				(element) =>
					({
						...getComputedStyle(element),
						lineHeight: `${LINE_HEIGHT}px`,
						paddingTop: '0px',
						paddingBottom: '0px',
					}) as CSSStyleDeclaration,
			);
			vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
				this: HTMLTextAreaElement,
			) {
				return this.value.split('\n').length * LINE_HEIGHT;
			});
		});

		afterEach(() => vi.restoreAllMocks());

		it('keeps one line for a short prompt', async () => {
			const { getByTestId } = render({ props: { isCanvasEmpty: true } });
			const input = getByTestId('empty-canvas-composer-input');

			await userEvent.type(input, 'Hi');

			await waitFor(() => expect(input.style.height).toBe(''));
		});

		it('grows with the prompt', async () => {
			const { getByTestId } = render({ props: { isCanvasEmpty: true } });
			const input = getByTestId('empty-canvas-composer-input');

			await userEvent.type(input, 'One{Shift>}{Enter}{/Shift}Two{Shift>}{Enter}{/Shift}Three');

			await waitFor(() => expect(input.style.height).toBe(`${3 * LINE_HEIGHT}px`));
		});

		it('stops growing at eight lines', async () => {
			const { getByTestId } = render({ props: { isCanvasEmpty: true } });
			const input = getByTestId('empty-canvas-composer-input');

			await userEvent.type(input, 'Line{Shift>}{Enter}{/Shift}'.repeat(11) + 'Last');

			await waitFor(() => expect(input.style.height).toBe(`${8 * LINE_HEIGHT}px`));
		});

		it('measures again when the form gets narrower', async () => {
			let lines = 2;
			vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(
				() => lines * LINE_HEIGHT,
			);
			const { getByTestId } = render({ props: { isCanvasEmpty: true } });
			const input = getByTestId('empty-canvas-composer-input');
			resizeObserverCallback?.([{ contentRect: { width: 400 } }]);
			await userEvent.type(input, 'A long prompt');
			await waitFor(() => expect(input.style.height).toBe(`${2 * LINE_HEIGHT}px`));

			lines = 3;
			resizeObserverCallback?.([{ contentRect: { width: 300 } }]);

			await waitFor(() => expect(input.style.height).toBe(`${3 * LINE_HEIGHT}px`));
		});

		it('sizes the input to the kept prompt when the composer comes back', async () => {
			const { getByTestId, rerender } = render({ props: { isCanvasEmpty: true } });
			await userEvent.type(
				getByTestId('empty-canvas-composer-input'),
				'One{Shift>}{Enter}{/Shift}Two',
			);

			await rerender({ isCanvasEmpty: false });
			await rerender({ isCanvasEmpty: true });

			const input = getByTestId('empty-canvas-composer-input');
			expect(input).toHaveValue('One\nTwo');
			await waitFor(() => expect(input.style.height).toBe(`${2 * LINE_HEIGHT}px`));
		});

		it('keeps the empty composer on one line when the placeholder wraps', async () => {
			// The placeholder takes two lines on a narrow composer.
			vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
				this: HTMLTextAreaElement,
			) {
				return (this.value ? this.value.split('\n').length : 2) * LINE_HEIGHT;
			});
			const { getByTestId } = render({ props: { isCanvasEmpty: true } });
			const input = getByTestId('empty-canvas-composer-input');

			await userEvent.type(input, 'hi');
			await userEvent.clear(input);
			resizeObserverCallback?.([{ contentRect: { width: 280 } }]);

			await waitFor(() => expect(input.style.height).toBe(''));
		});

		it('goes back to one line when the prompt is cleared', async () => {
			const { getByTestId } = render({ props: { isCanvasEmpty: true } });
			const input = getByTestId('empty-canvas-composer-input');
			await userEvent.type(input, 'One{Shift>}{Enter}{/Shift}Two');
			await waitFor(() => expect(input.style.height).toBe(`${2 * LINE_HEIGHT}px`));

			await userEvent.clear(input);

			await waitFor(() => expect(input.style.height).toBe(''));
		});
	});
});
