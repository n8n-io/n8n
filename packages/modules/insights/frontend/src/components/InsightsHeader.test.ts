import { VIEWS } from '@n8n/frontend-constants/views';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';

import InsightsHeader from './InsightsHeader.vue';

const route = vi.hoisted(() => ({ name: 'Insights' }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: () => route,
}));

const renderComponent = createComponentRenderer(InsightsHeader);

describe('InsightsHeader', () => {
	beforeEach(() => {
		route.name = VIEWS.INSIGHTS;
	});

	afterEach(() => {
		capabilityRegistry.clear();
	});

	it('describes the workflow insights and shows no tabs when the shell provides no Assistant usage', () => {
		const { getByRole, getByTestId, queryByTestId } = renderComponent({
			pinia: createTestingPinia(),
		});

		expect(getByRole('heading', { level: 2, name: 'Insights' })).toBeInTheDocument();
		expect(getByTestId('insights-subtitle')).toHaveTextContent(
			'Workflow performance on this instance',
		);
		expect(queryByTestId('insights-tabs')).toBeNull();
	});

	it('shows no tabs when the user cannot see the Assistant usage', () => {
		capabilityRegistry.provide(capabilities.assistantUsageAvailable, () => false);

		const { getByTestId, queryByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(getByTestId('insights-subtitle')).toHaveTextContent(
			'Workflow performance on this instance',
		);
		expect(queryByTestId('insights-tabs')).toBeNull();
	});

	it('mentions the Assistant when its tab is available', () => {
		capabilityRegistry.provide(capabilities.assistantUsageAvailable, () => true);

		const { getByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(getByTestId('insights-subtitle')).toHaveTextContent(
			'Workflow performance and n8n Assistant usage on this instance',
		);
	});

	it.each([
		[VIEWS.INSIGHTS, 'Workflows'],
		[VIEWS.INSIGHTS_ASSISTANT, 'Assistant'],
	])('selects the tab of the %s page', (name, label) => {
		capabilityRegistry.provide(capabilities.assistantUsageAvailable, () => true);
		route.name = name;

		const { getByRole } = renderComponent({ pinia: createTestingPinia() });

		expect(getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true');
	});
});
