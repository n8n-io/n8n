import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { createTestingPinia } from '@pinia/testing';
import MainHeader from '@/app/components/MainHeader/MainHeader.vue';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { STORES } from '@n8n/stores';
import { VIEWS } from '@n8n/frontend-constants/views';
import { MAIN_HEADER_TABS } from '@/app/constants';
import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import type { ExecutionSummary } from 'n8n-workflow';
import { fireEvent } from '@testing-library/vue';
import { WorkflowIdKey, WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { computed, nextTick, shallowRef } from 'vue';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';

vi.mock('@n8n/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/permissions')>()),
	getResourcePermissions: vi.fn(() => ({
		workflow: {
			update: true,
			execute: true,
		},
	})),
}));

const { route, push } = await vi.hoisted(async () => {
	const { reactive } = await import('vue');
	return {
		route: reactive({
			name: undefined as string | undefined,
			params: { workflowId: 'test' } as Record<string, string>,
			query: {},
			meta: {
				nodeView: true,
			},
		}),
		push: vi.fn(),
	};
});

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: vi.fn(() => route),
	useRouter: vi.fn().mockReturnValue({
		push,
		replace: vi.fn(),
		resolve: vi.fn(),
		currentRoute: {
			value: {
				params: { workflowId: 'test' },
				query: {},
			},
		},
	}),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn().mockReturnValue({
		isConnected: true,
		addEventListener: vi.fn().mockReturnValue(() => {}),
	}),
}));

vi.mock('@n8n/composables/useToast', () => {
	const showError = vi.fn();
	const showMessage = vi.fn();
	const showToast = vi.fn();
	return {
		useToast: () => ({
			showError,
			showMessage,
			showToast,
		}),
	};
});

const initialState = {
	[STORES.SETTINGS]: {
		settings: {
			enterprise: {},
		},
	},
};

const pinia = createTestingPinia({ initialState, stubActions: false });
const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId('1'));

const renderComponent = createComponentRenderer(MainHeader, {
	pinia,
	global: {
		stubs: {
			WorkflowDetails: {
				props: [
					'id',
					'tags',
					'name',
					'currentFolder',
					'isArchived',
					'description',
					'showExecutionsMenu',
				],
				template:
					'<div data-test-id="workflow-details-stub"><span v-if="showExecutionsMenu" data-test-id="workflow-executions-menu-stub" /></div>',
			},
			TabBar: {
				template: `<button data-test-id="executions-tab-stub" @click="$emit('update:model-value', '${MAIN_HEADER_TABS.EXECUTIONS}', $event)" />`,
			},
		},
		provide: {
			[WorkflowIdKey as symbol]: computed(() => 'test-workflow-id'),
			[WorkflowDocumentStoreKey as symbol]: shallowRef(workflowDocumentStore),
		},
	},
});

