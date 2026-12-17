import type { ModelUsageDay } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import type { ChartData, ChartOptions, TooltipItem } from 'chart.js';
import { createPinia } from 'pinia';
import { defineComponent, type PropType } from 'vue';

import ModelUsageSpendChart from './ModelUsageSpendChart.vue';

const charts: Array<{ data: ChartData<'bar'>; options: ChartOptions<'bar'> }> = [];

// Chart.js needs a canvas. The stub keeps the data that the chart gets.
vi.mock('@n8n/design-system/charts', () => ({
	Bar: defineComponent({
		props: {
			data: { type: Object as PropType<ChartData<'bar'>>, required: true },
			options: { type: Object as PropType<ChartOptions<'bar'>>, required: true },
		},
		setup(props) {
			charts.push(props);
			return () => null;
		},
	}),
}));

const render = createComponentRenderer(ModelUsageSpendChart);

const day = (date: string, calls: number, costUsd: number, unpricedCalls = 0): ModelUsageDay => ({
	date,
	calls,
	unpricedCalls,
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
	costUsd,
});

describe('ModelUsageSpendChart', () => {
	beforeEach(() => {
		charts.length = 0;
	});

	it('draws the estimated cost of each UTC day', () => {
		render({
			pinia: createPinia(),
			props: { days: [day('2026-12-15', 2, 1.5), day('2026-12-16', 1, 0.25)] },
		});

		const [chart] = charts;
		// Formatted in UTC, so a browser west of UTC still shows the day of the server.
		expect(chart.data.labels).toEqual(['Dec 15', 'Dec 16']);
		expect(chart.data.datasets[0].data).toEqual([1.5, 0.25]);
	});

	it('shows the cost, the calls and the calls without a price of a day in its tooltip', () => {
		render({ pinia: createPinia(), props: { days: [day('2026-12-15', 3, 1.5, 1)] } });

		const callbacks = charts[0].options.plugins?.tooltip?.callbacks;
		const item = { raw: 1.5, dataIndex: 0 } as TooltipItem<'bar'>;
		expect(callbacks?.label?.call({} as never, item)).toBe('$1.50');
		expect(callbacks?.afterLabel?.call({} as never, item)).toEqual([
			'3 calls',
			'Without 1 call that has no price',
		]);
	});
});
