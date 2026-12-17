import type { ModelUsageTotals } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createPinia } from 'pinia';

import ModelUsageSummary from './ModelUsageSummary.vue';

const render = createComponentRenderer(ModelUsageSummary);

const totals = (change: Partial<ModelUsageTotals>): ModelUsageTotals => ({
	calls: 4,
	unpricedCalls: 0,
	inputTokens: 1_200_000,
	outputTokens: 3_400,
	cacheReadTokens: 0,
	costUsd: 12.5,
	...change,
});

describe('ModelUsageSummary', () => {
	it('shows the estimated cost, the calls and the tokens', () => {
		const { getByTestId, queryByTestId } = render({
			pinia: createPinia(),
			props: { totals: totals({}) },
		});

		expect(getByTestId('model-usage-summary-cost')).toHaveTextContent('$12.50');
		expect(getByTestId('model-usage-summary-calls')).toHaveTextContent('4');
		expect(getByTestId('model-usage-summary-inputTokens')).toHaveTextContent('1.2M');
		expect(getByTestId('model-usage-summary-outputTokens')).toHaveTextContent('3.4K');
		expect(queryByTestId('model-usage-summary-unpriced')).not.toBeInTheDocument();
	});

	it('says the cost is unknown when no call has a price, instead of $0', () => {
		const { getByTestId } = render({
			pinia: createPinia(),
			props: { totals: totals({ unpricedCalls: 4, costUsd: 0 }) },
		});

		expect(getByTestId('model-usage-summary-cost')).toHaveTextContent('Unknown');
	});

	it('says how many calls the cost leaves out when some have no price', () => {
		const { getByTestId } = render({
			pinia: createPinia(),
			props: { totals: totals({ unpricedCalls: 1 }) },
		});

		expect(getByTestId('model-usage-summary-cost')).toHaveTextContent('$12.50');
		expect(getByTestId('model-usage-summary-unpriced')).toHaveTextContent(
			'Without 1 call that has no price',
		);
	});
});
