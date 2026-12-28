/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelAggregate } from '@n8n/api-types';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import AgentModelComparisonTable from '@/features/agents/components/AgentModelComparisonTable.vue';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

const aggregate = (overrides: Partial<ModelAggregate> = {}): ModelAggregate => ({
	modelKey: 'openai/gpt-4o@c1',
	model: 'openai/gpt-4o',
	isBaseline: false,
	runs: 6,
	achieved: 5,
	notAchieved: 1,
	inconclusive: 0,
	failed: 0,
	achievedRate: 5 / 6,
	costRuns: 6,
	meanCostUsd: 0.0123,
	meanLatencyMs: 2500,
	meanTotalTokens: 1234,
	meanDeviations: 1.5,
	totalDeviations: 9,
	meanJudgeCostUsd: 0.001,
	delta: {
		achievedRate: 0.1,
		meanCostUsd: -0.02,
		meanCostPercent: -62,
		meanLatencyMs: 500,
		meanLatencyPercent: 25,
	},
	...overrides,
});

const baseline = aggregate({
	modelKey: 'openai/gpt-4o-mini@c1',
	model: 'openai/gpt-4o-mini',
	isBaseline: true,
	achievedRate: 0.7,
	meanCostUsd: 0.0323,
	delta: null,
});

const render = (models: ModelAggregate[]) =>
	mount(AgentModelComparisonTable, { props: { models } });
const row = (wrapper: ReturnType<typeof render>, key: string) =>
	wrapper.get(`[data-test-id="comparison-row"][data-model-key="${key}"]`);
const cell = (wrapper: ReturnType<typeof render>, key: string, name: string) =>
	row(wrapper, key).get(`[data-test-id="comparison-${name}"]`);

describe('AgentModelComparisonTable', () => {
	it('shows one row for each model and marks the baseline', () => {
		const wrapper = render([baseline, aggregate()]);

		expect(wrapper.findAll('[data-test-id="comparison-row"]')).toHaveLength(2);
		expect(row(wrapper, 'openai/gpt-4o-mini@c1').text()).toContain('agentComparison.baseline');
		expect(row(wrapper, 'openai/gpt-4o@c1').text()).not.toContain('agentComparison.baseline');
		expect(row(wrapper, 'openai/gpt-4o@c1').text()).toContain('openai/gpt-4o');
	});

	it('shows the runs, the rate, the cost, the time, the tokens and the deviations of a model', () => {
		const wrapper = render([aggregate()]);
		const key = 'openai/gpt-4o@c1';

		expect(cell(wrapper, key, 'runs').text()).toBe('6');
		expect(cell(wrapper, key, 'rate').text()).toContain('83.3%');
		expect(cell(wrapper, key, 'cost').text()).toContain('$0.0123');
		expect(cell(wrapper, key, 'latency').text()).toContain('2.5s');
		expect(cell(wrapper, key, 'tokens').text()).toContain('1,234');
		expect(cell(wrapper, key, 'deviations').text()).toContain('1.5');
	});

	it('says how many runs each kind of result has', () => {
		const wrapper = render([aggregate({ inconclusive: 2, failed: 1 })]);

		expect(cell(wrapper, 'openai/gpt-4o@c1', 'rate').text()).toContain(
			'agentComparison.table.counts:{"achieved":5,"notAchieved":1,"inconclusive":2,"failed":1}',
		);
	});

	it('shows the change from the baseline with its sign and whether it is better', () => {
		const wrapper = render([baseline, aggregate()]);
		const key = 'openai/gpt-4o@c1';

		// A rate changes in percentage points, not in percent of itself.
		expect(cell(wrapper, key, 'delta-rate').text()).toBe(
			'agentImprove.delta.pointsUp:{"points":"10"}',
		);
		expect(cell(wrapper, key, 'delta-rate').attributes('data-tone')).toBe('better');
		expect(cell(wrapper, key, 'delta-cost').text()).toBe('-62%');
		expect(cell(wrapper, key, 'delta-cost').attributes('data-tone')).toBe('better');
		expect(cell(wrapper, key, 'delta-latency').text()).toBe('+25%');
		expect(cell(wrapper, key, 'delta-latency').attributes('data-tone')).toBe('worse');
	});

	it('shows no change for the baseline', () => {
		const wrapper = render([baseline, aggregate()]);

		expect(
			row(wrapper, 'openai/gpt-4o-mini@c1').find('[data-test-id="comparison-delta-cost"]').exists(),
		).toBe(false);
	});

	it('shows n/a and the number of runs it covers when the cost is unknown for some runs', () => {
		const wrapper = render([aggregate({ costRuns: 0, meanCostUsd: null, delta: null })]);

		const cost = cell(wrapper, 'openai/gpt-4o@c1', 'cost').text();
		expect(cost).toContain('agentComparison.unknown');
		expect(cost).toContain('agentComparison.table.costRuns:{"count":0,"runs":6}');
	});

	it('shows how many runs the cost covers when some runs have no price', () => {
		const wrapper = render([aggregate({ costRuns: 4 })]);

		expect(cell(wrapper, 'openai/gpt-4o@c1', 'cost').text()).toContain(
			'agentComparison.table.costRuns:{"count":4,"runs":6}',
		);
	});

	it('shows n/a for a model without a finished run, and no NaN', () => {
		const wrapper = render([
			aggregate({
				runs: 0,
				achievedRate: null,
				costRuns: 0,
				meanCostUsd: null,
				meanLatencyMs: null,
				meanTotalTokens: null,
				meanDeviations: null,
				delta: null,
			}),
		]);

		const text = row(wrapper, 'openai/gpt-4o@c1').text();
		expect(text).not.toMatch(/NaN|Infinity/);
		expect(cell(wrapper, 'openai/gpt-4o@c1', 'rate').text()).toContain('agentComparison.unknown');
		expect(cell(wrapper, 'openai/gpt-4o@c1', 'latency').text()).toContain(
			'agentComparison.unknown',
		);
	});

	it('shows no change for a value that is unknown on one side', () => {
		const wrapper = render([
			baseline,
			aggregate({
				delta: {
					achievedRate: null,
					meanCostUsd: null,
					meanCostPercent: null,
					meanLatencyMs: null,
					meanLatencyPercent: null,
				},
			}),
		]);

		expect(cell(wrapper, 'openai/gpt-4o@c1', 'delta-cost').text()).toBe('');
	});
});
