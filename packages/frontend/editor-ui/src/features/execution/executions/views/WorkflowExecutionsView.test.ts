import { computed, defineComponent } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { fireEvent } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, waitAllPromises } from '@/__tests__/utils';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import type { IWorkflowDb } from '@/Interface';
import { useExecutionsStore } from '../executions.store';
import { getDefaultExecutionFilters } from '../executions.utils';
import WorkflowExecutionsView from './WorkflowExecutionsView.vue';
import type { ExecutionNavigation } from '@/app/constants/injectionKeys';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { ExecutionSummaryWithScopes } from '../executions.types';
import { injectExecutionNavigation } from '../composables/useExecutionNavigation';

const { mockRoute, mockRouter, injected } = vi.hoisted(() => ({
	mockRoute: {
		params: { workflowId: 'w1' } as Record<string, string>,
		query: {} as Record<string, string>,
		name: '',
	},
	mockRouter: { replace: vi.fn(), push: vi.fn() },
	injected: { navigation: undefined as ExecutionNavigation | undefined },
}));

vi.mock('vue-router', () => ({
	useRoute: () => mockRoute,
	useRouter: () => mockRouter,
	RouterLink: { template: '<a><slot /></a>' },
}));

const WorkflowExecutionsListStub = defineComponent({
	emits: ['update:filters'],
	setup(_, { emit }) {
		injected.navigation = injectExecutionNavigation();
		return {
			selectError: () =>
				emit('update:filters', { ...getDefaultExecutionFilters(), status: 'error' }),
		};
	},
	template: '<button data-test-id="filter-error-stub" @click="selectError" />',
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
		// Use the real store actions, so the filters go through reset, save, and restore.
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(useWorkflowsListStore).workflowsById = { w1: { id: 'w1' } as IWorkflowDb };
		executionsStore = mockedStore(useExecutionsStore);
		executionsStore.initialize.mockResolvedValue();
		mockRoute.params = { workflowId: 'w1' };
		mockRoute.query = {};
		mockRouter.push.mockReset().mockResolvedValue(undefined);
		injected.navigation = undefined;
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

	describe('execution navigation', () => {
		const addExecutions = (...ids: string[]) => {
			for (const id of ids) {
				executionsStore.addExecution({
					id,
					workflowId: 'w1',
					status: 'success',
					mode: 'webhook',
					createdAt: new Date(Number(id) * 1000),
					startedAt: new Date(Number(id) * 1000),
				} as ExecutionSummaryWithScopes);
			}
		};

		beforeEach(() => {
			executionsStore.fetchExecution.mockResolvedValue(undefined);
			mockRoute.params = { workflowId: 'w1', executionId: '2' };
			mockRoute.query = { status: 'error' };
		});

		it('opens the adjacent execution with the node id and keeps the route query', async () => {
			addExecutions('3', '2', '1');
			renderComponent();
			await waitAllPromises();

			await injected.navigation?.navigate('older', { nodeId: 'node-1' });

			expect(mockRouter.push).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: 'w1', executionId: '1', nodeId: 'node-1' },
				query: { status: 'error' },
			});
		});

		it('waits for a next page that is already loading instead of dropping the click', async () => {
			addExecutions('3', '2');
			executionsStore.hasMoreExecutions = true;
			let finishLoad = () => {};
			executionsStore.loadMoreExecutions.mockImplementation(
				async () =>
					await new Promise<undefined>((resolve) => {
						finishLoad = () => {
							addExecutions('1');
							resolve(undefined);
						};
					}),
			);
			renderComponent();
			await waitAllPromises();

			// The first click starts the page load. The second click comes while it loads.
			const first = injected.navigation?.navigate('older');
			const second = injected.navigation?.navigate('older');
			await waitAllPromises();
			finishLoad();
			await Promise.all([first, second]);

			expect(executionsStore.loadMoreExecutions).toHaveBeenCalledTimes(1);
			expect(mockRouter.push).toHaveBeenCalledTimes(2);
			expect(mockRouter.push).toHaveBeenLastCalledWith(
				expect.objectContaining({ params: { workflowId: 'w1', executionId: '1' } }),
			);
		});
	});
});
