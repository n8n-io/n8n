import { reactive } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import AssistantButtonHighlight from './AssistantButtonHighlight.vue';

const store = reactive({
	isAssistantButtonHighlightPending: false,
	consumeAssistantButtonHighlight: vi.fn(() => {
		store.isAssistantButtonHighlightPending = false;
		return true;
	}),
});

vi.mock('../stores/buildManuallyByDefault.store', () => ({
	useBuildManuallyByDefaultStore: () => store,
}));

const render = createComponentRenderer(AssistantButtonHighlight);

// Prints the slot props, as the canvas binds them to the button's tooltip.
const slot = `
	<template #default="{ tipVisible, tipContent }">
		<button
			data-test-id="assistant-button"
			:data-tip-visible="String(tipVisible)"
			:data-tip-content="tipContent ?? ''"
		>Assistant</button>
	</template>
`;

function renderButton() {
	const { getByTestId } = render({ slots: { default: slot } });
	return () => getByTestId('assistant-button');
}

describe('AssistantButtonHighlight', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		store.isAssistantButtonHighlightPending = false;
	});

	afterEach(() => vi.useRealTimers());

	it('leaves the tooltip on hover control until the composer minimizes', () => {
		const button = renderButton();

		expect(button()).toHaveAttribute('data-tip-visible', 'undefined');
		expect(button()).toHaveAttribute('data-tip-content', '');
	});

	it('opens the tooltip with the tip a moment after a minimize, for about four seconds', async () => {
		const button = renderButton();

		store.isAssistantButtonHighlightPending = true;
		await vi.advanceTimersByTimeAsync(500);
		expect(button()).toHaveAttribute('data-tip-visible', 'undefined');

		await vi.advanceTimersByTimeAsync(100);
		expect(button()).toHaveAttribute('data-tip-visible', 'true');
		expect(button()).toHaveAttribute('data-tip-content', 'Ask the Assistant anytime');

		await vi.advanceTimersByTimeAsync(3900);
		expect(button()).toHaveAttribute('data-tip-visible', 'true');

		await vi.advanceTimersByTimeAsync(100);
		expect(button()).toHaveAttribute('data-tip-content', '');
		// Back to hover control, with the tooltip's own content.
		await vi.waitFor(() => expect(button()).toHaveAttribute('data-tip-visible', 'undefined'));
	});

	it('restarts the tip when the composer minimizes again during it', async () => {
		const button = renderButton();

		store.isAssistantButtonHighlightPending = true;
		await vi.advanceTimersByTimeAsync(3000);

		store.isAssistantButtonHighlightPending = true;
		// The tip closes through the prop, so the tooltip opens again even if a click
		// closed it in the meantime.
		await vi.advanceTimersByTimeAsync(100);
		expect(button()).not.toHaveAttribute('data-tip-visible', 'true');

		await vi.advanceTimersByTimeAsync(2900);
		// The first cycle would have ended by now. The second one keeps the tip.
		expect(button()).toHaveAttribute('data-tip-visible', 'true');
		expect(store.consumeAssistantButtonHighlight).toHaveBeenCalledTimes(2);
	});
});
