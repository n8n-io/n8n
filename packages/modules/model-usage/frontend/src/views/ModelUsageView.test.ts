import type { ModelUsageSummaryResponse } from '@n8n/api-types';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, type PropType } from 'vue';

import { getModelUsageCalls, getModelUsageSummary } from '../model-usage.api';
import { useModelUsageStore } from '../model-usage.store';
import ModelUsageView from './ModelUsageView.vue';

vi.mock('../model-usage.api', () => ({
	getModelUsageSummary: vi.fn(),
	getModelUsageCalls: vi.fn(),
}));

// A native select with the items of the real one, as in the Assistant usage tests.
vi.mock('@n8n/design-system', async (importOriginal) => {
	// Imported here: the factory runs before the imports at the top of the file.
	const { defineComponent: define } = await import('vue');
	return {
		...(await importOriginal()),
		N8nSelect2: define({
			props: {
				modelValue: { type: Number, required: true },
				items: { type: Array as PropType<Array<{ value: number; label: string }>>, required: true },
			},
			emits: ['update:modelValue'],
			template: `
			<select :value="modelValue" @change="$emit('update:modelValue', Number($event.target.value))">
				<option v-for="item in items" :key="item.value" :value="item.value">{{ item.label }}</option>
			</select>`,
		}),
	};
});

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

	it('says costs are not available yet when no call has a price', async () => {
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

		expect(getByTestId('model-usage-error')).toHaveTextContent("Couldn't load AI usage");

		await fireEvent.click(getByRole('button', { name: 'Retry' }));

		await waitFor(() => expect(getByTestId('model-usage-summary')).toBeInTheDocument());
	});

	it('retries the range that the retention allows, and shows it in the select', async () => {
		vi.mocked(getModelUsageSummary).mockRejectedValueOnce(new Error('down'));
		const { getByTestId, getByRole } = renderView(14);
		await waitAllPromises();

		expect(getByTestId('model-usage-range')).toHaveValue('7');
		vi.mocked(getModelUsageSummary).mockClear();
		await fireEvent.click(getByRole('button', { name: 'Retry' }));
		await waitAllPromises();

		expect(requestedDays()).toBe(7);
	});

	it('keeps the error of a newer range when an older range answers later', async () => {
		let answerFirst!: (value: ModelUsageSummaryResponse) => void;
		vi.mocked(getModelUsageSummary)
			.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
			.mockRejectedValueOnce(new Error('down'));
		const { getByTestId } = renderView();

		await fireEvent.update(getByTestId('model-usage-range'), '7');
		await waitAllPromises();
		expect(getByTestId('model-usage-error')).toBeInTheDocument();

		answerFirst(summary(3));
		await waitAllPromises();

		expect(getByTestId('model-usage-error')).toBeInTheDocument();
	});

	it('shows the summary when a retry loads it but its calls fail', async () => {
		vi.mocked(getModelUsageSummary).mockRejectedValueOnce(new Error('down'));
		const { getByTestId, getByRole, queryByTestId } = renderView();
		await waitAllPromises();
		vi.mocked(getModelUsageCalls).mockRejectedValueOnce(new Error('down'));

		await fireEvent.click(getByRole('button', { name: 'Retry' }));
		await waitAllPromises();

		expect(queryByTestId('model-usage-error')).not.toBeInTheDocument();
		expect(getByTestId('model-usage-summary')).toBeInTheDocument();
	});

	it.each([
		[31, ['Last 7 days', 'Last 30 days']],
		[365, ['Last 7 days', 'Last 30 days', 'Last 90 days', 'Last 365 days']],
		[3, ['Last 3 days']],
		[1, ['Last 1 day']],
	])('offers only ranges within a retention of %i days', async (retentionDays, labels) => {
		const { getByTestId } = renderView(retentionDays);
		await waitAllPromises();

		const options = Array.from(getByTestId('model-usage-range').querySelectorAll('option'));
		expect(options.map((option) => option.textContent?.trim())).toEqual(labels);
	});

	it('starts with the range of the last visit', async () => {
		const pinia = createPinia();
		setActivePinia(pinia);
		useSettingsStore().moduleSettings = { 'model-usage': { enabled: true, retentionDays: 365 } };
		useModelUsageStore().rangeDays = 90;
		render({ pinia });
		await waitAllPromises();

		expect(requestedDays()).toBe(90);
	});

	it('loads another range when the user picks it', async () => {
		const { getByTestId } = renderView();
		await waitAllPromises();
		vi.mocked(getModelUsageSummary).mockClear();

		await fireEvent.update(getByTestId('model-usage-range'), '7');
		await waitAllPromises();

		expect(requestedDays()).toBe(7);
	});
});
