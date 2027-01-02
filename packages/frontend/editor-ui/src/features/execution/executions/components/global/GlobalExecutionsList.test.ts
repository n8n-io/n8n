import { vi, describe, it, expect } from 'vitest';
import merge from 'lodash/merge';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { faker } from '@faker-js/faker';
import { STORES } from '@n8n/stores';
import { VIEWS } from '@n8n/frontend-constants/views';
import ExecutionsList from './GlobalExecutionsList.vue';
import { randomInt, type ExecutionSummary } from 'n8n-workflow';
import type { MockedStore } from '@/__tests__/utils';
import {
	mockedStore,
	retry,
	SETTINGS_STORE_DEFAULT_STATE,
	waitAllPromises,
} from '@/__tests__/utils';
import { inject } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import { ResourceListToolbarTargetKey } from '@/app/components/layouts/resourceListToolbar';
import { waitFor } from '@testing-library/vue';
import { ref } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useExecutionsStore } from '../../executions.store';
import type { ExecutionFilterType, ExecutionSummaryWithScopes } from '../../executions.types';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import type { IWorkflowDb } from '@/Interface';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useRouter, type Router } from 'vue-router';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';
import { clearSelfHealingStatusCache } from '@/features/shared/selfHealing/useSelfHealingStatus';

const assistantReady = ref(true);
const { startThread, showOpenFailed, getWorkflow, track, push, getExecutionSelfHealingStatuses } =
	vi.hoisted(() => ({
		startThread: vi.fn(),
		showOpenFailed: vi.fn(),
		getWorkflow: vi.fn(),
		track: vi.fn(),
		push: vi.fn(),
		getExecutionSelfHealingStatuses: vi.fn(),
	}));

vi.mock('@/features/shared/selfHealing/selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses,
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => assistantReady,
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiHandoff', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('@/features/ai/instanceAi/composables/useInstanceAiHandoff')
	>()),
	useInstanceAiHandoff: () => ({ startThread, showOpenFailed }),
}));

vi.mock('@/app/api/workflows', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/app/api/workflows')>()),
	getWorkflow,
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: vi.fn().mockReturnValue({
		name: VIEWS.WORKFLOW_EXECUTIONS,
		params: {},
	}),
	useRouter: vi.fn(),
	RouterLink: vi.fn(),
}));

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({
		displayTimer: (timer: number) => timer,
		baseText: (key: string) => {
			if (key === 'executionsList.retryOf') {
				return 'Retry of';
			} else if (key === 'executionsList.successRetry') {
				return 'Success retry';
			}
			return key;
		},
	}),
}));

let settingsStore: MockedStore<typeof useSettingsStore>;

const generateUndefinedNullOrString = () => {
	switch (randomInt(4)) {
		case 0:
			return undefined;
		case 1:
			return null;
		case 2:
			return faker.string.uuid();
		case 3:
			return '';
		default:
			return undefined;
	}
};

const executionDataFactory = (): ExecutionSummary => ({
	id: faker.string.uuid(),
	finished: faker.datatype.boolean(),
	mode: faker.helpers.arrayElement(['manual', 'trigger']),
	createdAt: faker.date.past(),
	startedAt: faker.date.past(),
	stoppedAt: faker.date.past(),
	workflowId: faker.number.int().toString(),
	workflowName: faker.string.sample(),
	status: faker.helpers.arrayElement(['error', 'success']),
	nodeExecutionStatus: {},
	retryOf: generateUndefinedNullOrString(),
	retrySuccessId: generateUndefinedNullOrString(),
});

const generateExecutionsData = () =>
	Array.from({ length: 2 }, () => ({
		count: 20,
		results: Array.from({ length: 10 }, executionDataFactory),
	}));

const renderComponent = createComponentRenderer(ExecutionsList, {
	pinia: createTestingPinia({
		initialState: {
			[STORES.EXECUTIONS]: {
				executions: [],
				initialLoadComplete: true,
			},
			[STORES.SETTINGS]: {
				settings: merge(SETTINGS_STORE_DEFAULT_STATE.settings, {
					enterprise: {
						advancedExecutionFilters: true,
					},
				}),
			},
		},
	}),
	global: {
		mocks: {
			$route: {
				params: {},
			},
		},
	},
});

