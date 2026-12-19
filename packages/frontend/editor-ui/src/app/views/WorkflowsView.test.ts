import { onTestFinished } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, waitAllPromises } from '@/__tests__/utils';
import * as usersApi from '@n8n/rest-api-client/api/users';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { DEFAULT_WORKFLOW_PAGE_SIZE } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { WorkflowListResource } from '@/Interface';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useFoldersStore } from '@/features/core/folders/folders.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useInsightsStore } from '@n8n/frontend-module-insights';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { promotionEventBus } from '@n8n/frontend-module-promotions';
import { foldersEventBus } from '@/features/core/folders/folders.eventBus';
import { useTagsStore } from '@/features/shared/tags/tags.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import WorkflowsView from '@/app/views/WorkflowsView.vue';
import { STORES } from '@n8n/stores';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { createRouter, createWebHistory } from 'vue-router';
import { useReadyToRunStore } from '@/features/workflows/readyToRun/stores/readyToRun.store';
import { useEmptyStateDetection } from '@/features/workflows/readyToRun/composables/useEmptyStateDetection';
import { useAgentListStore } from '@/features/agents/agentList.store';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { getWorkflowSelfHealingStatuses } from '@/features/shared/selfHealing/selfHealing.api';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';
import { clearSelfHealingStatusCache } from '@/features/shared/selfHealing/useSelfHealingStatus';

vi.mock('@/features/shared/selfHealing/selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses: vi.fn(),
}));

vi.mock('@/features/collaboration/projects/projects.api');
vi.mock('@n8n/rest-api-client/api/users');
vi.mock('@/features/integrations/sourceControl.ee/sourceControl.api');
vi.mock('@/app/composables/useGlobalEntityCreation', () => ({
	useGlobalEntityCreation: () => ({
		menu: [],
	}),
}));
vi.mock('@/features/collaboration/projects/composables/useProjectPages', () => ({
	useProjectPages: vi.fn().mockReturnValue({
		isOverviewSubPage: false,
		isSharedSubPage: false,
	}),
}));
vi.mock('@/experiments/utils', async (importOriginal) => {
	const actual = await importOriginal<object>();

	return {
		...actual,
		isExtraTemplateLinksExperimentEnabled: vi.fn(() => true),
	};
});
const mockTrack = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(() => ({
		track: mockTrack,
	})),
}));

const mockShowError = vi.fn();
const mockShowMessage = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mockShowError, showMessage: mockShowMessage }),
}));

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{
			path: '/:projectId?',
			component: { template: '<div></div>' },
		},
		{
			path: '/home/workflows',
			name: VIEWS.WORKFLOWS,
			component: { template: '<div></div>' },
		},
		{
			path: '/shared/workflows',
			name: VIEWS.SHARED_WORKFLOWS,
			component: { template: '<div></div>' },
		},
		{
			path: '/:projectId?/folders/:folderId',
			name: VIEWS.PROJECTS_FOLDERS,
			component: { template: '<div></div>' },
		},
		{
			path: '/workflow',
			name: VIEWS.NEW_WORKFLOW,
			component: { template: '<div></div>' },
		},
		{
			path: '/templates',
			name: VIEWS.TEMPLATES,
			component: { template: '<div></div>' },
		},
	],
});

vi.mock('@n8n/rest-api-client/api/usage', () => ({
	getLicense: vi.fn(),
}));

let pinia: ReturnType<typeof createTestingPinia>;
let foldersStore: ReturnType<typeof mockedStore<typeof useFoldersStore>>;
let workflowsListStore: ReturnType<typeof mockedStore<typeof useWorkflowsListStore>>;
let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
let projectPages: ReturnType<typeof useProjectPages>;

/**
 * The view fetches ranges of rows. Most tests give the rows as pages, so the range stub answers
 * from the page stub, with the counts that the test sets on the store.
 */
function answerRangesFromPages(
	store: ReturnType<typeof mockedStore<typeof useWorkflowsListStore>>,
) {
	store.fetchWorkflowsRange.mockImplementation(async (projectId, range, ...rest) => ({
		data: await store.fetchWorkflowsPage(
			projectId,
			Math.floor(range.skip / range.take) + 1,
			range.take,
			...rest,
		),
		count: store.totalWorkflowCount,
		executionBlockedCounts: store.executionBlockedCounts,
	}));
}

const renderComponent = createComponentRenderer(WorkflowsView, {
	global: {
		plugins: [router],
	},
});

const initialState = {
	[STORES.SETTINGS]: {
		settings: {
			enterprise: { sharing: false, projects: { team: { limit: 5 } } },
			folders: { enabled: false },
		},
	},
};

