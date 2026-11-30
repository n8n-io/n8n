import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import type { AgentConfigValidationIssue } from '@n8n/api-types';

import AgentChatChip from '../components/AgentChatChip.vue';

const openAgentChat = vi.fn();
vi.mock('../composables/useTalkToAgent', () => ({
	useTalkToAgent: () => ({ openAgentChat }),
}));

const renderComponent = createComponentRenderer(AgentChatChip, {
	props: { agentId: 'agent-1', label: 'Chat', connected: false, chatLive: false },
});

async function hoverChip(container: Element) {
	await userEvent.hover(container.querySelector('[data-test-id="agent-chat-chip"]')!);
}

const instructionsIssue: AgentConfigValidationIssue = {
	capability: { kind: 'agent' },
	path: 'instructions',
	code: 'missing_required',
	message: 'Instructions are required',
} as AgentConfigValidationIssue;

describe('AgentChatChip', () => {
	beforeEach(() => openAgentChat.mockClear());

	it('suggests Chat when it is not added, and adds it from the popover', async () => {
		const { container, getByText, getByTestId, emitted } = renderComponent();
		expect(getByText('Suggested')).toBeInTheDocument();

		await hoverChip(container);
		await waitFor(() => expect(getByTestId('agent-chat-chip-popover')).toBeInTheDocument());
		expect(getByText('Talk to your agent in Chat')).toBeInTheDocument();

		await userEvent.click(getByTestId('agent-chat-chip-add'));
		expect(emitted().add).toHaveLength(1);
	});

	describe('Chat is in the draft but the published version does not serve it', () => {
		// Covers an unpublished agent and a published agent whose published version lacks Chat.
		it('offers to publish when publishing is possible', async () => {
			const { container, getByTestId, getByText, queryByTestId, emitted } = renderComponent({
				props: { connected: true, chatLive: false },
			});
			expect(queryByTestId('agent-chat-chip-live')).not.toBeInTheDocument();

			await hoverChip(container);
			await waitFor(() => expect(getByText('Chat added')).toBeInTheDocument());
			expect(queryByTestId('agent-chat-chip-talk')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('agent-chat-chip-publish'));
			expect(emitted().publish).toHaveLength(1);
		});

		it('disables "Talk to agent" while validation blocks publishing', async () => {
			const { container, getByTestId, queryByTestId } = renderComponent({
				props: { connected: true, chatLive: false, validationIssues: [instructionsIssue] },
			});

			await hoverChip(container);
			await waitFor(() => expect(getByTestId('agent-chat-chip-talk')).toBeDisabled());
			expect(queryByTestId('agent-chat-chip-publish')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('agent-chat-chip-talk'));
			expect(openAgentChat).not.toHaveBeenCalled();
		});
	});

	it('is live, and opens the agent chat page, once the published version has Chat', async () => {
		const { container, getByTestId, getByText } = renderComponent({
			props: { connected: true, chatLive: true },
		});
		expect(getByTestId('agent-chat-chip-live')).toBeInTheDocument();

		await hoverChip(container);
		await waitFor(() => expect(getByText('Chat is live')).toBeInTheDocument());
		await userEvent.click(getByTestId('agent-chat-chip-talk'));

		expect(openAgentChat).toHaveBeenCalledWith('agent-1');
	});

	it('opens the settings when the chip is clicked', async () => {
		const { container, emitted } = renderComponent({ props: { connected: true } });
		await userEvent.click(container.querySelector('[data-test-id="agent-chat-chip"]')!);
		expect(emitted().open).toHaveLength(1);
	});
});
