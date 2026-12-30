import { fireEvent } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import AgentChatBusyNotice from '@/features/agents/components/AgentChatBusyNotice.vue';

const renderComponent = createComponentRenderer(AgentChatBusyNotice);

describe('AgentChatBusyNotice', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('counts down to a new try and keeps the draft hint', async () => {
		const { getByTestId, getByText } = renderComponent({
			props: { notice: { code: 'main_busy', draftKept: true, retryAt: 1_000_000 + 3_000 } },
		});

		expect(getByText("n8n is busy right now, so the agent didn't run")).toBeInTheDocument();
		expect(getByTestId('agent-chat-busy-notice-detail')).toHaveTextContent(
			"Your message wasn't sent and is still in the chat box. Try again in 3 s.",
		);

		await vi.advanceTimersByTimeAsync(3_000);

		expect(getByTestId('agent-chat-busy-notice-detail')).toHaveTextContent(
			"Your message wasn't sent and is still in the chat box. You can try again now.",
		);
	});

	it('counts down again when a new busy rejection comes after the countdown ended', async () => {
		const { getByTestId, rerender } = renderComponent({
			props: { notice: { code: 'main_busy', draftKept: false, retryAt: 1_000_000 + 1_000 } },
		});
		await vi.advanceTimersByTimeAsync(2_000);
		expect(getByTestId('agent-chat-busy-notice-detail')).toHaveTextContent(
			'You can try again now.',
		);

		// The user tries again and n8n is still busy.
		await rerender({
			notice: { code: 'main_busy', draftKept: false, retryAt: Date.now() + 5_000 },
		});
		expect(getByTestId('agent-chat-busy-notice-detail')).toHaveTextContent('Try again in 5 s.');
		await vi.advanceTimersByTimeAsync(1_000);
		expect(getByTestId('agent-chat-busy-notice-detail')).toHaveTextContent('Try again in 4 s.');
	});

	it('keeps the text that a screen reader reads in the alert the same while it counts down', async () => {
		const { getByRole, getByTestId } = renderComponent({
			props: { notice: { code: 'main_busy', draftKept: false, retryAt: 1_000_000 + 3_000 } },
		});
		const alert = getByRole('alert');
		const announced = () =>
			[...alert.querySelectorAll('*')]
				.filter((element) => !element.closest('[aria-hidden="true"]'))
				.flatMap((element) =>
					[...element.childNodes]
						.filter((node) => node.nodeType === Node.TEXT_NODE)
						.map((node) => node.textContent?.trim()),
				)
				.filter(Boolean)
				.join(' ');
		const before = announced();

		await vi.advanceTimersByTimeAsync(1_000);

		expect(getByTestId('agent-chat-busy-notice-detail')).toHaveTextContent('Try again in 2 s.');
		expect(announced()).toBe(before);
		expect(before).toContain('Try again in 3 s.');
	});

	it('shows the low-memory reason without the draft hint', () => {
		const { getByTestId, getByText } = renderComponent({
			props: { notice: { code: 'low_memory', draftKept: false, retryAt: 1_000_000 + 10_000 } },
		});

		expect(
			getByText("n8n is low on memory right now, so the agent didn't run"),
		).toBeInTheDocument();
		expect(getByTestId('agent-chat-busy-notice-detail')).toHaveTextContent('Try again in 10 s.');
	});

	it('emits dismiss', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { notice: { code: 'queue_full', draftKept: true, retryAt: 1_000_000 } },
		});

		await fireEvent.click(getByTestId('agent-chat-busy-notice-dismiss'));

		expect(emitted().dismiss).toHaveLength(1);
	});
});