describe('MainHeader', () => {
	let workflowsStore: MockedStore<typeof useWorkflowsStore>;
	let sourceControlStore: MockedStore<typeof useSourceControlStore>;
	let collaborationStore: MockedStore<typeof useCollaborationStore>;
	let settingsStore: MockedStore<typeof useSettingsStore>;

	beforeEach(() => {
		workflowsStore = mockedStore(useWorkflowsStore);
		sourceControlStore = mockedStore(useSourceControlStore);
		collaborationStore = mockedStore(useCollaborationStore);
		settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings.canvasOnly = false;

		workflowsStore.setWorkflowId('1');
		workflowDocumentStore.hydrate({
			id: '1',
			name: 'Test Workflow',
			active: false,
			activeVersionId: null,
			activeVersion: null,
			versionId: 'version-1',
			scopes: ['workflow:read', 'workflow:update'],
			isArchived: false,
			createdAt: Date.now(),
			updatedAt: Date.now(),
			nodes: [],
			connections: {},
			tags: [],
			meta: {},
		});

		workflowDocumentStore.setName('Test Workflow');

		sourceControlStore.preferences.branchReadOnly = false;
		vi.spyOn(collaborationStore, 'shouldBeReadOnly', 'get').mockReturnValue(false);
	});

	it('should render WorkflowDetails component', () => {
		const { getByTestId } = renderComponent();

		const workflowDetails = getByTestId('workflow-details-stub');
		expect(workflowDetails).toBeInTheDocument();
	});

	it('does not show the executions menu by default', () => {
		const { queryByTestId } = renderComponent();

		expect(queryByTestId('workflow-executions-menu-stub')).not.toBeInTheDocument();
	});

	it('shows the executions menu with show-executions-menu', () => {
		const { getByTestId } = renderComponent({ props: { showExecutionsMenu: true } });

		expect(getByTestId('workflow-executions-menu-stub')).toBeInTheDocument();
	});

	// Especially important because WorkflowHeaderDraftPublishActions.vue child component of MainHeader
	// registers keyboard shortcuts like Cmd+S for saving, Cmd+U for unpublish and Cmd+P for publish.
	it('should not mount WorkflowDetails when canvas-only mode is on', () => {
		settingsStore.settings.canvasOnly = true;

		const { queryByTestId } = renderComponent();

		expect(queryByTestId('workflow-details-stub')).not.toBeInTheDocument();
	});

	// Regression: the header renders before the workflow document store is set
	// (e.g. the blank-canvas boot window). It must not throw when no NDV store is
	// available — it uses injectNDVStoreIfProvided() and guards the access.
	// (WorkflowDetails is `v-if="workflowName"`, so it is absent with no workflow;
	// the point is that rendering the header does not throw.)
	it('renders without throwing when no workflow document is loaded', () => {
		expect(() =>
			renderComponent({
				global: {
					provide: {
						[WorkflowDocumentStoreKey as symbol]: shallowRef(null),
					},
				},
			}),
		).not.toThrow();
	});

	describe('Executions tab', () => {
		const currentWorkflowId = 'test-workflow-id';
		const otherWorkflowId = 'other-workflow-id';

		const createExecution = (id: string, workflowId: string): ExecutionSummary => ({
			id,
			workflowId,
			mode: 'manual',
			status: 'success',
			createdAt: new Date(),
			startedAt: new Date(),
		});

		const navigateTo = async (name: string, params: Record<string, string>) => {
			route.name = name;
			route.params = params;
			await nextTick();
		};

		const clickExecutionsTab = async (getByTestId: (id: string) => HTMLElement) => {
			await fireEvent.click(getByTestId('executions-tab-stub'));
		};

		beforeEach(() => {
			push.mockClear();
			route.name = VIEWS.WORKFLOW;
			route.params = { workflowId: currentWorkflowId };
			useExecutionsStore().activeExecution = null;
		});

		it('opens the execution home of the current workflow when the active execution belongs to another workflow', async () => {
			useExecutionsStore().activeExecution = createExecution('execution-a', otherWorkflowId);
			const { getByTestId } = renderComponent();

			await clickExecutionsTab(getByTestId);

			expect(push).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_HOME,
				params: { workflowId: currentWorkflowId },
				query: {},
			});
		});

		it('does not return to an execution of the previous workflow after a workflow switch', async () => {
			const { getByTestId } = renderComponent();

			await navigateTo(VIEWS.EXECUTION_PREVIEW, {
				workflowId: otherWorkflowId,
				executionId: 'execution-a',
			});
			await navigateTo(VIEWS.WORKFLOW, { workflowId: otherWorkflowId });
			await navigateTo(VIEWS.WORKFLOW, { workflowId: currentWorkflowId });

			await clickExecutionsTab(getByTestId);

			expect(push).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_HOME,
				params: { workflowId: currentWorkflowId },
				query: {},
			});
		});

		it('returns to the active execution when it belongs to the current workflow', async () => {
			useExecutionsStore().activeExecution = createExecution('execution-b', currentWorkflowId);
			const { getByTestId } = renderComponent();

			await clickExecutionsTab(getByTestId);

			expect(push).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: currentWorkflowId, executionId: 'execution-b' },
				query: {},
			});
		});

		it('returns to the last previewed execution of the current workflow from the editor', async () => {
			const { getByTestId } = renderComponent();

			await navigateTo(VIEWS.EXECUTION_PREVIEW, {
				workflowId: currentWorkflowId,
				executionId: 'execution-b',
			});
			await navigateTo(VIEWS.WORKFLOW, { workflowId: currentWorkflowId });

			await clickExecutionsTab(getByTestId);

			expect(push).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: currentWorkflowId, executionId: 'execution-b' },
				query: {},
			});
		});
	});
});
