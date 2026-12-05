import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import WorkflowLayout from './WorkflowLayout.vue';
import { computed, nextTick, ref, shallowRef, type Ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { useLogsStore } from '@/app/stores/logs.store';
import { LOCAL_STORAGE_LOGS_PANEL_OPEN } from '@/app/constants';

vi.mock('vue-router', async (importOriginal) => {
	const actual = (await importOriginal()) as object;
	return {
		...actual,
		useRoute: () => ({
			params: { workflowId: 'test-workflow-id' },
			query: {},
			meta: {},
			name: 'workflow',
		}),
		useRouter: () => ({
			replace: vi.fn(),
			push: vi.fn(),
		}),
	};
});

vi.mock('@/app/composables/useLayoutProps', () => ({
	useLayoutProps: vi.fn(() => ({
		layoutProps: computed(() => ({ logs: false })),
	})),
}));

vi.mock('@/features/ai/assistant/assistant.store', () => ({
	useAssistantStore: vi.fn(() => ({
		isFloatingButtonShown: false,
	})),
}));

vi.mock('@/app/composables/useWorkflowInitialization', () => ({
	useWorkflowInitialization: vi.fn(() => ({
		isLoading: ref(false),
		workflowId: computed(() => 'test-workflow-id'),
		currentWorkflowDocumentStore: shallowRef({ documentId: 'test-doc-id' }),
		isTemplateRoute: computed(() => false),
		isOnboardingRoute: computed(() => false),
		isDebugRoute: computed(() => false),
		initializeData: vi.fn().mockResolvedValue(undefined),
		initializeWorkflow: vi.fn().mockResolvedValue(undefined),
		handleDebugModeRoute: vi.fn().mockResolvedValue(undefined),
		cleanup: vi.fn(),
		failedTypeLoads: ref({ nodeTypes: false, credentialTypes: false }),
		retryTypeLoads: vi.fn().mockResolvedValue(true),
	})),
}));

vi.mock('@/app/composables/usePostMessageHandler', () => ({
	usePostMessageHandler: vi.fn(() => ({
		setup: vi.fn(),
		cleanup: vi.fn(),
	})),
}));

const mockPushConnect = vi.fn();
const mockPushDisconnect = vi.fn();
vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn(() => ({
		pushConnect: mockPushConnect,
		pushDisconnect: mockPushDisconnect,
	})),
}));

const defaultStubs = {
	AppHeader: {
		template: '<div data-test-id="app-header">App Header</div>',
	},
	AppSidebar: {
		template: '<div data-test-id="app-sidebar">App Sidebar</div>',
	},
	LogsPanel: {
		template: '<div data-test-id="logs-panel">Logs Panel</div>',
	},
	AskAssistantFloatingButton: {
		template: '<div data-test-id="ask-assistant-button">Ask Assistant</div>',
	},
	CanvasChatOverlay: {
		template: '<div data-test-id="canvas-chat-overlay" />',
	},
	AppChatPanel: {
		template: '<div data-test-id="app-chat-panel">Chat Panel</div>',
	},
	LoadingView: {
		template: '<div data-test-id="loading-view">Loading...</div>',
	},
	RouterView: {
		template: '<div>Workflow Content</div>',
	},
	Suspense: {
		template: '<div><slot /></div>',
	},
};

const renderComponent = createComponentRenderer(WorkflowLayout, {
	global: {
		stubs: defaultStubs,
	},
});

