import type { ModelUsageCallItem } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent, within } from '@testing-library/vue';
import { createPinia } from 'pinia';

import type { CallsPage } from '../model-usage.store';
import ModelUsageCallsTable from './ModelUsageCallsTable.vue';

const render = createComponentRenderer(ModelUsageCallsTable);

const call = (callId: string, estimatedCostUsd: number | null): ModelUsageCallItem => ({
	callId,
	startedAt: null,
	finishedAt: '2026-12-17T10:00:00.000Z',
	durationMs: 1500,
	callerType: 'node',
	capturedBy: 'langchain',
	workflowId: 'wf-1',
	workflowName: 'Support bot',
	executionId: null,
	executionMode: null,
	nodeName: null,
	agentId: null,
	agentName: null,
	threadId: null,
	projectId: null,
	projectName: null,
	userId: null,
	userEmail: 'ada@example.com',
	accountableUserId: null,
	accountableUserEmail: null,
	credentialId: null,
	credentialName: null,
	managedBy: null,
	provider: 'openai',
	model: 'gpt-5',
	inputTokens: 1200,
	outputTokens: 30,
	reasoningTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	usageEstimated: false,
	estimatedCostUsd,
});

const page: CallsPage = { skip: 0, take: 25, sortBy: 'finishedAt', sortOrder: 'desc' };

const renderTable = (items: ModelUsageCallItem[], count = items.length) =>
	render({
		pinia: createPinia(),
		props: { calls: { count, items }, page, loading: false },
	});

describe('ModelUsageCallsTable', () => {
	it('shows each call, with its model, user, tokens and cost', () => {
		const { getByTestId } = renderTable([call('priced', 0.0042)]);
		const table = within(getByTestId('model-usage-calls'));

		expect(table.getByText('openai/gpt-5')).toBeInTheDocument();
		expect(table.getByText('ada@example.com')).toBeInTheDocument();
		expect(table.getByText('1,200')).toBeInTheDocument();
		expect(table.getByText('$0.0042')).toBeInTheDocument();
		expect(table.getByText('1.5 s')).toBeInTheDocument();
	});

	it('shows the publisher who pays for a production run, which has no user', () => {
		const { getByTestId } = renderTable([
			{ ...call('production', 1), userEmail: null, accountableUserEmail: 'grace@example.com' },
		]);
		const table = within(getByTestId('model-usage-calls'));

		expect(table.getByText('grace@example.com')).toBeInTheDocument();
		expect(table.getByText('Workflow publisher')).toBeInTheDocument();
	});

	it('says the cost of a call without a price is unknown, instead of $0', () => {
		const { getByTestId } = renderTable([call('unpriced', null)]);

		expect(within(getByTestId('model-usage-calls')).getByText('Unknown')).toBeInTheDocument();
	});

	it('asks for the oldest calls first when the time header is clicked', async () => {
		const { getByTestId, emitted } = renderTable([call('priced', 1)]);

		await fireEvent.click(within(getByTestId('model-usage-calls')).getByText('Time'));

		expect(emitted('update:page')).toEqual([[{ skip: 0, sortBy: 'finishedAt', sortOrder: 'asc' }]]);
	});

	it('asks for the most tokens first when a token header is clicked, as for the cost', async () => {
		const { getByTestId, emitted } = renderTable([call('priced', 1)]);

		await fireEvent.click(within(getByTestId('model-usage-calls')).getByText('Input tokens'));

		expect(emitted('update:page')).toEqual([
			[{ skip: 0, sortBy: 'inputTokens', sortOrder: 'desc' }],
		]);
	});

	it('asks for the highest cost first, from the first page, when the cost header is clicked', async () => {
		const { getByTestId, emitted } = renderTable([call('priced', 1)]);

		await fireEvent.click(within(getByTestId('model-usage-calls')).getByText('Cost'));

		expect(emitted('update:page')).toEqual([
			[{ skip: 0, sortBy: 'estimatedCostUsd', sortOrder: 'desc' }],
		]);
	});
});
