import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { defineComponent, h } from 'vue';

import InsightsAssistantView from './InsightsAssistantView.vue';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: () => ({ name: 'InsightsAssistant' }),
}));

const renderComponent = createComponentRenderer(InsightsAssistantView);

describe('InsightsAssistantView', () => {
	afterEach(() => {
		capabilityRegistry.clear();
		componentRegistry.clear();
	});

	it('shows the Assistant usage of the shell under the Insights header', () => {
		capabilityRegistry.provide(capabilities.assistantUsageAvailable, () => true);
		componentRegistry.register(
			'assistant-usage',
			defineComponent({ render: () => h('div', { 'data-test-id': 'assistant-usage' }) }),
		);

		const { getByRole, getByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(getByRole('heading', { level: 2, name: 'Insights' })).toBeInTheDocument();
		expect(getByTestId('insights-tabs')).toBeInTheDocument();
		expect(getByTestId('assistant-usage')).toBeInTheDocument();
	});
});
