import { computed, defineComponent } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { fireEvent } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, waitAllPromises } from '@/__tests__/utils';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import type { IWorkflowDb } from '@/Interface';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { useExecutionsStore } from '../executions.store';
import { getDefaultExecutionFilters } from '../executions.utils';
import WorkflowExecutionsView from './WorkflowExecutionsView.vue';

const mockToastShowMessage = vi.fn(() => ({ close: vi.fn() }));
const mockToastShowError = vi.fn();

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: mockToastShowMessage,
		showError: mockToastShowError,
	}),
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({ params: { workflowId: 'w1' }, query: {}, name: '' }),
	useRouter: () => ({ replace: vi.fn() }),
	RouterLink: { template: '<a><slot /></a>' },
}));

const WorkflowExecutionsListStub = defineComponent({
	emits: ['update:filters', 'execution:retry'],
	setup(_, { emit }) {
		return {
			selectError: () =>
				emit('update:filters', { ...getDefaultExecutionFilters(), status: 'error' }),
			retryExecution: () => emit('execution:retry', { id: 'exec-1', loadWorkflow: true }),
		};
	},
	template: `
		<div>
			<button data-test-id="filter-error-stub" @click="selectError" />
			<button data-test-id="retry-execution-stub" @click="retryExecution" />
		</div>
	`,
});

const renderComponent = createComponentRenderer(WorkflowExecutionsView, {
	global: {
		provide: { [WorkflowIdKey as unknown as string]: computed(() => 'w1') },
		stubs: { WorkflowExecutionsList: WorkflowExecutionsListStub },
	},
});

describe('WorkflowExecutionsView', () => {
	let executionsStore: ReturnType<typeof mockedStore<typeof useExecutionsStore>>;

	beforeEach(() => {
		vi.clearAllMocks();
		// Use the real store actions, so the filters go through reset, save, and restore.
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(useWorkflowsListStore).workflowsById = { w1: { id: 'w1' } as IWorkflowDb };
		executionsStore = mockedStore(useExecutionsStore);
		executionsStore.initialize.mockResolvedValue();
		executionsStore.refreshExecutions.mockResolvedValue(undefined);
	});

	it('keeps the filters after leaving the executions tab and coming back', async () => {
		const { getByTestId, unmount } = renderComponent();
		await waitAllPromises();
		await fireEvent.click(getByTestId('filter-error-stub'));
		unmount();

		expect(executionsStore.filters.status).toBe('all');

		renderComponent();
		await waitAllPromises();

		expect(executionsStore.filters.status).toBe('error');
	});

	it('shows the retry result toast when retrying an execution succeeds', async () => {
		executionsStore.retryExecution.mockResolvedValue({
			id: 'exec-2',
			status: 'success',
		} as IExecutionResponse);

		const { getByTestId } = renderComponent();
		await waitAllPromises();

		await fireEvent.click(getByTestId('retry-execution-stub'));
		await waitAllPromises();

		expect(executionsStore.retryExecution).toHaveBeenCalledWith('exec-1', true);
		expect(mockToastShowError).not.toHaveBeenCalled();
		expect(mockToastShowMessage).toHaveBeenCalledTimes(1);
		expect(mockToastShowMessage).toHaveBeenCalledWith({
			title: 'Retry successful',
			type: 'success',
		});
	});

	it('shows only the retry error toast when the server refuses a retry', async () => {
		// GOV-567: When the execution limit refuses a retry, no execution starts,
		// so only the "Problem with retry" error toast should appear — not the
		// "Execution is running. It will show here once finished." info toast.
		const limitError = new Error(
			'The execution limit of this project is reached (10 of 10). It resets on Jan 1, 2027, 00:00 UTC.',
		);
		executionsStore.retryExecution.mockRejectedValue(limitError);

		const { getByTestId } = renderComponent();
		await waitAllPromises();

		await fireEvent.click(getByTestId('retry-execution-stub'));
		await waitAllPromises();

		expect(executionsStore.retryExecution).toHaveBeenCalledWith('exec-1', true);
		expect(mockToastShowError).toHaveBeenCalledWith(limitError, 'Problem with retry');
		expect(mockToastShowMessage).not.toHaveBeenCalled();
	});
});
