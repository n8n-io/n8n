import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentImproveSettingsPanel from '@/features/agents/components/improve/AgentImproveSettingsPanel.vue';

const renderComponent = createComponentRenderer(AgentImproveSettingsPanel);

describe('AgentImproveSettingsPanel', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('shows one setting row for each setting, with the default settings', () => {
		const { getByTestId, getByText, queryByText, queryByTestId } = renderComponent({
			pinia: createTestingPinia(),
		});

		expect(getByTestId('agent-improve-settings')).toBeInTheDocument();
		expect(getByText('When Improve finds a change')).toBeInTheDocument();
		expect(getByText('Who hears about it')).toBeInTheDocument();
		expect(getByText('Suggest a better model, or apply it within project rules')).toBeInTheDocument();
		expect(getByTestId('agent-improve-mode')).toBeInTheDocument();
		expect(getByTestId('agent-improve-try')).toBeInTheDocument();
		expect(getByTestId('agent-improve-when')).toBeInTheDocument();
		expect(getByTestId('agent-improve-emails')).toBeInTheDocument();
		expect(queryByText('Where')).not.toBeInTheDocument();
		expect(queryByTestId('agent-improve-add-person')).not.toBeInTheDocument();
	});

	it('disables the controls without edit access', () => {
		const { getByTestId } = renderComponent({
			pinia: createTestingPinia(),
			props: { disabled: true },
		});

		for (const id of ['agent-improve-mode', 'agent-improve-try', 'agent-improve-when']) {
			const control = getByTestId(id);
			const trigger = control.matches('button') ? control : control.querySelector('button');
			expect(trigger).toBeDisabled();
		}
	});

	it('describes the option, not the selection, and starts with no extra address', () => {
		const { getByText, getByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(
			getByText("Changes always show in the agent's Inbox. You can also get them by email."),
		).toBeInTheDocument();
		expect(getByTestId('agent-improve-emails').querySelectorAll('[data-reka-collection-item]')).toHaveLength(0);
	});

	it('keeps the valid addresses once each and stores them in this browser', async () => {
		const { getByRole } = renderComponent({ pinia: createTestingPinia() });
		const input = getByRole('textbox', { name: 'Who hears about it' });

		for (const value of ['sam@example.com', 'not an address', 'sam@example.com', 'jo@example.org']) {
			await userEvent.type(input, `${value}{Enter}`);
		}

		const stored = JSON.parse(localStorage.getItem('N8N_AGENT_IMPROVE_SETTINGS') ?? '{}') as {
			emails?: string[];
		};
		expect(stored.emails).toEqual(['sam@example.com', 'jo@example.org']);
	});
});
