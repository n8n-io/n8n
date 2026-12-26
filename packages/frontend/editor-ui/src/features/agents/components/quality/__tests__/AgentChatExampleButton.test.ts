import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import AgentChatExampleButton from '@/features/agents/components/quality/AgentChatExampleButton.vue';

const flag = ref(true);
const canUpdate = ref(true);
const state = ref<'gold' | 'rejected' | 'empty'>('empty');
const loaded = ref(false);
const setState = vi.fn();
const load = vi.fn();
const showError = vi.fn();

vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', () => ({
	useAgentsModelComparisonFlag: () => flag,
}));
vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canUpdate }),
}));
vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({
		stateFor: () => state.value,
		isLoadedFor: () => loaded.value,
		setState,
		load,
	}),
}));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

const renderComponent = createComponentRenderer(AgentChatExampleButton, {
	props: { projectId: 'p1', agentId: 'a1', sessionId: 't1' },
});

describe('AgentChatExampleButton', () => {
	beforeEach(() => {
		flag.value = true;
		canUpdate.value = true;
		state.value = 'empty';
		loaded.value = false;
		setState.mockReset().mockResolvedValue(undefined);
		load.mockReset().mockResolvedValue(undefined);
		showError.mockReset();
	});

	it('is hidden without the flag', () => {
		flag.value = false;
		const { queryByTestId } = renderComponent();
		expect(queryByTestId('agent-chat-mark-example')).not.toBeInTheDocument();
	});

	it('does not load the gold cases without the flag', () => {
		flag.value = false;
		renderComponent();
		expect(load).not.toHaveBeenCalled();
	});

	it('does not load the gold cases without canUpdate', () => {
		canUpdate.value = false;
		renderComponent();
		expect(load).not.toHaveBeenCalled();
	});

	it('is hidden without canUpdate', () => {
		canUpdate.value = false;
		const { queryByTestId } = renderComponent();
		expect(queryByTestId('agent-chat-mark-example')).not.toBeInTheDocument();
	});

	it('marks a chat that is not an example as gold', async () => {
		const { getByTestId } = renderComponent();
		expect(getByTestId('agent-chat-mark-example')).toHaveAttribute('aria-pressed', 'false');

		await userEvent.click(getByTestId('agent-chat-mark-example'));

		expect(setState).toHaveBeenCalledWith('p1', 'a1', 't1', 'gold');
	});

	it('removes an example with rejected', async () => {
		state.value = 'gold';
		const { getByTestId } = renderComponent();
		expect(getByTestId('agent-chat-mark-example')).toHaveAttribute('aria-pressed', 'true');

		await userEvent.click(getByTestId('agent-chat-mark-example'));

		expect(setState).toHaveBeenCalledWith('p1', 'a1', 't1', 'rejected');
	});

	it('loads the gold cases once on mount when they are not loaded', () => {
		renderComponent();
		expect(load).toHaveBeenCalledTimes(1);
		expect(load).toHaveBeenCalledWith('p1', 'a1');
	});

	it('does not load again when the agent is loaded', () => {
		loaded.value = true;
		renderComponent();
		expect(load).not.toHaveBeenCalled();
	});

	it('ignores a failed load', async () => {
		load.mockRejectedValue(new Error('x'));
		const { getByTestId } = renderComponent();
		expect(getByTestId('agent-chat-mark-example')).toBeInTheDocument();
		expect(showError).not.toHaveBeenCalled();
	});

	it('shows an error when the toggle fails', async () => {
		const error = new Error('nope');
		setState.mockRejectedValue(error);
		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('agent-chat-mark-example'));

		expect(showError).toHaveBeenCalledWith(error, 'Could not update the example');
	});
});
