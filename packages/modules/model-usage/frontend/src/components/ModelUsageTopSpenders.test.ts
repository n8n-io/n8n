import type { ModelUsageGroup, ModelUsageSummaryResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { within } from '@testing-library/vue';
import { createPinia } from 'pinia';

import ModelUsageTopSpenders from './ModelUsageTopSpenders.vue';

const render = createComponentRenderer(ModelUsageTopSpenders);

const entry = (
	key: string,
	label: string,
	change: Partial<ModelUsageGroup> = {},
): ModelUsageGroup => ({
	key,
	label,
	calls: 2,
	unpricedCalls: 0,
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
	costUsd: 3,
	...change,
});

const top = (
	change: Partial<ModelUsageSummaryResponse['top']>,
): ModelUsageSummaryResponse['top'] => ({
	workflow: [],
	agent: [],
	user: [],
	credential: [],
	model: [],
	...change,
});

const renderTop = (change: Partial<ModelUsageSummaryResponse['top']>) =>
	render({ pinia: createPinia(), props: { top: top(change) } });

describe('ModelUsageTopSpenders', () => {
	it('lists each entry with its name, its cost and its calls', () => {
		const { getByTestId } = renderTop({ workflow: [entry('wf-1', 'Support bot')] });
		const workflows = within(getByTestId('model-usage-top-workflow'));

		expect(workflows.getByText('Support bot')).toBeInTheDocument();
		expect(workflows.getByText('$3.00')).toBeInTheDocument();
		expect(workflows.getByText('2 calls')).toBeInTheDocument();
	});

	it.each([
		[
			'a key that Gateway credits pay for',
			'credential',
			entry('managed:aiGateway', ''),
			'Gateway credits',
		],
		['the n8n Assistant key', 'credential', entry('managed:assistant', ''), 'n8n Assistant'],
		['an agent', 'agent', entry('agent-1', 'Support agent'), 'Support agent'],
		['a deleted agent', 'agent', entry('agent-gone', ''), 'Deleted'],
		['a deleted workflow', 'workflow', entry('wf-gone', ''), 'Deleted'],
	] as const)('names %s', (_case, group, value, name) => {
		const { getByTestId } = renderTop({ [group]: [value] });

		expect(within(getByTestId(`model-usage-top-${group}`)).getByText(name)).toBeInTheDocument();
	});

	it('says the cost is unknown when no call of an entry has a price', () => {
		const { getByTestId } = renderTop({
			model: [entry('ollama/llama3', 'ollama/llama3', { unpricedCalls: 2, costUsd: 0 })],
		});

		expect(within(getByTestId('model-usage-top-model')).getByText('Unknown')).toBeInTheDocument();
	});

	it('says a group has no calls', () => {
		const { getByTestId } = renderTop({});

		expect(getByTestId('model-usage-top-user')).toHaveTextContent('No calls');
	});
});
