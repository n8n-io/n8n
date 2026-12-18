import { createTestingPinia } from '@pinia/testing';
import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ExecutionSummary } from 'n8n-workflow';
import { createRouter, createWebHistory, RouterLink } from 'vue-router';

import { createComponentRenderer } from '@/__tests__/render';
import { MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import ExecutionPreviewHeader from './ExecutionPreviewHeader.vue';

const confirmMock = vi.hoisted(() => vi.fn());

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: confirmMock }),
}));

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{ path: '/', name: 'home', component: { template: '<div />' } },
		{
			path: '/workflow/:workflowId/executions/:executionId',
			name: VIEWS.EXECUTION_PREVIEW,
			component: { template: '<div />' },
		},
		{
			path: '/workflow/:workflowId/debug/:executionId',
			name: VIEWS.EXECUTION_DEBUG,
			component: { template: '<div />' },
		},
		{
			path: '/workflow/:workflowId/history/:versionId?',
			name: VIEWS.WORKFLOW_HISTORY,
			component: { template: '<div />' },
		},
	],
});

function execution(overrides: Partial<ExecutionSummary> = {}): ExecutionSummary {
	return {
		id: '42',
		workflowId: 'wf-1',
		mode: 'manual',
		status: 'error',
		finished: false,
		createdAt: new Date('2024-01-01T10:00:00Z'),
		startedAt: new Date('2024-01-01T10:00:00Z'),
		stoppedAt: new Date('2024-01-01T10:00:02Z'),
		jsonSizeBytes: 100 * 1024,
		binaryDataSizeBytes: 44 * 1024,
		...overrides,
	} as ExecutionSummary;
}

const renderComponent = createComponentRenderer(ExecutionPreviewHeader, {
	props: {
		workflowPermissions: { update: true, execute: true },
		executionPermissions: { delete: true },
	},
	global: {
		plugins: [router],
		stubs: { RouterLink },
	},
});

describe('ExecutionPreviewHeader', () => {
	beforeEach(async () => {
		createTestingPinia();
		confirmMock.mockReset();
		await router.push('/');
	});

	it('renders the status, ID and size of the execution', () => {
		renderComponent({ props: { execution: execution() } });

		expect(screen.getByTestId('execution-preview-label')).toHaveTextContent('Error');
		const details = screen.getByTestId('execution-preview-id');
		expect(details).toHaveTextContent('ID#42');
		expect(details).toHaveTextContent('144KB');
	});

	it('emits retry with the selected mode for a user who can run but not edit the workflow', async () => {
		const { emitted } = renderComponent({
			props: {
				execution: execution(),
				workflowPermissions: { update: false, execute: true },
			},
		});

		await userEvent.click(screen.getByTestId('execution-preview-retry-button'));
		await userEvent.click(await screen.findByText(/Retry with original workflow/));

		expect(emitted('retry')).toEqual([['original-workflow']]);
	});

	it('disables retry for a user who cannot run the workflow', () => {
		renderComponent({
			props: {
				execution: execution(),
				workflowPermissions: { update: true, execute: false },
			},
		});

		expect(screen.getByTestId('execution-preview-retry-button')).toBeDisabled();
	});

	it('emits delete after the user confirms', async () => {
		confirmMock.mockResolvedValue(MODAL_CONFIRM);
		const { emitted } = renderComponent({ props: { execution: execution() } });

		await userEvent.click(screen.getByTestId('execution-preview-delete-button'));

		expect(confirmMock).toHaveBeenCalled();
		expect(emitted('delete')).toHaveLength(1);
	});

	it('does not emit delete when the user cancels', async () => {
		confirmMock.mockResolvedValue('cancel');
		const { emitted } = renderComponent({ props: { execution: execution() } });

		await userEvent.click(screen.getByTestId('execution-preview-delete-button'));

		expect(emitted('delete')).toBeUndefined();
	});

	it('shows only a stop action for a running execution and emits stop', async () => {
		const { emitted } = renderComponent({
			props: { execution: execution({ status: 'running', stoppedAt: undefined }) },
		});

		expect(screen.queryByTestId('execution-debug-button')).not.toBeInTheDocument();
		expect(screen.queryByTestId('execution-preview-delete-button')).not.toBeInTheDocument();

		await userEvent.click(screen.getByTestId('execution-preview-stop-button'));

		expect(emitted('stop')).toHaveLength(1);
	});

	it('uses the execution prop and not the route, and never navigates', async () => {
		const otherExecutionPath = '/workflow/wf-1/executions/other';
		await router.push(otherExecutionPath);
		confirmMock.mockResolvedValue(MODAL_CONFIRM);

		const { emitted } = renderComponent({ props: { execution: execution() } });

		expect(screen.getByTestId('execution-preview-details-42')).toBeInTheDocument();
		await userEvent.click(screen.getByTestId('execution-preview-delete-button'));
		await userEvent.click(screen.getByTestId('execution-preview-retry-button'));
		await userEvent.click(await screen.findByText(/Retry with currently saved workflow/));

		expect(emitted('delete')).toHaveLength(1);
		expect(emitted('retry')).toEqual([['current-workflow']]);
		expect(router.currentRoute.value.path).toBe(otherExecutionPath);
	});

	it('opens the links in a new tab with link-target _blank', () => {
		renderComponent({
			props: {
				execution: execution({ mode: 'retry', retryOf: '7' }),
				linkTarget: '_blank',
			},
		});

		const debugLink = screen.getByTestId('execution-debug-button').closest('a');
		expect(debugLink).toHaveAttribute('target', '_blank');
		expect(debugLink).toHaveAttribute('href', '/workflow/wf-1/debug/42');
		const retryOfLink = screen.getByTestId('execution-preview-retry-of-link');
		expect(retryOfLink).toHaveAttribute('target', '_blank');
		expect(within(retryOfLink).getByText('#7')).toBeInTheDocument();
	});
});
