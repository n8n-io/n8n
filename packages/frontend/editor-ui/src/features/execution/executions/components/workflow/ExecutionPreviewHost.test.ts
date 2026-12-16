import {
	defineComponent,
	h,
	inject,
	onBeforeUnmount,
	ref,
	shallowRef,
	type Ref,
	type ShallowRef,
} from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { waitFor } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { createComponentRenderer } from '@/__tests__/render';
import {
	EditorEnabledFeaturesKey,
	WorkflowDocumentStoreKey,
	WorkflowIdKey,
} from '@/app/constants/injectionKeys';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import {
	canvasEventBus,
	injectCanvasEventBus,
	type CanvasEventBus,
} from '@/features/workflows/canvas/canvas.eventBus';
import ExecutionPreviewHost from './ExecutionPreviewHost.vue';

const {
	mockDocumentStore,
	mockLoad,
	mockShowExecutionErrorToast,
	mockDispose,
	mockSetActiveNodeName,
	mockUnsetActiveNodeName,
	injected,
	nodeViewMounts,
	events,
} = vi.hoisted(() => ({
	nodeViewMounts: { count: 0 },
	events: [] as string[],
	mockDocumentStore: {
		documentId: 'test-workflow@execution-preview',
		workflowId: 'test-workflow',
		getNodeById: vi.fn(),
		connectionsBySourceNode: {},
		setConnections: vi.fn(),
		setViewport: vi.fn(),
	},
	mockLoad: vi.fn(),
	mockShowExecutionErrorToast: vi.fn(),
	mockDispose: vi.fn(),
	mockSetActiveNodeName: vi.fn(),
	mockUnsetActiveNodeName: vi.fn(),
	injected: {
		workflowId: undefined as Ref<string> | undefined,
		documentStore: undefined as ShallowRef<WorkflowDocumentStore | null> | undefined,
		documentStoreOnBeforeUnmount: undefined as WorkflowDocumentStore | null | undefined,
		enabledFeatures: undefined as Ref<Record<string, unknown>> | undefined,
		canvasEventBus: undefined as CanvasEventBus | undefined,
	},
}));

// Reactive refs must be created after the vue import is initialized — at
// module scope here, not inside vi.hoisted.
const mockPreview = {
	documentStore: shallowRef<unknown>(null),
	execution: shallowRef<unknown>(null),
	isLoading: ref(false),
	loadError: ref<Error | null>(null),
	isProductionExecutionPreview: ref(false),
};

vi.mock('@/features/execution/executions/composables/useExecutionPreviewDocument', () => ({
	useExecutionPreviewDocument: vi.fn(() => ({
		...mockPreview,
		load: mockLoad,
		showExecutionErrorToast: mockShowExecutionErrorToast,
		dispose: mockDispose,
	})),
}));

vi.mock('@/features/ndv/shared/ndv.store', () => ({
	useNDVStore: vi.fn(() => ({
		setActiveNodeName: mockSetActiveNodeName,
		unsetActiveNodeName: mockUnsetActiveNodeName,
	})),
}));

vi.mock('@/app/views/NodeView.vue', () => ({
	default: defineComponent({
		name: 'NodeViewStub',
		setup() {
			nodeViewMounts.count += 1;
			injected.workflowId = inject(WorkflowIdKey);
			injected.documentStore = inject(WorkflowDocumentStoreKey);
			injected.enabledFeatures = inject(EditorEnabledFeaturesKey);
			injected.canvasEventBus = injectCanvasEventBus();
			onBeforeUnmount(() => {
				injected.documentStoreOnBeforeUnmount = injected.documentStore?.value;
				events.push('nodeView:unmount');
				injected.documentStore?.value?.setViewport({ x: 10, y: 20, zoom: 2 });
			});
			return () => h('div', { 'data-test-id': 'node-view-stub' });
		},
	}),
}));