describe('WorkflowsView', () => {
	beforeEach(async () => {
		await router.push('/');
		await router.isReady();
		pinia = createTestingPinia({ initialState });
		foldersStore = mockedStore(useFoldersStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		answerRangesFromPages(workflowsListStore);
		settingsStore = mockedStore(useSettingsStore);

		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
		workflowsListStore.fetchActiveWorkflows.mockResolvedValue([]);

		foldersStore.totalWorkflowCount = 0;
		foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(0);

		// Mock getSimplifiedLayoutVisibility to return false so ResourcesListLayout is used
		const readyToRunStore = mockedStore(useReadyToRunStore);
		vi.spyOn(readyToRunStore, 'getSimplifiedLayoutVisibility').mockReturnValue(false);

		projectPages = useProjectPages();
	});

	describe('should show empty state', () => {
		it('for non setup user', async () => {
			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			const emptyState = getByTestId('empty-resources-list');
			expect(within(emptyState).getByText('Create your first automation')).toBeVisible();
			expect(within(emptyState).getByRole('button', { name: 'Create workflow' })).toBeVisible();
		});

		it('should render empty state card regardless of user name', async () => {
			const userStore = mockedStore(useUsersStore);
			userStore.currentUser = { firstName: 'John' } as IUser;

			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			const emptyState = getByTestId('empty-resources-list');
			expect(within(emptyState).getByText('Create your first automation')).toBeVisible();
		});

		it('with the archived hint when all workflows are archived', async () => {
			foldersStore.totalWorkflowCount = 3;
			foldersStore.workflowsCountLoaded = true;
			foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(3);

			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('show-archived-link')).toBeVisible();
			const emptyState = getByTestId('empty-resources-list');
			expect(within(emptyState).getByText('Create your first automation')).toBeVisible();
		});

		it('without the archived hint while the list is still loading', async () => {
			foldersStore.totalWorkflowCount = 3;
			foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(3);
			// The stored count is known, but the rows are still on their way.
			workflowsListStore.fetchWorkflowsPage.mockReturnValue(new Promise(() => {}));

			const { queryByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('show-archived-link')).not.toBeInTheDocument();
			expect(queryByTestId('empty-resources-list')).not.toBeInTheDocument();
		});

		describe('when onboardingExperiment -> False', () => {
			it('for readOnlyEnvironment', async () => {
				const sourceControl = mockedStore(useSourceControlStore);
				sourceControl.preferences.branchReadOnly = true;

				const { getByTestId } = renderComponent({ pinia });
				await waitAllPromises();

				const button = within(getByTestId('empty-resources-list')).getByRole('button', {
					name: 'Create workflow',
				});
				expect(button).toBeDisabled();
				sourceControl.preferences.branchReadOnly = false;
			});

			it('for noPermission', async () => {
				const { getByTestId } = renderComponent({ pinia });
				await waitAllPromises();

				const button = within(getByTestId('empty-resources-list')).getByRole('button', {
					name: 'Create workflow',
				});
				expect(button).toBeDisabled();
			});

			it('does not repeat generic prompt in fallback empty state', async () => {
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = { scopes: ['workflow:create'] } as Project;

				const { getAllByText } = renderComponent({ pinia });
				await waitAllPromises();

				expect(getAllByText('Create your first automation')).toHaveLength(1);
			});

			it('for user with create scope', async () => {
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = { scopes: ['workflow:create'] } as Project;

				const { getByTestId } = renderComponent({ pinia });
				await waitAllPromises();
				expect(
					within(getByTestId('empty-resources-list')).getByText('Create your first automation'),
				).toBeInTheDocument();
			});
		});
	});

	it.each([
		{ page: 'Overview', routeName: VIEWS.WORKFLOWS, shared: false },
		{ page: 'Shared with you', routeName: VIEWS.SHARED_WORKFLOWS, shared: true },
	])(
		'loads workflows without folders and shows the correct header on $page',
		async ({ routeName, shared }) => {
			const { useProjectPages: useActualProjectPages } = await vi.importActual<
				typeof import('@/features/collaboration/projects/composables/useProjectPages')
			>('@/features/collaboration/projects/composables/useProjectPages');

			await router.push({ name: routeName });
			settingsStore.isFoldersFeatureEnabled = true;
			const insightsStore = mockedStore(useInsightsStore);
			insightsStore.isSummaryEnabled = true;
			// The summary hides itself when it has no data and does not load.
			insightsStore.weeklySummary.isLoading = true;
			onTestFinished(async () => {
				await router.replace('/');
			});

			await vi.mocked(useProjectPages).withImplementation(useActualProjectPages, async () => {
				const { queryByTestId } = renderComponent({ pinia });
				await waitAllPromises();

				if (shared) {
					expect(queryByTestId('insights-summary-tabs')).not.toBeInTheDocument();
				} else {
					expect(queryByTestId('insights-summary-tabs')).toBeVisible();
				}
				expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
					undefined,
					expect.any(Number),
					expect.any(Number),
					expect.any(String),
					expect.any(Object),
					false,
					shared,
				);
				expect(foldersStore.fetchTotalWorkflowsAndFoldersCount).toHaveBeenCalledWith(
					undefined,
					undefined,
					shared,
				);
			});
		},
	);

	describe('filters', () => {
		it('should set tag filter based on query parameters and not filter by parent folder', async () => {
			await router.replace({ query: { tags: 'test-tag' } });

			const TEST_TAG = { id: 'test-tag', name: 'tag' };

			const tagStore = mockedStore(useTagsStore);
			tagStore.allTags = [TEST_TAG];
			tagStore.tagsById = {
				'test-tag': TEST_TAG,
			};
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({
					tags: [TEST_TAG.name],
					isArchived: false,
					parentFolderId: undefined,
				}),
				false, // No folders if tag filter is set
				expect.any(Boolean),
			);
		});

		it('should scope search to current folder when inside a folder', async () => {
			await router.replace({ path: '/project-1/folders/folder-1', query: { search: 'test' } });

			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({
					query: 'test',
					parentFolderId: 'folder-1',
				}),
				expect.any(Boolean),
				expect.any(Boolean),
			);
		});

		it('should set search filter based on query parameters', async () => {
			await router.replace({ query: { search: 'one' } });

			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({
					query: 'one',
					isArchived: false,
				}),
				expect.any(Boolean),
				expect.any(Boolean),
			);
		});

		it('should set active status filter based on query parameters', async () => {
			await router.replace({ query: { status: 'true' } });

			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({
					active: true,
					isArchived: false,
				}),
				false, // No folders if active filter is set
				expect.any(Boolean),
			);
		});

		it('should set deactivated status filter based on query parameters', async () => {
			await router.replace({ query: { status: 'false' } });

			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({
					active: false,
					isArchived: false,
				}),
				false,
				expect.any(Boolean),
			);
		});

		it('should unset isArchived filter based on query parameters', async () => {
			await router.replace({ query: { showArchived: 'true' } });

			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({
					isArchived: undefined,
				}),
				false, // No folders if active filter is set
				expect.any(Boolean),
			);
		});

		it('should reset filters', async () => {
			await router.replace({ query: { status: 'true' } });

			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);

			const { queryByTestId, getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('workflows-filter-reset')).toBeInTheDocument();
			// Should show the filter count
			expect(getByTestId('resources-list-filters-count')).toHaveTextContent('1');

			// Reset filters
			await userEvent.click(getByTestId('workflows-filter-reset'));
			// Should hide the filter count
			expect(queryByTestId('resources-list-filters-count')).not.toBeInTheDocument();
		});

		it('should remove incomplete properties', async () => {
			await router.replace({ query: { tags: '' } });
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
			renderComponent({ pinia });
			await waitAllPromises();
			await waitFor(() => expect(router.currentRoute.value.query).toStrictEqual({}));
		});

		it('should remove invalid tags', async () => {
			await router.replace({ query: { tags: 'non-existing-tag' } });
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
			const tagStore = mockedStore(useTagsStore);
			tagStore.allTags = [{ id: 'test-tag', name: 'tag' }];
			renderComponent({ pinia });
			await waitAllPromises();
			await waitFor(() => expect(router.currentRoute.value.query).toStrictEqual({}));
		});

		describe("won't execute", () => {
			beforeEach(() => {
				mockedStore(useTypeAvailabilityPoliciesStore).isEnabled = true;
				settingsStore.isFoldersFeatureEnabled = true;
				workflowsListStore.totalWorkflowCount = 8;
			});

			it('should send the causes from the URL and search across all folders', async () => {
				await router.replace({ query: { executionBlockedBy: 'restrictedNode' } });

				renderComponent({ pinia });
				await waitAllPromises();

				expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
					expect.any(String),
					expect.any(Number),
					expect.any(Number),
					expect.any(String),
					expect.objectContaining({
						executionBlockedBy: ['restrictedNode'],
						parentFolderId: undefined,
					}),
					false,
					expect.any(Boolean),
				);
			});

			it('should scope the filter to the current folder when inside a folder', async () => {
				await router.replace({
					path: '/project-1/folders/folder-1',
					query: { executionBlockedBy: 'restrictedNode' },
				});

				renderComponent({ pinia });
				await waitAllPromises();

				expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
					expect.any(String),
					expect.any(Number),
					expect.any(Number),
					expect.any(String),
					expect.objectContaining({
						executionBlockedBy: ['restrictedNode'],
						parentFolderId: 'folder-1',
					}),
					false,
					expect.any(Boolean),
				);
			});

			it('should drop unknown causes from the URL', async () => {
				await router.replace({ query: { executionBlockedBy: 'restrictedNode,unknown' } });

				renderComponent({ pinia });
				await waitAllPromises();

				await waitFor(() =>
					expect(router.currentRoute.value.query).toStrictEqual({
						executionBlockedBy: 'restrictedNode',
					}),
				);
				expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
					expect.any(String),
					expect.any(Number),
					expect.any(Number),
					expect.any(String),
					expect.objectContaining({ executionBlockedBy: ['restrictedNode'] }),
					false,
					expect.any(Boolean),
				);
			});

			it('should ignore the filter when the policies module is off', async () => {
				mockedStore(useTypeAvailabilityPoliciesStore).isEnabled = false;
				await router.replace({ query: { executionBlockedBy: 'restrictedNode' } });

				const { queryByTestId } = renderComponent({ pinia });
				await waitAllPromises();

				await waitFor(() => expect(router.currentRoute.value.query).toStrictEqual({}));
				expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledWith(
					expect.any(String),
					expect.any(Number),
					expect.any(Number),
					expect.any(String),
					expect.objectContaining({ executionBlockedBy: undefined }),
					expect.any(Boolean),
					expect.any(Boolean),
				);
				expect(queryByTestId('wont-execute-callout')).not.toBeInTheDocument();
			});

			it('should name in the callout only the causes that the list contains', async () => {
				await router.replace({
					query: { executionBlockedBy: 'restrictedNode,restrictedCredential,missingCredential' },
				});
				workflowsListStore.executionBlockedCounts = {
					restrictedNode: 0,
					restrictedCredential: 0,
					missingCredential: 8,
				};

				const { getByTestId } = renderComponent({ pinia });
				await waitAllPromises();

				expect(getByTestId('wont-execute-callout')).toHaveTextContent(
					"8 workflows won't execute: missing credential",
				);
			});

			it('should keep the causes of the latest fetch when an older fetch ends last', async () => {
				const query = { executionBlockedBy: 'restrictedNode,missingCredential' };
				await router.replace({ path: '/project-1/folders/folder-1', query });
				let endOlderFetch = () => {};
				workflowsListStore.fetchWorkflowsPage.mockImplementationOnce(
					async () =>
						await new Promise((resolve) => {
							endOlderFetch = () => {
								workflowsListStore.executionBlockedCounts = {
									restrictedNode: 8,
									missingCredential: 0,
								};
								resolve([]);
							};
						}),
				);
				workflowsListStore.fetchWorkflowsPage.mockImplementationOnce(async () => {
					workflowsListStore.executionBlockedCounts = {
						restrictedNode: 0,
						missingCredential: 8,
					};
					return [];
				});

				const { getByTestId } = renderComponent({ pinia });
				await waitAllPromises();
				// A folder change fetches the list while the first fetch still runs.
				await router.replace({ path: '/project-1/folders/folder-2', query });
				await waitFor(() => expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalledTimes(2));
				await waitAllPromises();
				endOlderFetch();
				await waitAllPromises();

				expect(getByTestId('wont-execute-callout')).toHaveTextContent(
					"8 workflows won't execute: missing credential",
				);
			});

			it('should keep the "may be hidden" tip hidden while the filtered list reloads', async () => {
				await router.replace({ query: { executionBlockedBy: 'restrictedNode' } });
				const { getByTestId, queryByTestId } = renderComponent({ pinia });
				await waitAllPromises();
				expect(getByTestId('resources-list-filters-applied-info')).not.toBeVisible();

				workflowsListStore.fetchWorkflowsPage.mockImplementationOnce(
					async () => await new Promise(() => {}),
				);
				promotionEventBus.emit('applied', { projectId: 'project-1' });
				await waitAllPromises();

				expect(queryByTestId('wont-execute-callout')).not.toBeInTheDocument();
				expect(getByTestId('resources-list-filters-applied-info')).not.toBeVisible();
			});

			it('should show the count in the callout and clear the filter from it', async () => {
				await router.replace({ query: { executionBlockedBy: 'restrictedNode' } });

				const { getByTestId, queryByTestId } = renderComponent({ pinia });
				await waitAllPromises();

				expect(getByTestId('wont-execute-callout')).toHaveTextContent(
					"8 workflows won't execute: restricted node",
				);

				mockTrack.mockClear();
				await userEvent.click(getByTestId('wont-execute-callout-clear'));
				await waitAllPromises();

				expect(router.currentRoute.value.query).toStrictEqual({});
				expect(queryByTestId('wont-execute-callout')).not.toBeInTheDocument();
				expect(mockTrack).toHaveBeenCalledWith(
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_CHANGED_WILL_NOT_EXECUTE_FILTER,
					{ selected_causes: [] },
				);
			});

			it('should not show the callout when no workflow matches', async () => {
				workflowsListStore.totalWorkflowCount = 0;
				await router.replace({ query: { executionBlockedBy: 'restrictedNode' } });

				const { queryByTestId } = renderComponent({ pinia });
				await waitAllPromises();

				expect(queryByTestId('wont-execute-callout')).not.toBeInTheDocument();
			});
		});

		it('should not replace the route when the query does not change', async () => {
			await router.replace({ query: { search: 'one' } });
			const replaceSpy = vi.spyOn(router, 'replace');
			renderComponent({ pinia });
			await waitAllPromises();

			expect(replaceSpy).not.toHaveBeenCalled();
			replaceSpy.mockRestore();
		});

		it('should not replace the route when the route changes while tags load', async () => {
			await router.replace({ query: { tags: 'non-existing-tag' } });
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
			const tagStore = mockedStore(useTagsStore);
			tagStore.fetchAll.mockImplementation(async () => {
				await router.push({ query: { search: 'new' } });
				return [];
			});
			const replaceSpy = vi.spyOn(router, 'replace');
			renderComponent({ pinia });
			await waitAllPromises();

			expect(replaceSpy).not.toHaveBeenCalled();
			expect(router.currentRoute.value.query).toStrictEqual({ search: 'new' });
			replaceSpy.mockRestore();
		});

		it('should show archived only hint', async () => {
			foldersStore.totalWorkflowCount = 1;
			foldersStore.workflowsCountLoaded = true;
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			const showArchivedLink = getByTestId('show-archived-link');
			expect(showArchivedLink).toBeInTheDocument();

			await userEvent.click(showArchivedLink);
			expect(router.currentRoute.value.query).toStrictEqual({ showArchived: 'true' });
		});
	});

	describe('source control', () => {
		beforeEach(async () => {
			pinia = createTestingPinia({ initialState, stubActions: false });
			foldersStore = mockedStore(useFoldersStore);
			foldersStore.totalWorkflowCount = 0;
			foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(0);
			workflowsListStore = mockedStore(useWorkflowsListStore);
			answerRangesFromPages(workflowsListStore);

			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
			workflowsListStore.fetchActiveWorkflows.mockResolvedValue([]);
		});
		it('should reinitialize on source control pullWorkfolder', async () => {
			vi.spyOn(usersApi, 'getUsers').mockResolvedValue({
				count: 0,
				items: [],
			});

			const sourceControl = useSourceControlStore();

			renderComponent({ pinia });
			await waitAllPromises();

			await sourceControl.pullWorkfolder(true, 'none');
		});
	});

	describe('promotions', () => {
		it('should reload the list after a package was applied', async () => {
			renderComponent({ pinia });
			await waitAllPromises();
			const fetches = workflowsListStore.fetchWorkflowsPage.mock.calls.length;

			promotionEventBus.emit('applied', { projectId: 'project-1' });

			await waitFor(() =>
				expect(workflowsListStore.fetchWorkflowsPage.mock.calls.length).toBeGreaterThan(fetches),
			);
		});
	});
});

