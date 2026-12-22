import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';
import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import AgentTestChatFeedback from '@/features/agents/components/AgentTestChatFeedback.vue';

const renderComponent = createComponentRenderer(AgentTestChatFeedback, {
	props: { projectId: 'project-1', agentId: 'agent-1', sessionId: 'thread-1' },
});

function setup(goldThreadIds: string[] = []) {
	// Only the requests are stubbed. `stateFor` reads the records.
	const pinia = createTestingPinia({ stubActions: false });
	const store = useAgentGoldCasesStore();
	vi.spyOn(store, 'setState').mockResolvedValue();
	store.records = goldThreadIds.map((threadId) => ({
		id: threadId,
		threadId,
		state: 'gold' as const,
		firstUserMessage: '',
		goal: null,
	}));
	vi.spyOn(store, 'load').mockResolvedValue();
	return { pinia, store };
}

describe('AgentTestChatFeedback', () => {
	it('asks "Did this go well?" while the agent has no examples', () => {
		const { pinia } = setup();
		const { getByTestId } = renderComponent({ pinia });

		expect(getByTestId('agent-test-chat-feedback-prompt')).toHaveTextContent('Did this go well?');
	});

	it('hides the question after the first example, and keeps the buttons', () => {
		const { pinia } = setup(['other-thread']);
		const { queryByTestId, getByTestId } = renderComponent({ pinia });

		expect(queryByTestId('agent-test-chat-feedback-prompt')).toBeNull();
		expect(getByTestId('agent-gold-case-toggle')).toBeInTheDocument();
	});

	it('keeps the chat as an example on thumbs up', async () => {
		const { pinia, store } = setup();
		const { getByTestId } = renderComponent({ pinia });

		await fireEvent.click(getByTestId('agent-gold-case-toggle'));

		expect(store.setState).toHaveBeenCalledWith('project-1', 'agent-1', 'thread-1', 'gold');
	});

	it('does not keep a failed chat', async () => {
		const { pinia, store } = setup();
		const { getByTestId } = renderComponent({ pinia, props: { failed: true } });

		expect(getByTestId('agent-gold-case-toggle')).toBeDisabled();
		await fireEvent.click(getByTestId('agent-gold-case-toggle'));
		expect(store.setState).not.toHaveBeenCalled();
	});

	it('sends the chat to the assistant on thumbs down, only when the assistant is there', async () => {
		const { pinia } = setup();
		const { queryByTestId, getByTestId, emitted, rerender } = renderComponent({ pinia });

		expect(queryByTestId('agent-test-chat-feedback-down')).toBeNull();

		await rerender({ canSendToAssistant: true });
		await fireEvent.click(getByTestId('agent-test-chat-feedback-down'));

		expect(emitted('sendToAssistant')).toHaveLength(1);
	});
});
