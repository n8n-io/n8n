import { createTestingPinia } from '@pinia/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentImproveSettingsPanel from '@/features/agents/components/improve/AgentImproveSettingsPanel.vue';

const renderComponent = createComponentRenderer(AgentImproveSettingsPanel);

describe('AgentImproveSettingsPanel', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('shows the three groups with the default settings', () => {
		const { getByTestId, getByText } = renderComponent({
			pinia: createTestingPinia(),
		});

		expect(getByTestId('agent-improve-settings')).toBeInTheDocument();
		expect(getByText('When Improve finds a change')).toBeInTheDocument();
		expect(getByText('Who hears about it')).toBeInTheDocument();
		expect(getByTestId('agent-improve-try')).toBeInTheDocument();
		expect(getByTestId('agent-improve-channel')).toBeInTheDocument();
	});

	it('disables the controls without edit access', () => {
		const { getByTestId } = renderComponent({
			pinia: createTestingPinia(),
			props: { disabled: true },
		});

		const radios = getByTestId('agent-improve-mode').querySelectorAll('button[role="radio"]');
		expect(radios.length).toBe(3);
		radios.forEach((radio) => expect(radio).toBeDisabled());
	});
});
