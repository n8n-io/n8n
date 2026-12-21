import { createTestingPinia } from '@pinia/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentImproveSettingsPanel from '@/features/agents/components/improve/AgentImproveSettingsPanel.vue';

const renderComponent = createComponentRenderer(AgentImproveSettingsPanel);

describe('AgentImproveSettingsPanel', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('shows one setting row for each setting, with the default settings', () => {
		const { getByTestId, getByText } = renderComponent({
			pinia: createTestingPinia(),
		});

		expect(getByTestId('agent-improve-settings')).toBeInTheDocument();
		expect(getByText('When Improve finds a change')).toBeInTheDocument();
		expect(getByText('Who hears about it')).toBeInTheDocument();
		expect(getByText('Suggest a better model, or apply it within project rules')).toBeInTheDocument();
		expect(getByTestId('agent-improve-mode')).toBeInTheDocument();
		expect(getByTestId('agent-improve-try')).toBeInTheDocument();
		expect(getByTestId('agent-improve-when')).toBeInTheDocument();
		expect(getByTestId('agent-improve-channel')).toBeInTheDocument();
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
});