describe('GlobalExecutionsList', () => {
	let executionsData: Array<{
		count: number;
		results: ExecutionSummary[];
	}>;

	beforeEach(() => {
		executionsData = generateExecutionsData();
		settingsStore = mockedStore(useSettingsStore);
	});

	it('should put the list controls in the row of the page header in its slot', async () => {
		const { getByTestId } = renderComponent({
			props: {
				executions: [],
				filters: {} as ExecutionFilterType,
				total: 0,
			},
			slots: {
				default: {
					setup() {
						const setTarget = inject(ResourceListToolbarTargetKey);
						return { setTarget };
					},
					template:
						'<div data-test-id="page-header"><div :ref="(el) => setTarget(el)" data-test-id="page-header-toolbar" /></div>',
				},
			},
		});
		await waitAllPromises();

		expect(getByTestId('page-header-toolbar')).toContainElement(
			getByTestId('execution-auto-refresh-switch'),
		);
		expect(getByTestId('page-header-toolbar')).toContainElement(
			getByTestId('execution-list-controls'),
		);
	});

	it('should render empty list', async () => {
		const { queryAllByTestId, queryByTestId, getByTestId } = renderComponent({
			props: {
				executions: [],
				filters: {} as ExecutionFilterType,
				total: 0,
			},
		});
		await waitAllPromises();

		await userEvent.click(getByTestId('execution-auto-refresh-switch'));

		expect(queryAllByTestId('select-execution-checkbox').length).toBe(0);
		expect(queryByTestId('load-more-button')).not.toBeInTheDocument();
		expect(queryByTestId('select-all-executions-button')).not.toBeInTheDocument();
		expect(getByTestId('execution-list-empty')).toBeInTheDocument();
	});

	test('should handle selection flow when loading more items', async () => {
		const { getByTestId, getAllByTestId, queryByTestId, rerender } = renderComponent({
			props: {
				executions: executionsData[0].results as ExecutionSummaryWithScopes[],
				total: executionsData[0].count,
				filters: {} as ExecutionFilterType,
			},
		});
		await waitAllPromises();

		const checkedRows = () =>
			getAllByTestId('select-execution-checkbox').filter(
				(el) => el.getAttribute('data-state') === 'checked',
			).length;

		await userEvent.click(getByTestId('select-visible-executions-checkbox'));

		await retry(() => expect(checkedRows()).toBe(10));
		expect(getByTestId('select-all-executions-button')).toBeInTheDocument();
		expect(getByTestId('selected-items-info').textContent).toContain(10);

		await userEvent.click(getByTestId('load-more-button'));
		await rerender({
			executions: executionsData[0].results.concat(executionsData[1].results),
			filteredExecutions: executionsData[0].results.concat(executionsData[1].results),
		});

		// Rows loaded later are not selected, so the header checkbox and the offer clear.
		await waitFor(() => expect(getAllByTestId('select-execution-checkbox').length).toBe(20));
		expect(checkedRows()).toBe(10);
		expect(getByTestId('select-visible-executions-checkbox')).not.toHaveAttribute(
			'data-state',
			'checked',
		);
		expect(queryByTestId('select-all-executions-button')).not.toBeInTheDocument();

		await userEvent.click(getByTestId('select-visible-executions-checkbox'));
		await userEvent.click(getByTestId('select-all-executions-button'));
		expect(checkedRows()).toBe(20);
		expect(getByTestId('selected-items-info').textContent).toContain(20);
		expect(queryByTestId('select-all-executions-button')).not.toBeInTheDocument();

		await userEvent.click(getAllByTestId('select-execution-checkbox')[2]);
		expect(checkedRows()).toBe(19);
		expect(getByTestId('selected-items-info').textContent).toContain(19);
		expect(queryByTestId('select-all-executions-button')).not.toBeInTheDocument();
	}, 10000);

	it('should stop offering "load more" once all executions are shown, even on a large instance', async () => {
		const executionsStore = mockedStore(useExecutionsStore);

		// On large tables the reported total is an inflated estimate; the user must
		// still see "all loaded" rather than a load-more button that fetches nothing.
		executionsStore.hasMoreExecutions = false;
		const { queryByTestId, getByText } = renderComponent({
			props: {
				executions: executionsData[0].results as ExecutionSummaryWithScopes[],
				total: 100_000,
				filters: {} as ExecutionFilterType,
			},
		});
		await waitAllPromises();

		expect(queryByTestId('load-more-button')).not.toBeInTheDocument();
		expect(getByText('executionsList.loadedAll')).toBeInTheDocument();

		executionsStore.hasMoreExecutions = true;
		await waitAllPromises();
		expect(queryByTestId('load-more-button')).toBeInTheDocument();
	});

	it('should show "retry" data when appropriate', async () => {
		const retryOf = executionsData[0].results.filter((execution) => execution.retryOf);
		const retrySuccessId = executionsData[0].results.filter(
			(execution) => !execution.retryOf && execution.retrySuccessId,
		);

		const { queryAllByText } = renderComponent({
			props: {
				executions: executionsData[0].results as ExecutionSummaryWithScopes[],
				total: executionsData[0].count,
				filters: {} as ExecutionFilterType,
			},
		});
		await waitAllPromises();

		expect(queryAllByText(/Retry of/).length).toBe(retryOf.length);
		expect(queryAllByText(/Success retry/).length).toBe(retrySuccessId.length);
	});

	describe('Fix with Assistant', () => {
		const failedExecution = {
			id: 'exec-1',
			workflowId: 'wf-1',
			workflowName: 'Invoice sync',
			status: 'error',
			mode: 'trigger',
			createdAt: new Date('2026-12-01'),
			startedAt: new Date('2026-12-01'),
			stoppedAt: new Date('2026-12-01'),
		} as ExecutionSummaryWithScopes;

		const renderAndOpenMenu = async () => {
			const result = renderComponent({
				props: { executions: [failedExecution], filters: {} as ExecutionFilterType },
			});
			await userEvent.click(result.getByTestId('execution-actions-menu'));
			return result;
		};

		// Without the sharing license, the workflow response has no home project, only the shares.
		const unlicensedWorkflow = async () => ({
			shared: [{ role: 'workflow:owner', project: { id: 'proj-archived' } }],
		});
		const notFound = async () => {
			throw new Error('Not found');
		};

		beforeEach(() => {
			assistantReady.value = true;
			startThread.mockClear();
			showOpenFailed.mockClear();
			track.mockClear();
		});

		it.each([
			[
				'the home project when you are a member of it',
				{ homeProject: { id: 'proj-team' }, sharedWithProjects: [{ id: 'proj-mine' }] },
				notFound,
				['proj-team', 'proj-mine'],
				'proj-team',
			],
			[
				'your project when the workflow is shared with you',
				{ homeProject: { id: 'proj-owner' }, sharedWithProjects: [{ id: 'proj-mine' }] },
				notFound,
				['proj-mine'],
				'proj-mine',
			],
			[
				'the home project when you are not a member of a project of the workflow',
				{ homeProject: { id: 'proj-team' } },
				notFound,
				[],
				'proj-team',
			],
			[
				'the project of a workflow that is not cached',
				undefined,
				unlicensedWorkflow,
				[],
				'proj-archived',
			],
		])(
			'asks the Assistant to fix the execution in %s',
			async (_, cached, fetch, myProjectIds, projectId) => {
				mockedStore(useWorkflowsListStore).getWorkflowById.mockReturnValue(
					cached as IWorkflowDb | undefined,
				);
				getWorkflow.mockImplementation(fetch);
				mockedStore(useProjectsStore).myProjects = myProjectIds.map(
					(id) => ({ id }) as ProjectListItem,
				);
				const { getByTestId } = await renderAndOpenMenu();

				await userEvent.click(getByTestId('execution-fix-with-assistant-dropdown-item'));

				await waitFor(() =>
					expect(startThread).toHaveBeenCalledWith(
						projectId,
						'The execution failed. Look into what went wrong and help me fix it.',
						{ kind: 'prefill', prefillType: 'handoff_execution_error' },
						{
							source: 'executions_list',
							origin: 'internal',
							sourceContext: { workflowId: 'wf-1', executionId: 'exec-1' },
						},
						[{ type: 'workflow', id: 'wf-1', name: 'Invoice sync', executionId: 'exec-1' }],
					),
				);
			},
		);

		it('counts the click and shows an error when the workflow does not load', async () => {
			mockedStore(useWorkflowsListStore).getWorkflowById.mockReturnValue(undefined);
			getWorkflow.mockImplementation(notFound);
			const { getByTestId } = await renderAndOpenMenu();

			await userEvent.click(getByTestId('execution-fix-with-assistant-dropdown-item'));
			await waitAllPromises();

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_FIX_WITH_ASSISTANT,
				{ source: 'executions_list', workflow_id: 'wf-1', execution_id: 'exec-1' },
			);
			expect(showOpenFailed).toHaveBeenCalledTimes(1);
			expect(startThread).not.toHaveBeenCalled();
		});

		it('is not offered when the Assistant is not ready', async () => {
			assistantReady.value = false;
			const { getByTestId, queryByTestId } = await renderAndOpenMenu();

			expect(getByTestId('execution-delete-dropdown-item')).toBeInTheDocument();
			expect(queryByTestId('execution-fix-with-assistant-dropdown-item')).not.toBeInTheDocument();
		});
	});

	describe('Self-healing fixes', () => {
		const execution = (id: string, status: ExecutionSummary['status']) =>
			({
				id,
				workflowId: 'wf-1',
				workflowName: 'Invoice sync',
				status,
				mode: 'trigger',
				createdAt: new Date('2026-12-01'),
				startedAt: new Date('2026-12-01'),
				stoppedAt: new Date('2026-12-01'),
			}) as ExecutionSummaryWithScopes;

		beforeEach(() => {
			clearSelfHealingStatusCache();
			setSelfHealingAvailability();
			track.mockClear();
			push.mockClear();
			vi.mocked(useRouter).mockReturnValue({ push } as unknown as Router);
			getExecutionSelfHealingStatuses.mockReset().mockResolvedValue({
				'exec-fixed': {
					resultId: 'res-1',
					projectId: 'proj-1',
					workflowId: 'wf-1',
					outcome: 'fix_ready',
				},
			});
		});

		afterEach(() => {
			setSelfHealingAvailability({ setting: false });
		});

		it('marks the failed execution that has a fix and opens the fix in the Inbox', async () => {
			const { getAllByTestId, getByTestId } = renderComponent({
				props: {
					executions: [
						execution('exec-fixed', 'error'),
						execution('exec-crashed', 'crashed'),
						execution('exec-ok', 'success'),
					],
					filters: {} as ExecutionFilterType,
				},
			});

			await waitFor(() => expect(getAllByTestId('execution-self-healing-badge')).toHaveLength(1));
			expect(getExecutionSelfHealingStatuses).toHaveBeenCalledWith(expect.anything(), [
				'exec-fixed',
				'exec-crashed',
			]);

			await userEvent.click(getAllByTestId('execution-actions-menu')[0]);
			await userEvent.click(getByTestId('execution-view-fix-dropdown-item'));

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'executions_list_menu',
					action: 'view_fix',
					project_id: 'proj-1',
					workflow_id: 'wf-1',
					execution_id: 'exec-fixed',
					result_id: 'res-1',
				},
			);
			expect(push).toHaveBeenCalledWith({
				name: 'InboxAssistantResult',
				params: { resultId: 'res-1' },
				query: { projectId: 'proj-1', workflowId: 'wf-1' },
			});
		});
	});

	it('should render concurrent executions header if the feature is enabled', async () => {
		settingsStore.concurrency = 5;
		const { getByTestId } = renderComponent({
			props: {
				executions: executionsData[0].results as ExecutionSummaryWithScopes[],
				filters: {} as ExecutionFilterType,
			},
		});

		expect(getByTestId('concurrent-executions-header')).toBeVisible();
	});
});