describe('Folders', () => {
	beforeEach(async () => {
		await router.push('/');
		await router.isReady();
		pinia = createTestingPinia({ initialState });
		foldersStore = mockedStore(useFoldersStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		answerRangesFromPages(workflowsListStore);
		settingsStore = mockedStore(useSettingsStore);

		settingsStore.isFoldersFeatureEnabled = true;
		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
		workflowsListStore.fetchActiveWorkflows.mockResolvedValue([]);
		foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(0);
		projectPages = useProjectPages();
	});

	const TEST_WORKFLOW_RESOURCE: WorkflowListResource = {
		resource: 'workflow',
		id: '1',
		name: 'Workflow 1',
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		active: true,
		activeVersionId: 'v1',
		isArchived: false,
		versionId: '1',
		homeProject: {
			id: '1',
			name: 'Project 1',
			icon: null,
			type: 'team',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		},
	};
	const TEST_FOLDER_RESOURCE: WorkflowListResource = {
		resource: 'folder',
		id: '2',
		name: 'Folder 2',
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		workflowCount: 1,
		subFolderCount: 0,
		homeProject: {
			id: '1',
			name: 'Project 1',
			icon: null,
			type: 'team',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		},
	};

	it('should render workflow and folder cards', async () => {
		const resolveSpy = vi.spyOn(router, 'resolve').mockReturnValue({
			href: '/projects/1/folders/1',
		} as ReturnType<typeof router.resolve>);
		try {
			foldersStore.totalWorkflowCount = 2;
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([
				TEST_WORKFLOW_RESOURCE,
				TEST_FOLDER_RESOURCE,
			]);
			workflowsListStore.fetchActiveWorkflows.mockResolvedValue([]);
			const { getByTestId } = renderComponent({
				pinia,
			});
			await waitAllPromises();
			expect(getByTestId('resources-list-wrapper')).toBeInTheDocument();
			expect(getByTestId('resources-list-wrapper').querySelectorAll('.listItem')).toHaveLength(2);
			expect(getByTestId('workflow-card-name')).toHaveTextContent(TEST_WORKFLOW_RESOURCE.name);
			expect(getByTestId('folder-card-name')).toHaveTextContent(TEST_FOLDER_RESOURCE.name);
		} finally {
			resolveSpy.mockRestore();
		}
	});

	it('should append the next batch when the list asks for more rows', async () => {
		foldersStore.totalWorkflowCount = 3;
		const NEXT_WORKFLOW: WorkflowListResource = { ...TEST_WORKFLOW_RESOURCE, id: '3' };
		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([TEST_WORKFLOW_RESOURCE]);
		workflowsListStore.totalWorkflowCount = 3;
		const { getByTestId } = renderComponent({
			pinia,
			global: {
				stubs: {
					ResourcesListLayout: {
						props: ['resources', 'initialize'],
						emits: ['load-more'],
						// The real layout starts the first fetch when it mounts
						mounted() {
							void (this as unknown as { initialize: () => Promise<void> }).initialize();
						},
						template: `<div>
							<span data-test-id="resource-ids">{{ resources.map((r) => r.id).join(',') }}</span>
							<button data-test-id="load-more" @click="$emit('load-more')" />
						</div>`,
					},
				},
			},
		});
		await waitAllPromises();
		expect(getByTestId('resource-ids')).toHaveTextContent('1');

		// The batch repeats a loaded row, which moved between batches
		workflowsListStore.fetchWorkflowsRange.mockResolvedValue({
			count: 3,
			data: [TEST_WORKFLOW_RESOURCE, TEST_FOLDER_RESOURCE, NEXT_WORKFLOW],
		});
		await userEvent.click(getByTestId('load-more'));
		await waitAllPromises();

		// The batch starts after the one loaded row
		expect(workflowsListStore.fetchWorkflowsRange.mock.calls.at(-1)?.[1]).toEqual({
			skip: 1,
			take: DEFAULT_WORKFLOW_PAGE_SIZE,
		});
		expect(getByTestId('resource-ids')).toHaveTextContent(/^1,2,3$/);
	});

	it('keeps the count of the current list when a replaced load-more answers last', async () => {
		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([TEST_WORKFLOW_RESOURCE]);
		workflowsListStore.totalWorkflowCount = 60;
		const { getByTestId } = renderComponent({
			pinia,
			global: {
				stubs: {
					ResourcesListLayout: {
						props: ['resources', 'initialize', 'totalItems'],
						emits: ['load-more'],
						mounted() {
							void (this as unknown as { initialize: () => Promise<void> }).initialize();
						},
						template: `<div>
							<span data-test-id="total">{{ totalItems }}</span>
							<button data-test-id="load-more" @click="$emit('load-more')" />
							<button data-test-id="refresh" @click="initialize()" />
						</div>`,
					},
				},
			},
		});
		await waitAllPromises();

		let answerLoadMore!: (value: { data: WorkflowListResource[]; count: number }) => void;
		workflowsListStore.fetchWorkflowsRange.mockImplementationOnce(
			async () => await new Promise((resolve) => (answerLoadMore = resolve)),
		);
		await userEvent.click(getByTestId('load-more'));

		// The list changes, for example to another project, before the batch answers.
		workflowsListStore.totalWorkflowCount = 5;
		await userEvent.click(getByTestId('refresh'));
		await waitAllPromises();
		expect(getByTestId('total')).toHaveTextContent(/^5$/);

		answerLoadMore({ data: [], count: 60 });
		await waitAllPromises();
		expect(getByTestId('total')).toHaveTextContent(/^5$/);
	});

	it('should refresh every loaded batch in ranges the server accepts', async () => {
		const workflow = (id: number): WorkflowListResource => ({
			...TEST_WORKFLOW_RESOURCE,
			id: `${id}`,
		});
		const workflows = (from: number, to: number) =>
			Array.from({ length: to - from + 1 }, (_, i) => workflow(from + i));
		foldersStore.totalWorkflowCount = 200;
		workflowsListStore.fetchWorkflowsRange.mockImplementation(async (_projectId, range) => ({
			count: 200,
			data: workflows(range.skip + 1, range.skip + range.take),
		}));
		const { getByTestId } = renderComponent({
			pinia,
			global: {
				stubs: {
					ResourcesListLayout: {
						props: ['resources', 'initialize'],
						emits: ['load-more'],
						mounted() {
							void (this as unknown as { initialize: () => Promise<void> }).initialize();
						},
						template: `<div>
							<span data-test-id="resource-count">{{ resources.length }}</span>
							<button data-test-id="load-more" @click="$emit('load-more')" />
							<button data-test-id="refresh" @click="initialize()" />
						</div>`,
					},
				},
			},
		});
		await waitAllPromises();
		await userEvent.click(getByTestId('load-more'));
		await waitAllPromises();
		await userEvent.click(getByTestId('load-more'));
		await waitAllPromises();
		expect(getByTestId('resource-count')).toHaveTextContent(/^150$/);
		workflowsListStore.fetchWorkflowsRange.mockClear();

		await userEvent.click(getByTestId('refresh'));
		await waitAllPromises();

		// The workflows endpoint takes at most 100 rows a request.
		expect(workflowsListStore.fetchWorkflowsRange.mock.calls.map((call) => call[1])).toEqual([
			{ skip: 0, take: 100 },
			{ skip: 100, take: 50 },
		]);
		expect(getByTestId('resource-count')).toHaveTextContent(/^150$/);
	});

	it('should not show the folder path at the project root', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.currentProject = {
			id: '1',
			name: 'Project 1',
			type: 'team',
			scopes: ['folder:create'],
		} as Project;

		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([TEST_WORKFLOW_RESOURCE]);
		const { queryByTestId } = renderComponent({
			pinia,
		});
		await waitAllPromises();

		expect(queryByTestId('main-breadcrumbs')).not.toBeInTheDocument();
	});

	it('should keep the folder name in edit mode after the breadcrumb rename action', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.currentProject = {
			id: '1',
			name: 'Project 1',
			type: 'team',
			scopes: ['folder:update'],
		} as Project;
		foldersStore.breadcrumbsCache = { f1: { id: 'f1', name: 'Folder 1' } };
		await router.push('/1/folders/f1');

		const { getByTestId, queryByTestId, unmount } = renderComponent({ pinia });
		await waitAllPromises();

		await userEvent.click(getByTestId('project-header-actions'));
		await userEvent.click(getByTestId('action-rename'));

		await waitFor(() => expect(queryByTestId('action-rename')).not.toBeInTheDocument());
		expect(getByTestId('inline-edit-input')).toHaveFocus();
		unmount();
	});

	it('refreshes the current project after a folder is created', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.currentProject = {
			id: 'project-1',
			name: 'Project 1',
			icon: null,
			type: 'team',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			relations: [],
			rolesManaged: false,
			scopes: [],
		} as Project;

		const { unmount } = renderComponent({ pinia });
		await waitAllPromises();
		workflowsListStore.fetchWorkflowsPage.mockClear();
		foldersStore.fetchTotalWorkflowsAndFoldersCount.mockClear();

		foldersEventBus.emit('folder-created', { projectId: 'project-1' });

		await waitFor(() => {
			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenCalled();
			expect(foldersStore.fetchTotalWorkflowsAndFoldersCount).toHaveBeenCalled();
		});
		unmount();
	});

	it('does not refresh when a folder is created in another project', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.currentProject = {
			id: 'project-1',
			name: 'Project 1',
			icon: null,
			type: 'team',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			relations: [],
			rolesManaged: false,
			scopes: [],
		} as Project;

		const { unmount } = renderComponent({ pinia });
		await waitAllPromises();
		workflowsListStore.fetchWorkflowsPage.mockClear();
		foldersStore.fetchTotalWorkflowsAndFoldersCount.mockClear();

		foldersEventBus.emit('folder-created', { projectId: 'project-2' });
		await nextTick();

		expect(workflowsListStore.fetchWorkflowsPage).not.toHaveBeenCalled();
		expect(foldersStore.fetchTotalWorkflowsAndFoldersCount).not.toHaveBeenCalled();
		unmount();
	});

	describe('entering a folder from search results', () => {
		// Named routes like the real app, so the route-name watchers fire on
		// project-root -> folder navigation.
		const namedRouter = createRouter({
			history: createWebHistory(),
			routes: [
				{
					path: '/projects/:projectId/workflows',
					name: VIEWS.PROJECTS_WORKFLOWS,
					component: { template: '<div></div>' },
				},
				{
					path: '/projects/:projectId/folders/:folderId/workflows',
					name: VIEWS.PROJECTS_FOLDERS,
					component: { template: '<div></div>' },
				},
			],
		});

		const renderWithNamedRoutes = createComponentRenderer(WorkflowsView, {
			global: {
				plugins: [namedRouter],
			},
		});

		it('should clear the search when opening a folder from search results', async () => {
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			foldersStore.totalWorkflowCount = 4;

			await namedRouter.push({
				name: VIEWS.PROJECTS_WORKFLOWS,
				params: { projectId: 'project-1' },
				query: { search: 'candi' },
			});
			await namedRouter.isReady();

			const { getByTestId, unmount } = renderWithNamedRoutes({ pinia });
			await waitAllPromises();

			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenLastCalledWith(
				'project-1',
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({ query: 'candi' }),
				expect.any(Boolean),
				expect.any(Boolean),
			);

			workflowsListStore.fetchWorkflowsPage.mockClear();

			// FolderCard builds the folder URL from the current route query,
			// so the search term is carried into the folder route.
			await namedRouter.push({
				name: VIEWS.PROJECTS_FOLDERS,
				params: { projectId: 'project-1', folderId: 'folder-1' },
				query: { search: 'candi' },
			});
			await waitAllPromises();
			await waitAllPromises();

			expect(namedRouter.currentRoute.value.query.search).toBeUndefined();
			// The folder contents must load unfiltered
			expect(workflowsListStore.fetchWorkflowsPage).toHaveBeenLastCalledWith(
				'project-1',
				expect.any(Number),
				expect.any(Number),
				expect.any(String),
				expect.objectContaining({ query: undefined, parentFolderId: 'folder-1' }),
				expect.any(Boolean),
				expect.any(Boolean),
			);
			const searchEl = getByTestId('resources-list-search');
			const searchInput =
				searchEl instanceof HTMLInputElement ? searchEl : searchEl.querySelector('input');
			expect(searchInput).toHaveValue('');
			unmount();
		});
	});

	describe('self-healing batch status loading', () => {
		beforeEach(() => {
			clearSelfHealingStatusCache();
			vi.mocked(getWorkflowSelfHealingStatuses).mockReset().mockResolvedValue({});
		});

		afterEach(() => {
			clearSelfHealingStatusCache();
			setSelfHealingAvailability({ setting: false });
		});

		it('fetches self-healing status in a single batch call for workflows only and renders card indicators', async () => {
			setSelfHealingAvailability();
			const secondWorkflow: WorkflowListResource = {
				...TEST_WORKFLOW_RESOURCE,
				id: '3',
				name: 'Workflow 3',
			};
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([
				TEST_WORKFLOW_RESOURCE,
				TEST_FOLDER_RESOURCE,
				secondWorkflow,
			]);
			vi.mocked(getWorkflowSelfHealingStatuses).mockResolvedValue({
				'1': { covered: true, configurationId: 4, openFixCount: 0, latestOpenFix: null },
				'3': {
					covered: true,
					configurationId: 4,
					openFixCount: 2,
					latestOpenFix: { resultId: 'res-3', projectId: 'project-1', workflowId: '3' },
				},
			});

			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			expect(getWorkflowSelfHealingStatuses).toHaveBeenCalledTimes(1);
			expect(getWorkflowSelfHealingStatuses).toHaveBeenCalledWith(expect.anything(), ['1', '3']);
			expect(getByTestId('workflow-card-self-healing-shield')).toBeVisible();
			const fixLink = getByTestId('workflow-card-self-healing-fixes');
			expect(fixLink.tagName).toBe('A');
			expect(fixLink).toHaveTextContent('2 fixes to review');
		});

		it('fetches self-healing status when the Cloud PostHog flag turns on after workflows load', async () => {
			const posthogStore = mockedStore(usePostHog);
			posthogStore.isFeatureEnabled.mockImplementation(
				(flag) => posthogStore.overrides[flag]?.value === true,
			);
			setSelfHealingAvailability({ cloudManaged: true, flag: false });
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([TEST_WORKFLOW_RESOURCE]);
			vi.mocked(getWorkflowSelfHealingStatuses).mockResolvedValue({
				'1': { covered: true, configurationId: 4, openFixCount: 0, latestOpenFix: null },
			});

			const { getByTestId, queryByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			expect(getWorkflowSelfHealingStatuses).not.toHaveBeenCalled();
			expect(queryByTestId('workflow-card-self-healing-shield')).not.toBeInTheDocument();

			setSelfHealingAvailability({ cloudManaged: true, flag: true });
			await nextTick();
			await waitAllPromises();

			expect(getWorkflowSelfHealingStatuses).toHaveBeenCalledTimes(1);
			expect(getWorkflowSelfHealingStatuses).toHaveBeenCalledWith(expect.anything(), ['1']);
			expect(getByTestId('workflow-card-self-healing-shield')).toBeVisible();
		});

		it.each([
			['self-healing setting is off', () => setSelfHealingAvailability({ setting: false })],
			[
				'the instance is self-hosted Enterprise',
				() => setSelfHealingAvailability({ cloudManaged: false, plan: 'Enterprise' }),
			],
		])('does not fetch self-healing status when %s', async (_, setup) => {
			setup();
			workflowsListStore.fetchWorkflowsPage.mockResolvedValue([TEST_WORKFLOW_RESOURCE]);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(getWorkflowSelfHealingStatuses).not.toHaveBeenCalled();
		});
	});
});

