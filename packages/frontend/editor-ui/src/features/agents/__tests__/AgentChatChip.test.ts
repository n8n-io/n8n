import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import type { AgentConfigValidationIssue } from '@n8n/api-types';

import AgentChatChip from '../components/AgentChatChip.vue';

const talkEnabled = { value: true };
vi.mock('../composables/useTalkToAgent', () => ({
	useTalkToAgent: () => ({
		isTalkToAgentEnabled: talkEnabled,
		agentChatHref: (agentId: string) => `/assistant/agents/${agentId}`,
	}),
}));

const canExecute = { value: true };
vi.mock('../composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canExecute }),
}));

const renderComponent = createComponentRenderer(AgentChatChip, {
	props: {
		agentId: 'agent-1',
		projectId: 'project-1',
		label: 'Chat',
		connected: false,
		chatLive: false,
	},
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
	beforeEach(() => {
		talkEnabled.value = true;
		canExecute.value = true;
	});

	it('does not offer the chat link without the execute permission', async () => {
		canExecute.value = false;
		const { container, getByText, queryByTestId } = renderComponent({
			props: { connected: true, chatLive: true },
		});

		await hoverChip(container);
		await waitFor(() => expect(getByText('Chat is live')).toBeInTheDocument());
		expect(queryByTestId('agent-chat-chip-talk')).not.toBeInTheDocument();
	});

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
			await waitFor(() =>
				expect(getByTestId('agent-chat-chip-talk').getAttribute('aria-disabled')).toBe('true'),
			);
			expect(queryByTestId('agent-chat-chip-publish')).not.toBeInTheDocument();

			// Focusable (announced as disabled, not natively disabled), with the reason linked.
			const talk = getByTestId('agent-chat-chip-talk');
			expect(talk.getAttribute('aria-disabled')).toBe('true');
			expect(talk.getAttribute('href')).toBeNull();
			expect(document.getElementById(talk.getAttribute('aria-describedby')!)).toBeInTheDocument();
		});
	});

	it('is live, and opens the agent chat page, once the published version has Chat', async () => {
		const { container, getByTestId, getByText } = renderComponent({
			props: { connected: true, chatLive: true },
		});
		expect(getByTestId('agent-chat-chip-live')).toBeInTheDocument();

		await hoverChip(container);
		await waitFor(() => expect(getByText('Chat is live')).toBeInTheDocument());

		// A native link: Cmd/middle click and "Copy link address" work.
		const talk = getByTestId('agent-chat-chip-talk');
		expect(talk.tagName).toBe('A');
		expect(talk.getAttribute('href')).toBe('/assistant/agents/agent-1');
		expect(talk.getAttribute('target')).toBe('_blank');
	});

	it('disables "Publish agent", with the reason, while the builder cannot publish', async () => {
		const { container, getByTestId, emitted } = renderComponent({
			props: { connected: true, chatLive: false, publishReady: false },
		});

		await hoverChip(container);
		await waitFor(() => expect(getByTestId('agent-chat-chip-publish')).toBeInTheDocument());
		const publish = getByTestId('agent-chat-chip-publish');
		expect(publish.getAttribute('aria-disabled')).toBe('true');
		expect(document.getElementById(publish.getAttribute('aria-describedby')!)).toHaveTextContent(
			"Publishing isn't available right now",
		);

		await userEvent.click(publish);
		expect(emitted().publish).toBeUndefined();
	});

	it('marks the live status with an accessible label, not colour alone', () => {
		const { getByTestId } = renderComponent({ props: { connected: true, chatLive: true } });

		expect(getByTestId('agent-chat-chip-live').getAttribute('aria-label')).toBe('Live');
	});

	it('does not offer the chat link while the n8n Assistant is unavailable', async () => {
		talkEnabled.value = false;
		const { container, getByText, queryByTestId } = renderComponent({
			props: { connected: true, chatLive: true },
		});

		await hoverChip(container);
		await waitFor(() => expect(getByText('Chat is live')).toBeInTheDocument());
		expect(queryByTestId('agent-chat-chip-talk')).not.toBeInTheDocument();
	});

	it('does not render the disabled "Talk to agent" for a user who cannot open the chat page', async () => {
		canExecute.value = false;
		const { container, getByText, queryByTestId } = renderComponent({
			props: { connected: true, chatLive: false, validationIssues: [instructionsIssue] },
		});

		await hoverChip(container);
		await waitFor(() => expect(getByText('Chat added')).toBeInTheDocument());
		expect(queryByTestId('agent-chat-chip-talk')).not.toBeInTheDocument();
	});

	it('moves focus from the chip into the popover on Tab, and keeps it open there', async () => {
		const { container, getByTestId } = renderComponent({
			props: { connected: true, chatLive: false },
		});
		const chip = container.querySelector<HTMLElement>('[data-test-id="agent-chat-chip"]')!;

		chip.focus();
		await waitFor(() => expect(getByTestId('agent-chat-chip-publish')).toBeInTheDocument());
		await userEvent.keyboard('{Tab}');

		expect(document.activeElement).toBe(getByTestId('agent-chat-chip-publish'));
		// Focus left the chip for the popover: it must stay open.
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(getByTestId('agent-chat-chip-popover')).toBeInTheDocument();
	});

	it.each([
		['Tab past the last button', '{Tab}'],
		['Shift+Tab before the first button', '{Shift>}{Tab}{/Shift}'],
	])('closes and returns focus to the chip on %s', async (_label, keys) => {
		const { container, getByTestId, queryByTestId } = renderComponent({
			props: { connected: true, chatLive: false },
		});
		const chip = container.querySelector<HTMLElement>('[data-test-id="agent-chat-chip"]')!;

		chip.focus();
		await waitFor(() => expect(getByTestId('agent-chat-chip-publish')).toBeInTheDocument());
		await userEvent.keyboard('{Tab}');
		expect(document.activeElement).toBe(getByTestId('agent-chat-chip-publish'));
		// The popover has a single button, so it is both the first and the last.
		await userEvent.keyboard(keys);

		await waitFor(() => expect(queryByTestId('agent-chat-chip-popover')).not.toBeInTheDocument());
		expect(document.activeElement).toBe(chip);
	});

	it('stays open when the pointer leaves while the chip has keyboard focus', async () => {
		const { container, getByTestId } = renderComponent({
			props: { connected: true, chatLive: false },
		});
		const chip = container.querySelector<HTMLElement>('[data-test-id="agent-chat-chip"]')!;

		chip.focus();
		await waitFor(() => expect(getByTestId('agent-chat-chip-popover')).toBeInTheDocument());
		await userEvent.hover(chip);
		await userEvent.unhover(chip);
		await new Promise((resolve) => setTimeout(resolve, 300));

		expect(getByTestId('agent-chat-chip-popover')).toBeInTheDocument();
	});

	it('closes on Escape from inside the popover and returns focus to the chip', async () => {
		const { container, getByTestId, queryByTestId } = renderComponent({
			props: { connected: true, chatLive: false },
		});
		const chip = container.querySelector<HTMLElement>('[data-test-id="agent-chat-chip"]')!;

		chip.focus();
		await waitFor(() => expect(getByTestId('agent-chat-chip-publish')).toBeInTheDocument());
		await userEvent.keyboard('{Tab}');
		await userEvent.keyboard('{Escape}');

		await waitFor(() => expect(queryByTestId('agent-chat-chip-popover')).not.toBeInTheDocument());
		expect(document.activeElement).toBe(chip);
	});

	it('opens on keyboard focus and closes on Escape', async () => {
		const { container, getByTestId, queryByTestId } = renderComponent({
			props: { connected: true, chatLive: true },
		});
		const chip = container.querySelector<HTMLElement>('[data-test-id="agent-chat-chip"]')!;

		chip.focus();
		await waitFor(() => expect(getByTestId('agent-chat-chip-popover')).toBeInTheDocument());

		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(queryByTestId('agent-chat-chip-popover')).not.toBeInTheDocument());
	});

	it('closes when the user clicks outside the popover', async () => {
		const { container, findByTestId, queryByTestId } = renderComponent();
		await hoverChip(container);
		await findByTestId('agent-chat-chip-popover');

		await userEvent.click(document.body);

		await waitFor(() => expect(queryByTestId('agent-chat-chip-popover')).not.toBeInTheDocument());
	});

	it('opens the settings when the chip is clicked', async () => {
		const { container, emitted } = renderComponent({ props: { connected: true } });
		await userEvent.click(container.querySelector('[data-test-id="agent-chat-chip"]')!);
		expect(emitted().open).toHaveLength(1);
	});
});
