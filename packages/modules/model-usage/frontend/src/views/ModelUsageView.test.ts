import type { ModelUsageSummaryResponse } from '@n8n/api-types';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent } from 'vue';

import { getModelUsageCalls, getModelUsageSummary } from '../model-usage.api';
import ModelUsageView from './ModelUsageView.vue';

vi.mock('../model-usage.api', () => ({
	getModelUsageSummary: vi.fn(),
	getModelUsageCalls: vi.fn(),
}));

// Chart.js needs a canvas.
vi.mock('@n8n/design-system/charts', () => ({
	Bar: defineComponent({ props: ['data', 'options'], setup: () => () => null }),
}));

vi.mock('@n8n/composables/useToast', () => {
	const showError = vi.fn();
	return { useToast: () => ({ showError }) };
});

const render = createComponentRenderer(ModelUsageView);

const summary = (calls: number, unpricedCalls = 0): ModelUsageSummaryResponse => ({
	totals: {
		calls,
		unpricedCalls,
		inputTokens: 100,
		outputTokens: 10,
		cacheReadTokens: 0,
		costUsd: unpricedCalls === calls ? 0 : 2,
	},
	daily: [],
	top: { workflow: [], agent: [], user: [], credential: [], model: [] },
});

function renderView(retentionDays = 31) {
	const pinia = createPinia();
	setActivePinia(pinia);
	useSettingsStore().moduleSettings = { 'model-usage': { enabled: true, retentionDays } };
	return render({ pinia });
}

/** The length in days of the range that the page asked the summary for. */
function requestedDays(): number {
	const [, range] = vi.mocked(getModelUsageSummary).mock.calls[0];
	return (Date.parse(range.to) - Date.parse(range.from)) / (24 * 60 * 60 * 1000);
}

describe('ModelUsageView', () => {
	beforeEach(() => {
		vi.mocked(getModelUsageSummary).mockReset().mockResolvedValue(summary(3));
		vi.mocked(getModelUsageCalls).mockReset().mockResolvedValue({ count: 0, items: [] });
	});

	it('shows the summary and the calls of the last 30 days', async () => {
		const { getByRole, getByTestId, queryByTestId } = renderView();
		await waitAllPromises();

		expect(getByRole('heading', { name: 'AI usage' })).toBeInTheDocument();
		expect(requestedDays()).toBe(30);
		expect(getByTestId('model-usage-summary')).toBeInTheDocument();
		expect(getByTestId('model-usage-chart')).toBeInTheDocument();
		expect(getByTestId('model-usage-top')).toBeInTheDocument();
		expect(getByTestId('model-usage-calls')).toBeInTheDocument();
		expect(queryByTestId('model-usage-no-prices')).not.toBeInTheDocument();
	});

	it('starts with a shorter range when n8n keeps calls for less than 30 days', async () => {
		renderView(14);
		await waitAllPromises();

		expect(requestedDays()).toBe(7);
	});

	it('shows an empty state when the range has no calls', async () => {
		vi.mocked(getModelUsageSummary).mockResolvedValue(summary(0));
		const { getByTestId, queryByTestId } = renderView();
		await waitAllPromises();

		expect(getByTestId('model-usage-empty')).toHaveTextContent('No AI calls in this time range');
		expect(queryByTestId('model-usage-summary')).not.toBeInTheDocument();
	});

	it('says costs are not known yet when no call has a price', async () => {
		vi.mocked(getModelUsageSummary).mockResolvedValue(summary(3, 3));
		const { getByTestId, queryByTestId } = renderView();
		await waitAllPromises();

		expect(getByTestId('model-usage-no-prices')).toBeInTheDocument();
		expect(getByTestId('model-usage-summary-cost')).toHaveTextContent('Unknown');
		// Every bar would be $0, which looks like no cost.
		expect(queryByTestId('model-usage-chart')).not.toBeInTheDocument();
	});

	it('offers a retry when the page cannot load, and loads again on retry', async () => {
		vi.mocked(getModelUsageSummary).mockRejectedValueOnce(new Error('down'));
		const { getByTestId, getByRole } = renderView();
		await waitAllPromises();

		expect(getByTestId('model-usage-error')).toHaveTextContent('Could not load AI usage');

		await fireEvent.click(getByRole('button', { name: 'Retry' }));

		await waitFor(() => expect(getByTestId('model-usage-summary')).toBeInTheDocument());
	});
});
