import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import NodeDetailsView from '@/features/ndv/shared/views/NodeDetailsView.vue';
import { MANUAL_TRIGGER_NODE_TYPE, SET_NODE_TYPE, STICKY_NODE_TYPE } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';

import { createComponentRenderer } from '@/__tests__/render';
import {
	createTestNode,
	createTestWorkflow,
	defaultNodeDescriptions,
	mockNodeTypeDescription,
} from '@/__tests__/mocks';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { computed, shallowRef } from 'vue';
import { WorkflowDocumentStoreKey, WorkflowIdKey } from '@/app/constants/injectionKeys';
import type { IConnections } from 'n8n-workflow';

vi.mock('vue-router', () => ({
	useRouter: () => ({}),
	useRoute: () => ({ meta: {} }),
	RouterLink: vi.fn(),
}));

const setupStore = (
	nodes: Array<ReturnType<typeof createTestNode>>,
	connections: IConnections = {},
) => {
	const pinia = createTestingPinia({
		stubActions: false,
	});
	setActivePinia(pinia);

	const workflow = createTestWorkflow({
		connections,
		active: true,
		nodes,
	});

	const workflowsStore = useWorkflowsStore();
	const nodeTypesStore = useNodeTypesStore();

	nodeTypesStore.setNodeTypes(defaultNodeDescriptions);
	workflowsStore.setWorkflowId(workflow.id);
	const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));
	workflowDocumentStore.hydrate(workflow);
	workflowDocumentStore.setAllNodeMetadata(
		nodes.reduce((acc, node) => ({ ...acc, [node.name]: { pristine: true } }), {}),
	);

	const workflowDocumentStoreRef = shallowRef(workflowDocumentStore);

	return {
		pinia,
		workflow,
		workflowDocumentStoreRef,
	};
};

