/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelAggregate, ModelComparisonCaseRow } from '@n8n/api-types';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import AgentModelComparisonCases from '@/features/agents/components/AgentModelComparisonCases.vue';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

const models = [
	{ modelKey: 'm1@c', model: 'openai/gpt-4o-mini' },
	{ modelKey: 'm2@c', model: 'openai/gpt-4o' },
] as ModelAggregate[];

const cases: ModelComparisonCaseRow[] = [
	{
		originalThreadId: 'thread-1',
		caseTitle: 'Where is my order?',
		byModel: {
			'm1@c': [
				{ runId: 'r1', repeatIndex: 0, status: 'completed', verdict: 'achieved', sessionId: 's1' },
				{
					runId: 'r2',
					repeatIndex: 1,
					status: 'completed',
					verdict: 'not_achieved',
					sessionId: 's2',
				},
			],
			'm2@c': [
				{ runId: 'r3', repeatIndex: 0, status: 'failed', verdict: null, sessionId: 's3' },
				{ runId: 'r4', repeatIndex: 1, status: 'queued', verdict: null, sessionId: null },
			],
		},
	},
];

const render = () => mount(AgentModelComparisonCases, { props: { cases, models } });

describe('AgentModelComparisonCases', () => {
	it('shows one row for each case with its title and one column for each model', () => {
		const wrapper = render();

		expect(wrapper.findAll('[data-test-id="comparison-case-row"]')).toHaveLength(1);
		expect(wrapper.text()).toContain('Where is my order?');
		expect(wrapper.text()).toContain('openai/gpt-4o-mini');
		expect(wrapper.text()).toContain('openai/gpt-4o');
	});

	it('shows a label for a case with no title', () => {
		const wrapper = mount(AgentModelComparisonCases, {
			props: { cases: [{ ...cases[0], caseTitle: '' }], models },
		});

		expect(wrapper.text()).toContain('agentComparison.cases.hiddenCase');
	});

	it('shows a result for every repeat, by its verdict or its status', () => {
		const wrapper = render();

		const results = wrapper.findAll('[data-test-id="comparison-run"]');
		expect(results.map((result) => result.attributes('data-result'))).toEqual([
			'achieved',
			'not_achieved',
			'failed',
			'queued',
		]);
	});

	it('opens the replay of a run that has a session', async () => {
		const wrapper = render();

		await wrapper.get('[data-test-id="comparison-run"][data-run-id="r2"] button').trigger('click');

		expect(wrapper.emitted('open-session')).toEqual([['s2']]);
	});

	it('shows a run without a session as a result that cannot be opened', () => {
		const wrapper = render();

		expect(wrapper.find('[data-test-id="comparison-run"][data-run-id="r4"] button').exists()).toBe(
			false,
		);
	});

	it('names each link by its model and number', () => {
		const wrapper = render();

		expect(
			wrapper
				.get('[data-test-id="comparison-run"][data-run-id="r3"] button')
				.attributes('aria-label'),
		).toBe('agentComparison.cases.openReplay:{"model":"openai/gpt-4o","number":1}');
	});

	it('shows a model with no run for a case as an empty cell', () => {
		const wrapper = mount(AgentModelComparisonCases, {
			props: {
				models,
				cases: [{ ...cases[0], byModel: { 'm1@c': cases[0].byModel['m1@c'] } }],
			},
		});

		expect(wrapper.findAll('[data-test-id="comparison-run"]')).toHaveLength(2);
	});
});