vi.mock('@/features/execution/logs/components/LogsPanel.vue', () => ({
	default: defineComponent({
		name: 'LogsPanelStub',
		props: { isReadOnly: { type: Boolean, default: false } },
		setup(props) {
			return () =>
				h('div', {
					'data-test-id': 'logs-panel-stub',
					'data-read-only': String(props.isReadOnly),
				});
		},
	}),
}));

const renderComponent = createComponentRenderer(ExecutionPreviewHost, {
	global: {
		plugins: [createTestingPinia()],
	},
});

describe('ExecutionPreviewHost', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockPreview.documentStore.value = null;
		mockPreview.execution.value = null;
		mockPreview.isLoading.value = false;
		mockPreview.loadError.value = null;
		injected.documentStoreOnBeforeUnmount = undefined;
		injected.enabledFeatures = undefined;
		injected.canvasEventBus = undefined;
		events.length = 0;
		mockShowExecutionErrorToast.mockImplementation(() => events.push('toast:show'));
		mockDispose.mockImplementation(() => {});
		mockLoad.mockImplementation(async () => {
			mockPreview.documentStore.value = mockDocumentStore;
			mockPreview.execution.value = { id: 'execution-1' } as IExecutionResponse;
		});
	});

	it('loads the execution on mount and renders the scoped subtree', async () => {
		const { getByTestId } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		expect(mockLoad).toHaveBeenCalledTimes(1);

		await waitFor(() => expect(getByTestId('node-view-stub')).toBeInTheDocument());

		// The subtree is scoped to the preview's stores via provides
		expect(injected.workflowId?.value).toBe('test-workflow');
		expect(injected.documentStore?.value).toBe(mockDocumentStore);
		expect(injected.enabledFeatures?.value).toEqual({
			readOnly: true,
			aiAssistant: false,
			aiBuilder: false,
			executionSuccessToasts: false,
			executionErrorToasts: false,
			expandGroups: 'errored',
			pastRun: { blockedNodeTypes: [], blockedCredentialTypes: [] },
		});
	});

	it('lists the types that a policy blocked the run for', async () => {
		mockLoad.mockImplementation(async () => {
			mockPreview.documentStore.value = mockDocumentStore;
			mockPreview.execution.value = {
				id: 'execution-1',
				data: {
					resultData: {
						runData: {},
						error: {
							message: 'Blocked',
							isPolicyRefusal: true,
							violations: [
								{
									kind: 'node-type-unavailable',
									checkId: 'node-type',
									message: 'Blocked',
									subject: 'n8n-nodes-base.slack',
									subjectType: 'nodeType',
									scope: 'project',
								},
								{
									kind: 'credential-type-unavailable',
									checkId: 'credential-type',
									message: 'Blocked',
									subject: 'gmailOAuth2',
									subjectType: 'credentialType',
									scope: 'project',
								},
								{ kind: 'execution-limit', checkId: 'execution-limit', message: 'Limit' },
							],
						},
					},
				},
			} as unknown as IExecutionResponse;
		});

		const { getByTestId } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() => expect(getByTestId('node-view-stub')).toBeInTheDocument());

		expect(injected.enabledFeatures?.value.pastRun).toEqual({
			blockedNodeTypes: ['n8n-nodes-base.slack'],
			blockedCredentialTypes: ['gmailOAuth2'],
		});
	});

	it('lists no blocked types for an error that copies the violations of a refused sub-workflow', async () => {
		mockLoad.mockImplementation(async () => {
			mockPreview.documentStore.value = mockDocumentStore;
			mockPreview.execution.value = {
				id: 'execution-1',
				data: {
					resultData: {
						runData: {},
						error: {
							message: 'Sub-workflow failed',
							violations: [
								{
									kind: 'node-type-unavailable',
									checkId: 'node-type',
									message: 'Blocked',
									subject: 'n8n-nodes-base.slack',
									subjectType: 'nodeType',
									scope: 'project',
								},
							],
						},
					},
				},
			} as unknown as IExecutionResponse;
		});

		const { getByTestId } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() => expect(getByTestId('node-view-stub')).toBeInTheDocument());

		expect(injected.enabledFeatures?.value.pastRun).toEqual({
			blockedNodeTypes: [],
			blockedCredentialTypes: [],
		});
	});

	it('updates the preview expansion mode when the preference changes', async () => {
		const { findByTestId, rerender } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});
		await findByTestId('node-view-stub');

		await rerender({ expandGroupsByDefault: true });
		expect(injected.enabledFeatures?.value.expandGroups).toBe('all');

		await rerender({ expandGroupsByDefault: false });
		expect(injected.enabledFeatures?.value.expandGroups).toBe('errored');
	});

	it('renders the read-only logs panel once execution data is present', async () => {
		const { getByTestId } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() =>
			expect(getByTestId('logs-panel-stub')).toHaveAttribute('data-read-only', 'true'),
		);
	});

	it('shows the loading state until the document store exists', async () => {
		mockLoad.mockImplementation(async () => {});

		const { queryByTestId } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() => expect(mockLoad).toHaveBeenCalled());
		expect(queryByTestId('node-view-stub')).not.toBeInTheDocument();
		expect(queryByTestId('logs-panel-stub')).not.toBeInTheDocument();
	});

	it('shows an error state when loading the execution fails', async () => {
		mockLoad.mockImplementation(async () => {
			mockPreview.loadError.value = new Error('Not found');
		});

		const { getByTestId, queryByTestId } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() => expect(getByTestId('execution-preview-error')).toBeInTheDocument());
		expect(queryByTestId('node-view-stub')).not.toBeInTheDocument();
		expect(queryByTestId('logs-panel-stub')).not.toBeInTheDocument();
	});

	it('re-loads when the execution id changes and closes any open NDV', async () => {
		const { rerender } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(1));

		await rerender({ executionId: 'execution-2' });

		await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(2));
		expect(mockUnsetActiveNodeName).toHaveBeenCalled();
	});

	it('opens the deep-linked node in the NDV after loading', async () => {
		mockDocumentStore.getNodeById.mockReturnValue({ name: 'Deep Linked Node' });

		renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1', nodeId: 'node-123' },
		});

		await waitFor(() =>
			expect(mockSetActiveNodeName).toHaveBeenCalledWith('Deep Linked Node', 'other'),
		);
		expect(mockDocumentStore.getNodeById).toHaveBeenCalledWith('node-123');
	});

	it('opens the deep-linked node only for the latest load', async () => {
		mockDocumentStore.getNodeById.mockReturnValue({ name: 'Deep Linked Node' });
		const pendingLoads: Array<() => void> = [];
		const { rerender } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1', nodeId: 'node-123' },
		});
		await waitFor(() => expect(mockSetActiveNodeName).toHaveBeenCalledTimes(1));
		mockLoad.mockImplementation(
			async () => await new Promise<void>((resolve) => pendingLoads.push(resolve)),
		);

		await rerender({ executionId: 'execution-2' });
		await rerender({ executionId: 'execution-3' });
		pendingLoads[0]();
		await flushPromises();

		expect(mockSetActiveNodeName).toHaveBeenCalledTimes(1);

		pendingLoads[1]();
		await flushPromises();

		expect(mockSetActiveNodeName).toHaveBeenCalledTimes(2);
	});

	it('disposes the preview stores on unmount', async () => {
		const { unmount } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() => expect(mockLoad).toHaveBeenCalled());
		unmount();

		expect(mockDispose).toHaveBeenCalledTimes(1);
	});

	it('keeps the preview document injected until child teardown completes', async () => {
		mockDispose.mockImplementation(() => {
			mockPreview.documentStore.value = null;
		});

		const { getByTestId, unmount } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});

		await waitFor(() => expect(getByTestId('node-view-stub')).toBeInTheDocument());
		unmount();

		expect(injected.documentStoreOnBeforeUnmount).toBe(mockDocumentStore);
		expect(mockDispose).toHaveBeenCalledTimes(1);
		expect(mockPreview.documentStore.value).toBeNull();
	});

	async function renderAndSpyOnPreviewBus(executionId: string) {
		const result = renderComponent({
			props: { workflowId: 'test-workflow', executionId },
		});
		await waitFor(() => expect(injected.canvasEventBus).toBeDefined());
		const emitSpy = vi.spyOn(injected.canvasEventBus!, 'emit');
		return { ...result, emitSpy };
	}

	it('gives the preview canvas its own event bus', async () => {
		await renderAndSpyOnPreviewBus('execution-1');

		expect(injected.canvasEventBus).not.toBe(canvasEventBus);
	});

	it('remounts the canvas and fits it when switching to a different workflow version', async () => {
		const documentIds = [
			'test-workflow@execution-preview/v1',
			'test-workflow@execution-preview/v2',
		];
		let loadIndex = 0;
		mockLoad.mockImplementation(async () => {
			mockPreview.documentStore.value = {
				...mockDocumentStore,
				documentId: documentIds[Math.min(loadIndex, documentIds.length - 1)],
			};
			mockPreview.execution.value = { id: `execution-${loadIndex + 1}` } as IExecutionResponse;
			loadIndex += 1;
		});

		const { rerender, emitSpy } = await renderAndSpyOnPreviewBus('execution-1');
		// Let the first-load fit land, then clear so we assert only on the switch.
		await flushPromises();
		emitSpy.mockClear();
		const mountsBeforeSwitch = nodeViewMounts.count;

		events.length = 0;
		await rerender({ executionId: 'execution-2' });

		await waitFor(() => expect(emitSpy).toHaveBeenCalledWith('fitView:onNodesInit'));
		expect(nodeViewMounts.count).toBe(mountsBeforeSwitch + 1);
		expect(injected.documentStore?.value?.documentId).toBe('test-workflow@execution-preview/v2');
		expect(events).toEqual(['nodeView:unmount', 'toast:show']);
		expect(mockDocumentStore.setViewport).toHaveBeenLastCalledWith(null);
	});

	it('keeps the canvas and fits it when switching between executions of the same version', async () => {
		mockLoad.mockImplementation(async () => {
			mockPreview.documentStore.value = {
				...mockDocumentStore,
				documentId: 'test-workflow@execution-preview/v1',
			};
			mockPreview.execution.value = { id: 'execution' } as IExecutionResponse;
		});

		const { rerender, emitSpy } = await renderAndSpyOnPreviewBus('execution-1');
		await flushPromises();

		emitSpy.mockClear();
		const mountsBeforeSwitch = nodeViewMounts.count;
		await rerender({ executionId: 'execution-2' });

		await waitFor(() => expect(emitSpy).toHaveBeenCalledWith('fitView:onNodesInit'));
		expect(emitSpy).not.toHaveBeenCalledWith('fitView');
		expect(nodeViewMounts.count).toBe(mountsBeforeSwitch);
		expect(mockShowExecutionErrorToast).toHaveBeenCalledTimes(2);
	});

	it('shows no error toast for a load that a newer load replaced', async () => {
		const loadPreview = async () => {
			mockPreview.documentStore.value = mockDocumentStore;
		};
		let finishReplacedLoad = () => {};
		mockLoad
			.mockImplementationOnce(loadPreview)
			.mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						finishReplacedLoad = resolve;
					}),
			)
			.mockImplementationOnce(loadPreview);
		const { rerender } = renderComponent({
			props: { workflowId: 'test-workflow', executionId: 'execution-1' },
		});
		await waitFor(() => expect(mockShowExecutionErrorToast).toHaveBeenCalledTimes(1));

		await rerender({ executionId: 'execution-2' });
		await rerender({ executionId: 'execution-3' });
		await waitFor(() => expect(mockShowExecutionErrorToast).toHaveBeenCalledTimes(2));

		finishReplacedLoad();
		await flushPromises();
		expect(mockShowExecutionErrorToast).toHaveBeenCalledTimes(2);
	});
});