describe('WorkflowLayout', () => {
	beforeEach(() => {
		localStorage.clear();
		createTestingPinia();
		vi.clearAllMocks();
	});

	it('should render the layout without throwing', () => {
		expect(() => renderComponent()).not.toThrow();
	});

	it('should render the main content area', () => {
		const { container } = renderComponent();
		const mainElement = container.querySelector('main#content');
		expect(mainElement).toBeInTheDocument();
	});

	it('should render app grid container from BaseLayout', () => {
		const { container } = renderComponent();
		const gridElement = container.querySelector('.app-grid');
		expect(gridElement).toBeInTheDocument();
	});

	it('should render RouterView content when not loading', () => {
		const { getByText } = renderComponent();
		expect(getByText('Workflow Content')).toBeInTheDocument();
	});

	it('should render AppHeader in header slot', () => {
		const { getByTestId, container } = renderComponent();
		expect(getByTestId('app-header')).toBeInTheDocument();
		const headerElement = container.querySelector('header#header');
		expect(headerElement).toBeInTheDocument();
	});

	it('should render AppSidebar in sidebar slot', () => {
		const { getByTestId, container } = renderComponent();
		expect(getByTestId('app-sidebar')).toBeInTheDocument();
		const sidebarElement = container.querySelector('aside#sidebar');
		expect(sidebarElement).toBeInTheDocument();
	});

	it('should not render LogsPanel when layoutProps.logs is false', () => {
		const { queryByTestId } = renderComponent();
		expect(queryByTestId('logs-panel')).not.toBeInTheDocument();
	});

	it('should render LogsPanel when layoutProps.logs is true', async () => {
		const { useLayoutProps } = await import('@/app/composables/useLayoutProps');
		vi.mocked(useLayoutProps).mockReturnValue({
			layoutProps: computed(() => ({ logs: true })),
		});

		const { getByTestId } = renderComponent();
		expect(getByTestId('logs-panel')).toBeInTheDocument();
	});

	it('should render all header, sidebar and content together', () => {
		const { getByText, getByTestId } = renderComponent();
		expect(getByTestId('app-header')).toBeInTheDocument();
		expect(getByTestId('app-sidebar')).toBeInTheDocument();
		expect(getByText('Workflow Content')).toBeInTheDocument();
	});

	it('should wrap AppHeader in Suspense', () => {
		const { getByTestId } = renderComponent();
		const appHeader = getByTestId('app-header');
		expect(appHeader).toBeInTheDocument();
		expect(appHeader.textContent).toBe('App Header');
	});

	it('should wrap AppSidebar in Suspense', () => {
		const { getByTestId } = renderComponent();
		const appSidebar = getByTestId('app-sidebar');
		expect(appSidebar).toBeInTheDocument();
		expect(appSidebar.textContent).toBe('App Sidebar');
	});

	it('should render complete workflow layout structure', () => {
		const { container, getByText, getByTestId } = renderComponent();
		expect(container.querySelector('.app-grid')).toBeInTheDocument();
		expect(container.querySelector('header#header')).toBeInTheDocument();
		expect(container.querySelector('aside#sidebar')).toBeInTheDocument();
		expect(container.querySelector('main#content')).toBeInTheDocument();
		expect(getByTestId('app-header')).toBeInTheDocument();
		expect(getByTestId('app-sidebar')).toBeInTheDocument();
		expect(getByText('Workflow Content')).toBeInTheDocument();
	});

	it('should restore the logs panel open state from localStorage and persist changes', async () => {
		localStorage.setItem(LOCAL_STORAGE_LOGS_PANEL_OPEN, 'true');
		createTestingPinia({ stubActions: false });

		renderComponent();
		const logsStore = useLogsStore();
		expect(logsStore.isOpen).toBe(true);

		logsStore.toggleOpen(false);
		await nextTick();
		expect(localStorage.getItem(LOCAL_STORAGE_LOGS_PANEL_OPEN)).toBe('false');
	});

	it('should call pushConnect on mount', () => {
		renderComponent();
		expect(mockPushConnect).toHaveBeenCalledOnce();
	});

	it('should call pushDisconnect on unmount', () => {
		const { unmount } = renderComponent();
		unmount();
		expect(mockPushDisconnect).toHaveBeenCalledOnce();
	});

	it('should show LoadingView instead of RouterView while the document store is not yet available', async () => {
		// During a workflow load/switch the provided document store is briefly null (disposed
		// before the new one is created). NodeView must not mount in that window, or its strict
		// injectNDVStore() reads throw and the canvas renders zero nodes.
		const { useWorkflowInitialization } = await import(
			'@/app/composables/useWorkflowInitialization'
		);
		const state = useWorkflowInitialization();
		state.currentWorkflowDocumentStore.value = null;
		vi.mocked(useWorkflowInitialization).mockReturnValueOnce(state);

		const { getByTestId, queryByText } = renderComponent();

		expect(getByTestId('loading-view')).toBeInTheDocument();
		expect(queryByText('Workflow Content')).not.toBeInTheDocument();
	});

	it('should show LoadingView while loading even with a document store present', async () => {
		const { useWorkflowInitialization } = await import(
			'@/app/composables/useWorkflowInitialization'
		);
		const state = useWorkflowInitialization();
		state.isLoading.value = true;
		vi.mocked(useWorkflowInitialization).mockReturnValueOnce(state);

		const { getByTestId, queryByText } = renderComponent();

		expect(getByTestId('loading-view')).toBeInTheDocument();
		expect(queryByText('Workflow Content')).not.toBeInTheDocument();
	});

	it('should render RouterView on the onboarding route even when the document store is null', async () => {
		// The onboarding route renders a redirect-only view whose onMounted performs the
		// redirect and never provides a document store. The store gate must not block it,
		// or the redirect never fires and the page deadlocks on LoadingView.
		const { useWorkflowInitialization } = await import(
			'@/app/composables/useWorkflowInitialization'
		);
		const state = useWorkflowInitialization();
		state.currentWorkflowDocumentStore.value = null;
		vi.mocked(useWorkflowInitialization).mockReturnValueOnce({
			...state,
			isOnboardingRoute: computed(() => true),
		});

		const { queryByTestId, getByText } = renderComponent();

		expect(queryByTestId('loading-view')).not.toBeInTheDocument();
		expect(getByText('Workflow Content')).toBeInTheDocument();
	});

	describe('type load failure', () => {
		type Failed = { nodeTypes: boolean; credentialTypes: boolean };

		async function setup(
			overrides: {
				isOnboardingRoute?: boolean;
				initializeData?: (failed: Ref<Failed>) => Promise<void>;
			} = {},
		) {
			const { useWorkflowInitialization } = await import(
				'@/app/composables/useWorkflowInitialization'
			);
			const state = useWorkflowInitialization();
			const failed = ref<Failed>({ nodeTypes: false, credentialTypes: false });
			const workflowId = ref('test-workflow-id');
			// Like the real composable: initializeData reports the failure.
			vi.mocked(state.initializeData).mockImplementation(
				overrides.initializeData
					? async () => await overrides.initializeData?.(failed)
					: async () => {
							failed.value = { nodeTypes: true, credentialTypes: false };
						},
			);
			vi.mocked(useWorkflowInitialization).mockReturnValueOnce({
				...state,
				workflowId: computed(() => workflowId.value),
				isOnboardingRoute: computed(() => overrides.isOnboardingRoute ?? false),
				failedTypeLoads: computed(() => failed.value),
			});

			const rendered = renderComponent();
			await flushPromises();
			return { ...rendered, state, failed, workflowId, useWorkflowInitialization };
		}

		it('shows the error state in place of the workflow, and does not open it', async () => {
			const { getByTestId, queryByText, queryByTestId, state, useWorkflowInitialization } =
				await setup();

			expect(useWorkflowInitialization).toHaveBeenCalledWith({ showTypesLoadErrorInPlace: true });
			expect(getByTestId('types-load-error')).toBeInTheDocument();
			expect(queryByTestId('loading-view')).not.toBeInTheDocument();
			expect(queryByText('Workflow Content')).not.toBeInTheDocument();
			expect(state.initializeWorkflow).not.toHaveBeenCalled();
		});

		it('shows no error state on the onboarding route, and opens the workflow', async () => {
			const { queryByTestId, state } = await setup({ isOnboardingRoute: true });

			expect(queryByTestId('types-load-error')).not.toBeInTheDocument();
			expect(state.initializeWorkflow).toHaveBeenCalledOnce();
		});

		it('opens the workflow once after a successful retry', async () => {
			const { getByTestId, queryByTestId, state, failed } = await setup();
			vi.mocked(state.retryTypeLoads).mockImplementation(async () => {
				failed.value = { nodeTypes: false, credentialTypes: false };
				return true;
			});

			await userEvent.click(getByTestId('types-load-error-retry'));
			await flushPromises();

			expect(state.retryTypeLoads).toHaveBeenCalledOnce();
			expect(queryByTestId('types-load-error')).not.toBeInTheDocument();
			expect(state.initializeWorkflow).toHaveBeenCalledOnce();
			expect(state.initializeWorkflow).toHaveBeenCalledWith(true);
		});

		it('keeps the error state after a failed retry', async () => {
			const { getByTestId, state } = await setup();
			vi.mocked(state.retryTypeLoads).mockResolvedValue(false);

			await userEvent.click(getByTestId('types-load-error-retry'));
			await flushPromises();

			expect(state.retryTypeLoads).toHaveBeenCalledOnce();
			expect(getByTestId('types-load-error')).toBeInTheDocument();
			expect(state.initializeWorkflow).not.toHaveBeenCalled();
		});

		it('opens the workflow once when the failure clears before the startup loads end', async () => {
			const { promise: dataLoaded, resolve: endDataLoad } = Promise.withResolvers<void>();
			const { queryByTestId, state, failed } = await setup({
				initializeData: async (failedLoads) => {
					failedLoads.value = { nodeTypes: false, credentialTypes: true };
					await dataLoaded;
				},
			});

			failed.value = { nodeTypes: false, credentialTypes: false };
			await flushPromises();
			endDataLoad();
			await flushPromises();

			expect(queryByTestId('types-load-error')).not.toBeInTheDocument();
			expect(state.initializeWorkflow).toHaveBeenCalledOnce();
		});

		it('does not open another workflow while the error state shows', async () => {
			const { getByTestId, state, workflowId } = await setup();

			workflowId.value = 'other-workflow-id';
			await flushPromises();

			expect(getByTestId('types-load-error')).toBeInTheDocument();
			expect(state.initializeWorkflow).not.toHaveBeenCalled();
		});

		it('opens the workflow once when the types arrive without a retry', async () => {
			const { queryByTestId, state, failed } = await setup();

			failed.value = { nodeTypes: false, credentialTypes: false };
			await flushPromises();

			expect(queryByTestId('types-load-error')).not.toBeInTheDocument();
			expect(state.retryTypeLoads).not.toHaveBeenCalled();
			expect(state.initializeWorkflow).toHaveBeenCalledOnce();
			expect(state.initializeWorkflow).toHaveBeenCalledWith(true);
		});
	});
});