describe('NodeDetailsView', () => {
	let pinia: ReturnType<typeof createTestingPinia>;
	let workflowId: string;
	let workflowDocumentStoreRef: ReturnType<typeof setupStore>['workflowDocumentStoreRef'];
	const manualTriggerNode = createTestNode({
		name: 'Manual Trigger',
		type: MANUAL_TRIGGER_NODE_TYPE,
	});
	const setNode = createTestNode({ name: 'Set', type: SET_NODE_TYPE });
	const stickyNode = createTestNode({ name: 'Sticky', type: STICKY_NODE_TYPE });

	const renderComponent = (
		props: {
			readOnly?: boolean;
			activeNodeName?: string | null;
			stubs?: Record<string, unknown>;
		} = {},
	) => {
		const { activeNodeName = null, stubs = {}, ...componentProps } = props;

		const ndvStore = useNDVStore(createWorkflowDocumentId(workflowId));
		if (activeNodeName) {
			ndvStore.setActiveNodeName(activeNodeName, 'other');
		} else {
			ndvStore.unsetActiveNodeName();
		}

		const render = createComponentRenderer(NodeDetailsView, {
			props: {
				...componentProps,
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => workflowId),
					[WorkflowDocumentStoreKey as symbol]: workflowDocumentStoreRef,
				},
				mocks: {
					$route: {
						name: VIEWS.WORKFLOW,
					},
				},
				stubs: {
					InputPanel: { template: '<div data-test-id="input-panel"></div>' },
					OutputPanel: { template: '<div data-test-id="output-panel"></div>' },
					TriggerPanel: {
						template: '<div data-test-id="trigger-panel"></div>',
						emits: ['execute', 'activate'],
					},
					NodeSettings: { template: '<div data-test-id="node-settings"></div>' },
					...stubs,
				},
			},
		});

		return render({ pinia });
	};

	beforeEach(() => {
		HTMLDialogElement.prototype.show = vi.fn();
		HTMLDialogElement.prototype.close = vi.fn();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('rendering', () => {
		beforeEach(() => {
			const store = setupStore([manualTriggerNode, setNode, stickyNode]);
			pinia = store.pinia;
			workflowId = store.workflow.id;
			workflowDocumentStoreRef = store.workflowDocumentStoreRef;
		});

		test('should not render when no node is active', () => {
			const { queryByTestId } = renderComponent({ activeNodeName: null });
			expect(queryByTestId('ndv')).not.toBeInTheDocument();
		});

		test('should not render for sticky nodes', () => {
			const { queryByTestId } = renderComponent({ activeNodeName: 'Sticky' });
			expect(queryByTestId('ndv')).not.toBeInTheDocument();
		});

		test('should render for regular nodes', async () => {
			const { getByTestId } = renderComponent({ activeNodeName: 'Set' });
			await waitFor(() => expect(getByTestId('ndv')).toBeInTheDocument());
		});

		test('should render trigger panel for trigger nodes', async () => {
			const { getByTestId, queryByTestId } = renderComponent({ activeNodeName: 'Manual Trigger' });

			await waitFor(() => {
				expect(getByTestId('ndv')).toBeInTheDocument();
				expect(getByTestId('trigger-panel')).toBeInTheDocument();
				expect(queryByTestId('input-panel')).not.toBeInTheDocument();
			});
		});

		test('should render input panel for non-trigger nodes', async () => {
			const { getByTestId, queryByTestId } = renderComponent({ activeNodeName: 'Set' });

			await waitFor(() => {
				expect(getByTestId('ndv')).toBeInTheDocument();
				expect(getByTestId('input-panel')).toBeInTheDocument();
				expect(queryByTestId('trigger-panel')).not.toBeInTheDocument();
			});
		});
	});

	describe('input node', () => {
		test('should set the input node when a node is already open at mount', async () => {
			const store = setupStore([manualTriggerNode, setNode], {
				'Manual Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
			});
			pinia = store.pinia;
			workflowId = store.workflow.id;
			workflowDocumentStoreRef = store.workflowDocumentStoreRef;

			renderComponent({ activeNodeName: 'Set' });

			const ndvStore = useNDVStore(createWorkflowDocumentId(workflowId));
			await waitFor(() => expect(ndvStore.ndvInputNodeName).toBe('Manual Trigger'));
			expect(ndvStore.isInputParentOfActiveNode).toBe(true);
		});
	});

	describe('keyboard shortcuts', () => {
		beforeEach(() => {
			const store = setupStore([manualTriggerNode, setNode, stickyNode]);
			pinia = store.pinia;
			workflowId = store.workflow.id;
			workflowDocumentStoreRef = store.workflowDocumentStoreRef;
		});

		test('should register keydown listener on mount', async () => {
			const addEventListenerSpy = vi.spyOn(document, 'addEventListener');

			renderComponent({ activeNodeName: 'Manual Trigger' });

			await waitFor(() => {
				expect(addEventListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function), true);
			});

			addEventListenerSpy.mockRestore();
		});

		test('should unregister keydown listener on unmount', async () => {
			const removeEventListenerSpy = vi.spyOn(document, 'removeEventListener');

			const { getByTestId, unmount } = renderComponent({ activeNodeName: 'Manual Trigger' });

			await waitFor(() => expect(getByTestId('ndv')).toBeInTheDocument());

			unmount();

			expect(removeEventListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function), true);
			removeEventListenerSpy.mockRestore();
		});
	});

	describe('lifecycle', () => {
		beforeEach(() => {
			const store = setupStore([manualTriggerNode, setNode, stickyNode]);
			pinia = store.pinia;
			workflowId = store.workflow.id;
			workflowDocumentStoreRef = store.workflowDocumentStoreRef;
		});

		test('should open dialog on mount', async () => {
			const showSpy = vi.spyOn(HTMLDialogElement.prototype, 'show');

			renderComponent({ activeNodeName: 'Manual Trigger' });

			await waitFor(() => {
				expect(showSpy).toHaveBeenCalled();
			});

			showSpy.mockRestore();
		});

		test('should handle dynamic node activation', async () => {
			const { getByTestId, queryByTestId } = renderComponent({ activeNodeName: null });

			// Initially no NDV
			expect(queryByTestId('ndv')).not.toBeInTheDocument();

			// Activate a node
			const ndvStore = useNDVStore(createWorkflowDocumentId(workflowId));
			ndvStore.setActiveNodeName('Set', 'other');

			// NDV should appear
			await waitFor(() => {
				expect(getByTestId('ndv')).toBeInTheDocument();
			});
		});
	});

	describe('user interactions', () => {
		beforeEach(() => {
			const store = setupStore([manualTriggerNode, setNode, stickyNode]);
			pinia = store.pinia;
			workflowId = store.workflow.id;
			workflowDocumentStoreRef = store.workflowDocumentStoreRef;
		});

		test('should close NDV when close button is clicked', async () => {
			const user = userEvent.setup();
			const { getByRole, getByTestId } = renderComponent({ activeNodeName: 'Manual Trigger' });

			await waitFor(() => expect(getByRole('dialog')).toBeInTheDocument());

			const closeButton = getByTestId('ndv-close-button');
			await user.click(closeButton);

			const ndvStore = useNDVStore(createWorkflowDocumentId(workflowId));
			await waitFor(() => {
				expect(ndvStore.activeNodeName).toBeNull();
			});
		});

		test('should close NDV when backdrop is clicked', async () => {
			const user = userEvent.setup();
			const { getByRole, getByTestId } = renderComponent({ activeNodeName: 'Manual Trigger' });

			await waitFor(() => expect(getByRole('dialog')).toBeInTheDocument());

			const backdrop = getByTestId('ndv-backdrop');
			await user.click(backdrop);

			const ndvStore = useNDVStore(createWorkflowDocumentId(workflowId));
			await waitFor(() => {
				expect(ndvStore.activeNodeName).toBeNull();
			});
		});

		test('should emit renameNode when node name is edited', async () => {
			const user = userEvent.setup();
			const { emitted, getByRole, getByTestId } = renderComponent({
				activeNodeName: 'Manual Trigger',
			});

			await waitFor(() => expect(getByRole('dialog')).toBeInTheDocument());

			const editableArea = getByTestId('inline-editable-area');
			await user.click(editableArea);

			const input = getByTestId('inline-edit-input');
			expect(input).toHaveValue('Manual Trigger');

			await user.clear(input);
			await user.type(input, 'Renamed Trigger');
			await user.tab();

			await waitFor(() => {
				expect(emitted().renameNode).toEqual([['Renamed Trigger']]);
			});
		});
	});

	describe('node rename', () => {
		beforeEach(() => {
			const store = setupStore([manualTriggerNode, setNode]);
			pinia = store.pinia;
			workflowId = store.workflow.id;
			workflowDocumentStoreRef = store.workflowDocumentStoreRef;
		});

		test('should not allow renaming a deprecated node', async () => {
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({ name: SET_NODE_TYPE, deprecated: true }),
			]);
			const { getByTestId } = renderComponent({ activeNodeName: 'Set' });

			await waitFor(() => expect(getByTestId('inline-edit-input')).toHaveAttribute('readonly'));
		});

		test('should not allow renaming a node when read-only', async () => {
			const { getByTestId } = renderComponent({ activeNodeName: 'Set', readOnly: true });

			await waitFor(() => expect(getByTestId('inline-edit-input')).toHaveAttribute('readonly'));
		});
	});

	describe('restricted node type', () => {
		const stubs = {
			OutputPanel: {
				props: ['isReadOnly'],
				template: '<div data-test-id="output-panel" :data-read-only="isReadOnly"></div>',
			},
			NodeSettings: {
				emits: ['replaceNode'],
				template:
					'<div data-test-id="node-settings" @click="$emit(\'replaceNode\', \'node-id\')"></div>',
			},
		};

		beforeEach(() => {
			const store = setupStore([manualTriggerNode, setNode]);
			pinia = store.pinia;
			workflowId = store.workflow.id;
			workflowDocumentStoreRef = store.workflowDocumentStoreRef;
			mockRestrictedNodeTypes({ [SET_NODE_TYPE]: 'instance' });
		});

		test('reloads the policies when a node opens', async () => {
			const reload = vi
				.spyOn(useTypeAvailabilityPoliciesStore(), 'reload')
				.mockResolvedValue(undefined);

			const { getByTestId } = renderComponent({ activeNodeName: 'Set', stubs });

			await waitFor(() => expect(getByTestId('ndv')).toBeInTheDocument());
			expect(reload).toHaveBeenCalledTimes(1);
		});

		test('reloads the policies when it switches to a node of another type', async () => {
			const reload = vi
				.spyOn(useTypeAvailabilityPoliciesStore(), 'reload')
				.mockResolvedValue(undefined);
			const { getByTestId } = renderComponent({ activeNodeName: 'Set', stubs });
			await waitFor(() => expect(getByTestId('ndv')).toBeInTheDocument());

			useNDVStore(createWorkflowDocumentId(workflowId)).setActiveNodeName(
				manualTriggerNode.name,
				'other',
			);

			await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
		});

		test('does not replace a policy load that is still in flight', async () => {
			const policiesStore = useTypeAvailabilityPoliciesStore();
			policiesStore.isLoading = true;
			const reload = vi.spyOn(policiesStore, 'reload').mockResolvedValue(undefined);

			const { getByTestId } = renderComponent({ activeNodeName: 'Set', stubs });

			await waitFor(() => expect(getByTestId('ndv')).toBeInTheDocument());
			expect(reload).not.toHaveBeenCalled();
		});

		test('makes the output panel read-only', async () => {
			const { getByTestId } = renderComponent({ activeNodeName: 'Set', stubs });

			await waitFor(() =>
				expect(getByTestId('output-panel')).toHaveAttribute('data-read-only', 'true'),
			);
		});

		test('closes and re-emits the replace request', async () => {
			const { getByTestId, emitted } = renderComponent({ activeNodeName: 'Set', stubs });

			await waitFor(() => expect(getByTestId('ndv')).toBeInTheDocument());
			await userEvent.click(getByTestId('node-settings'));

			await waitFor(() => {
				expect(emitted('replaceNode')).toEqual([['node-id']]);
				expect(useNDVStore(createWorkflowDocumentId(workflowId)).activeNodeName).toBeNull();
			});
		});
	});
});
