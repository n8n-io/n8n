import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';

import { defaultToolCallFilters } from '../composables/useMcpServerToolCalls';
import McpServerLogsFilter from './McpServerLogsFilter.vue';

const renderComponent = createComponentRenderer(McpServerLogsFilter);

describe('McpServerLogsFilter', () => {
	it.each([
		['Error', 'error'],
		['Unfinished', 'unfinished'],
	])('emits the status %s when it is picked', async (label, status) => {
		const { emitted } = renderComponent({
			props: {
				modelValue: defaultToolCallFilters(),
				activeCount: 0,
				tools: [],
				callers: [],
			},
		});

		await userEvent.click(screen.getByTestId('mcp-server-logs-filter-trigger'));
		await userEvent.click(await screen.findByTestId('mcp-server-logs-filter-status'));
		await userEvent.click(await screen.findByRole('option', { name: label }));

		expect(emitted('update:modelValue')).toEqual([[expect.objectContaining({ status })]]);
	});

	it('filters the calls of one connector, by its title and name', async () => {
		const { emitted } = renderComponent({
			props: {
				modelValue: defaultToolCallFilters(),
				activeCount: 0,
				tools: [],
				callers: [],
				connectors: [
					{ id: 'connector-1', name: 'notion_2', title: 'Notion' },
					{ id: 'connector-2', name: 'wiki' },
				],
			},
		});

		await userEvent.click(screen.getByTestId('mcp-server-logs-filter-trigger'));
		await userEvent.click(await screen.findByTestId('mcp-server-logs-filter-connector'));
		expect(await screen.findByRole('option', { name: 'wiki' })).toBeInTheDocument();
		await userEvent.click(await screen.findByRole('option', { name: 'Notion (notion_2)' }));

		expect(emitted('update:modelValue')).toEqual([
			[expect.objectContaining({ connectorId: 'connector-1' })],
		]);
	});
});