describe('Simplified Layout', () => {
	beforeEach(async () => {
		localStorage.clear();
		await router.push('/');
		await router.isReady();
		pinia = createTestingPinia({ initialState });
		foldersStore = mockedStore(useFoldersStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		answerRangesFromPages(workflowsListStore);

		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
		workflowsListStore.fetchActiveWorkflows.mockResolvedValue([]);
		foldersStore.totalWorkflowCount = 0;
		foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(0);
	});

	it('should render EmptyStateLayout when simplified layout is enabled', async () => {
		const readyToRunStore = mockedStore(useReadyToRunStore);
		const projectsStore = mockedStore(useProjectsStore);

		vi.spyOn(readyToRunStore, 'getSimplifiedLayoutVisibility').mockReturnValue(true);
		projectsStore.currentProject = { scopes: ['workflow:create'] } as Project;

		const { queryByTestId } = renderComponent({ pinia });
		await waitAllPromises();

		// ResourcesListLayout should NOT be rendered when simplified layout is enabled
		expect(queryByTestId('resources-list-wrapper')).not.toBeInTheDocument();
	});

	it('should navigate to new workflow when Create workflow card is clicked', async () => {
		const readyToRunStore = mockedStore(useReadyToRunStore);
		const projectsStore = mockedStore(useProjectsStore);

		vi.spyOn(readyToRunStore, 'getSimplifiedLayoutVisibility').mockReturnValue(true);
		projectsStore.currentProject = { scopes: ['workflow:create'] } as Project;

		const { getByTestId } = renderComponent({ pinia });
		await waitAllPromises();

		const createWorkflowCard = getByTestId('new-workflow-card');
		expect(createWorkflowCard).toBeInTheDocument();

		await userEvent.click(createWorkflowCard);

		expect(router.currentRoute.value.name).toBe(VIEWS.NEW_WORKFLOW);
	});

	it('should render ResourcesListLayout when simplified layout is disabled', async () => {
		const readyToRunStore = mockedStore(useReadyToRunStore);
		vi.spyOn(readyToRunStore, 'getSimplifiedLayoutVisibility').mockReturnValue(false);

		const { queryByTestId } = renderComponent({ pinia });
		await waitAllPromises();

		expect(queryByTestId('empty-resources-list')).toBeInTheDocument();
	});

	it('fetches credentials for empty-state detection when there are no workflows', async () => {
		const credentialsStore = mockedStore(useCredentialsStore);
		projectPages = useProjectPages();
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
		foldersStore.totalWorkflowCount = 0;

		renderComponent({ pinia });
		await waitAllPromises();

		expect(credentialsStore.fetchAllCredentials).toHaveBeenCalled();
	});

	it('shows a toast when empty-state resource fetches fail', async () => {
		const credentialsStore = mockedStore(useCredentialsStore);
		projectPages = useProjectPages();
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
		foldersStore.totalWorkflowCount = 0;
		credentialsStore.fetchAllCredentials = vi.fn().mockRejectedValue(new Error('Network error'));

		renderComponent({ pinia });
		await waitAllPromises();

		expect(mockShowError).toHaveBeenCalled();
	});

	it('skips the empty-state resource fetches when stores already show workflows exist', async () => {
		const credentialsStore = mockedStore(useCredentialsStore);
		projectPages = useProjectPages();
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
		foldersStore.totalWorkflowCount = 5;

		renderComponent({ pinia });
		await waitAllPromises();

		expect(credentialsStore.fetchAllCredentials).not.toHaveBeenCalled();
	});

	it('should call getSimplifiedLayoutVisibility with route and loading state', async () => {
		const readyToRunStore = mockedStore(useReadyToRunStore);
		const getSimplifiedLayoutVisibility = vi
			.spyOn(readyToRunStore, 'getSimplifiedLayoutVisibility')
			.mockReturnValue(false);

		renderComponent({ pinia });
		await waitAllPromises();

		// Should be called with route and loading boolean
		expect(getSimplifiedLayoutVisibility).toHaveBeenCalled();
		const callArgs = getSimplifiedLayoutVisibility.mock.calls[0];
		expect(callArgs[0]).toBeDefined(); // route
	});

	it('should pass route and loading state reactively to getSimplifiedLayoutVisibility', async () => {
		const readyToRunStore = mockedStore(useReadyToRunStore);
		const getSimplifiedLayoutVisibility = vi
			.spyOn(readyToRunStore, 'getSimplifiedLayoutVisibility')
			.mockReturnValue(false);

		renderComponent({ pinia });
		await waitAllPromises();

		const initialCallCount = getSimplifiedLayoutVisibility.mock.calls.length;
		expect(initialCallCount).toBeGreaterThan(0);

		// The computed should be called with the current route and loading state
		const lastCall = getSimplifiedLayoutVisibility.mock.calls[initialCallCount - 1];
		expect(lastCall[0]).toHaveProperty('params'); // route object
	});
});

describe('onboarding loading state', () => {
	beforeEach(async () => {
		localStorage.clear();
		await router.push('/');
		await router.isReady();
		pinia = createTestingPinia({ initialState });
		foldersStore = mockedStore(useFoldersStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		answerRangesFromPages(workflowsListStore);

		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
		workflowsListStore.fetchActiveWorkflows.mockResolvedValue([]);
		foldersStore.totalWorkflowCount = 0;
		foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(0);

		const readyToRunStore = mockedStore(useReadyToRunStore);
		vi.spyOn(readyToRunStore, 'getSimplifiedLayoutVisibility').mockReturnValue(false);

		projectPages = useProjectPages();
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
	});

	it('shows neutral loading instead of list chrome on overview while instance content is unknown', async () => {
		const { getByTestId, queryByTestId } = renderComponent({ pinia });

		expect(getByTestId('workflows-onboarding-loading')).toBeInTheDocument();
		expect(queryByTestId('add-resource-buttons')).not.toBeInTheDocument();

		await waitAllPromises();
	});

	it('keeps list chrome during load when stores already show instance content', async () => {
		foldersStore.totalWorkflowCount = 5;
		const { getByTestId, queryByTestId } = renderComponent({ pinia });

		expect(queryByTestId('workflows-onboarding-loading')).not.toBeInTheDocument();
		expect(getByTestId('add-resource-buttons')).toBeInTheDocument();

		await waitAllPromises();
	});

	it('re-arms the deferred loading state when navigating between surfaces', async () => {
		const { getByTestId, queryByTestId } = renderComponent({ pinia });
		await waitAllPromises();
		expect(queryByTestId('workflows-onboarding-loading')).not.toBeInTheDocument();

		await router.push('/some-project');
		await nextTick();

		expect(getByTestId('workflows-onboarding-loading')).toBeInTheDocument();

		await waitAllPromises();
		expect(queryByTestId('workflows-onboarding-loading')).not.toBeInTheDocument();
	});

	describe('agent content', () => {
		const renderOverview = createComponentRenderer(
			defineComponent({
				setup() {
					const { isTrulyEmpty } = useEmptyStateDetection();
					mockedStore(useReadyToRunStore).getSimplifiedLayoutVisibility.mockImplementation(
						isTrulyEmpty,
					);
					return () => h(WorkflowsView);
				},
			}),
			{ global: { plugins: [router] } },
		);

		beforeEach(() => {
			foldersStore.workflowsCountLoaded = true;
			mockedStore(useSettingsStore).isAgentsEnabled = true;
		});

		it.each([0, 2])('waits for the agent count %i before selecting the layout', async (count) => {
			const agentListStore = mockedStore(useAgentListStore);
			let resolveCount!: () => void;
			agentListStore.fetchTotalCount.mockReturnValue(
				new Promise<void>((resolve) => {
					resolveCount = resolve;
				}),
			);
			const { getByTestId, queryByTestId } = renderOverview({ pinia });

			await waitFor(() => expect(agentListStore.fetchTotalCount).toHaveBeenCalledOnce());
			expect(getByTestId('workflows-onboarding-loading')).toBeInTheDocument();

			agentListStore.totalCount = count;
			resolveCount();
			await waitAllPromises();

			expect(queryByTestId('workflows-onboarding-loading')).not.toBeInTheDocument();
			if (count > 0) {
				expect(getByTestId('add-resource-buttons')).toBeInTheDocument();
				expect(queryByTestId('new-workflow-card')).not.toBeInTheDocument();
			} else {
				expect(queryByTestId('add-resource-buttons')).not.toBeInTheDocument();
			}
		});

		it('does not fetch agents when the feature is disabled', async () => {
			mockedStore(useSettingsStore).isAgentsEnabled = false;
			const agentListStore = mockedStore(useAgentListStore);
			const { queryByTestId } = renderOverview({ pinia });
			await waitAllPromises();

			expect(agentListStore.fetchTotalCount).not.toHaveBeenCalled();
			expect(queryByTestId('add-resource-buttons')).not.toBeInTheDocument();
		});

		it('refreshes known agents when returning to the overview without workflows', async () => {
			const agentListStore = mockedStore(useAgentListStore);
			agentListStore.totalCount = 2;
			agentListStore.fetchTotalCount.mockImplementation(async () => {
				agentListStore.totalCount = 0;
			});
			const { getByTestId, queryByTestId } = renderOverview({ pinia });

			expect(getByTestId('add-resource-buttons')).toBeInTheDocument();
			await waitAllPromises();

			expect(agentListStore.fetchTotalCount).toHaveBeenCalledOnce();
			expect(queryByTestId('add-resource-buttons')).not.toBeInTheDocument();
		});

		it('keeps the overview available when the agent count request fails', async () => {
			const error = new Error('Request failed');
			mockedStore(useAgentListStore).fetchTotalCount.mockRejectedValueOnce(error);
			const { getByTestId } = renderOverview({ pinia });
			await waitAllPromises();

			expect(mockShowError).toHaveBeenCalledWith(error, expect.any(String));
			expect(getByTestId('add-resource-buttons')).toBeInTheDocument();
		});
	});
});

describe('project MCP access action', () => {
	const TEAM_PROJECT = {
		id: '1',
		name: 'Project 1',
		type: 'team',
		scopes: ['workflow:update'],
	} as unknown as Project;

	beforeEach(async () => {
		pinia = createTestingPinia({ initialState });
		workflowsListStore = mockedStore(useWorkflowsListStore);
		answerRangesFromPages(workflowsListStore);
		foldersStore = mockedStore(useFoldersStore);
		settingsStore = mockedStore(useSettingsStore);
		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([]);
		workflowsListStore.fetchActiveWorkflows.mockResolvedValue([]);
		foldersStore.fetchTotalWorkflowsAndFoldersCount.mockResolvedValue(0);
		settingsStore.isModuleActive.mockImplementation((name: string) => name === 'mcp');
		mockedStore(useProjectsStore).currentProject = TEAM_PROJECT;
	});

	it('shows the MCP access action in the project header at the project root', async () => {
		await router.push('/1');
		const { getByTestId } = renderComponent({ pinia });
		await waitAllPromises();

		expect(getByTestId('project-header-actions')).toBeInTheDocument();
	});

	it('holds the folder actions in the page header inside a folder', async () => {
		settingsStore.isFoldersFeatureEnabled = true;
		foldersStore.breadcrumbsCache = {
			'1': { id: '1', name: 'Parent' },
			'2': { id: '2', name: 'Folder 2', parentFolder: '1' },
		};
		await router.push('/1/folders/2');
		const { getByTestId, queryByTestId } = renderComponent({ pinia });
		await waitAllPromises();

		// The header path replaces the breadcrumbs above the list.
		expect(queryByTestId('main-breadcrumbs')).not.toBeInTheDocument();
		expect(getByTestId('folder-header-path-page')).toHaveTextContent('Workflows');
		expect(getByTestId('folder-header-path-parent')).toHaveTextContent('Parent');

		await userEvent.click(getByTestId('project-header-actions'));
		expect(await screen.findByTestId('action-manageMcpAccess')).toBeInTheDocument();
		expect(screen.getByTestId('action-rename')).toBeInTheDocument();
		expect(screen.getByTestId('action-move')).toBeInTheDocument();
	});
});
