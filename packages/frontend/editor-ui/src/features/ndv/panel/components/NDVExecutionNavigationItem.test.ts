import { createTestingPinia } from '@pinia/testing';
import { userEvent } from '@testing-library/user-event';
import type { ExecutionSummary } from 'n8n-workflow';
import { renderComponent } from '@/__tests__/render';
import NDVExecutionNavigationItem from './NDVExecutionNavigationItem.vue';

const execution = {
	id: '42',
	status: 'error',
	mode: 'webhook',
	createdAt: new Date('2026-12-08T13:41:05.000Z'),
	startedAt: new Date('2026-12-08T13:41:05.000Z'),
	stoppedAt: new Date('2026-12-08T13:41:05.023Z'),
	workflowId: 'workflow-1',
} as ExecutionSummary;

describe('NDVExecutionNavigationItem', () => {
	it('shows the status and the times of the execution and emits its direction', async () => {
		const { getByTestId, getByText, queryByText, emitted } = renderComponent(
			NDVExecutionNavigationItem,
			{
				props: { direction: 'newer', execution },
				pinia: createTestingPinia(),
			},
		);

		const button = getByTestId('ndv-newer-execution');
		expect(button).toHaveAttribute('aria-label', 'Show newer execution');
		expect(button.querySelector('[data-icon="status-error"]')).toBeInTheDocument();
		expect(getByText(/0\.023s|23ms/)).toBeInTheDocument();
		expect(queryByText('Load older executions')).not.toBeInTheDocument();

		await userEvent.click(button);

		expect(emitted().navigate).toEqual([['newer']]);
	});

	it('offers to load older executions when it has no execution', () => {
		const { getByTestId } = renderComponent(NDVExecutionNavigationItem, {
			props: { direction: 'older' },
			pinia: createTestingPinia(),
		});

		expect(getByTestId('ndv-older-execution')).toHaveTextContent('Load older executions');
	});
});
