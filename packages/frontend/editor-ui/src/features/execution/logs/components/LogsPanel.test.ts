import { renderComponent } from '@/__tests__/render';
import { moveResize, startResize } from '@/__tests__/resize';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { mockedStore } from '@/__tests__/utils';
import LogsPanel from '@/features/execution/logs/components/LogsPanel.vue';
import { createTestingPinia, type TestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { createRouter, createWebHistory } from 'vue-router';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { computed, h, nextTick, shallowRef } from 'vue';
import {
	aiAgentNode,
	aiChatExecutionResponse as aiChatExecutionResponseTemplate,
	aiChatWorkflow,
	aiManualExecutionResponse,
	aiManualWorkflow,
	chatTriggerNode,
	nodeTypes,
} from '../__test__/data';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { IN_PROGRESS_EXECUTION_ID, LOGS_EXECUTION_DATA_THROTTLE_DURATION } from '@/app/constants';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import {
	LogsPanelHostKey,
	WorkflowDocumentStoreKey,
	WorkflowIdKey,
} from '@/app/constants/injectionKeys';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import {
	createRunExecutionData,
	deepCopy,
	NodeConnectionTypes,
	NodeOperationError,
} from 'n8n-workflow';
import {
	createTestNode,
	createTestTaskData,
	createTestWorkflow,
	createTestWorkflowExecutionResponse,
} from '@/__tests__/mocks';
import { useLogsStore } from '@/app/stores/logs.store';
import { useUIStore } from '@/app/stores/ui.store';
import { LOGS_PANEL_STATE } from '../logs.constants';
import { ChatOptionsSymbol, ChatSymbol } from '@n8n/chat/constants';
import { userEvent } from '@testing-library/user-event';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { useToast } from '@n8n/composables/useToast';
import type { IWorkflowDb } from '@/Interface';

vi.mock('@n8n/composables/useToast', () => {
	const showMessage = vi.fn();
	const showError = vi.fn();
	return {
		useToast: () => {
			return {
				showMessage,
				showError,
				clearAllStickyNotifications: vi.fn(),
				clearStickyNotificationsOnRun: vi.fn(),
			};
		},
	};
});

const mockCopy = vi.fn();
vi.mock('@vueuse/core', async () => {
	const actual = await vi.importActual('@vueuse/core');
	return {
		...actual,
		useClipboard: () => {
			return {
				copy: mockCopy,
			};
		},
	};
});

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn().mockReturnValue({
		isConnected: true,
	}),
}));

vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	const { useWorkflowsStore } = await import('@/app/stores/workflows.store');
	return {
		useWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
		useRouteWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
	};
});

describe('LogsPanel', () => {
	const VIEWPORT_HEIGHT = 800;

	let pinia: TestingPinia;
	let workflowsStore: ReturnType<typeof mockedStore<typeof useWorkflowsStore>>;
	let nodeTypeStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	let logsStore: ReturnType<typeof mockedStore<typeof useLogsStore>>;
	let ndvStore: ReturnType<typeof mockedStore<typeof useNDVStore>>;
	let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;

	let aiChatExecutionResponse: typeof aiChatExecutionResponseTemplate;

	function setWorkflow(workflow: IWorkflowDb) {
		workflowsStore.setWorkflowId(workflow.id);
		const store = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));
		store.hydrate(workflow);
		ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId(workflow.id));
	}

	// Production stages execution data on the per-document execution-state store.
	// The component resolves it from the injected document store, which is keyed by
	// `workflowsStore.workflowId` — so resolve the same store here for test setup.
	function setExecutionData(execution: IExecutionResponse | null) {
		useWorkflowExecutionStateStore(
			createWorkflowDocumentId(workflowsStore.workflowId),
		).setWorkflowExecutionData(execution);
	}

	function render(provide: Record<symbol, unknown> = {}) {
		const wfId = workflowsStore.workflowId;
		const wrapper = renderComponent(LogsPanel, {
			global: {
				provide: {
					...provide,
					[ChatSymbol as symbol]: {},
					[ChatOptionsSymbol as symbol]: {},
					[WorkflowIdKey as unknown as string]: computed(() => wfId),
					[WorkflowDocumentStoreKey as symbol]: shallowRef(
						useWorkflowDocumentStore(createWorkflowDocumentId(wfId)),
					),
				},
				plugins: [
					createRouter({
						history: createWebHistory(),
						routes: [{ path: '/', component: () => h('div') }],
					}),
					pinia,
				],
			},
		});

		vi.advanceTimersByTime(1000);

		return wrapper;
	}

	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });

		pinia = createTestingPinia({ stubActions: false, fakeApp: true });

		setActivePinia(pinia);

		workflowsStore = mockedStore(useWorkflowsStore);
		setExecutionData(null);

		logsStore = mockedStore(useLogsStore);
		logsStore.toggleOpen(false);

		nodeTypeStore = mockedStore(useNodeTypesStore);
		nodeTypeStore.setNodeTypes(nodeTypes);

		ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId(workflowsStore.workflowId));

		uiStore = mockedStore(useUIStore);

		Object.defineProperty(document.body, 'offsetHeight', {
			configurable: true,
			get() {
				return VIEWPORT_HEIGHT;
			},
		});
		vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue({
			y: 0,
			height: VIEWPORT_HEIGHT,
		} as DOMRect);

		localStorage.clear();

		aiChatExecutionResponse = deepCopy(aiChatExecutionResponseTemplate);
	});

	afterEach(async () => {
		await flushPromises();
		await vi.runOnlyPendingTimersAsync();
	});

	it('should render collapsed panel by default', async () => {
		const rendered = render();

		expect(await rendered.findByTestId('logs-overview-header')).toBeInTheDocument();
		expect(rendered.queryByTestId('logs-overview-empty')).not.toBeInTheDocument();
	});

	it('should size the panel relative to the container the host provides', async () => {
		logsStore.toggleOpen(true);
		setWorkflow(aiManualWorkflow);
		const heightContainer = document.createElement('div');
		Object.defineProperty(heightContainer, 'offsetHeight', { configurable: true, get: () => 600 });

		render({
			[LogsPanelHostKey as symbol]: {
				context: 'artifact',
				heightStorageKey: 'TEST_LOGS_PANEL_HEIGHT',
				heightContainer,
			},
		});

		// 30% of the 600px container. The 800px body would give 240px.
		expect(logsStore.height).toBe(180);
	});

	it('should only render logs panel if the workflow has no chat trigger', async () => {
		setWorkflow(aiManualWorkflow);

		const rendered = render();

		expect(await rendered.findByTestId('logs-overview-header')).toBeInTheDocument();
		expect(rendered.queryByTestId('chat-header')).not.toBeInTheDocument();
	});

	it('should render chat panel and logs panel if the workflow has chat trigger', async () => {
		setWorkflow(aiChatWorkflow);

		const rendered = render();

		expect(await rendered.findByTestId('logs-overview-header')).toBeInTheDocument();
		expect(await rendered.findByTestId('chat-header')).toBeInTheDocument();
	});

	it('should render only output panel of selected node by default', async () => {
		logsStore.toggleOpen(true);
		setWorkflow(aiManualWorkflow);
		setExecutionData(aiManualExecutionResponse);

		const rendered = render();

		await waitFor(() =>
			expect(rendered.queryByTestId('log-details-header')).toHaveTextContent('AI Agent'),
		);
		expect(rendered.queryByTestId('log-details-input')).not.toBeInTheDocument();
		expect(rendered.queryByTestId('log-details-output')).toBeInTheDocument();
	});

	it('should render both input and output panel of selected node by default if it is sub node', async () => {
		logsStore.toggleOpen(true);
		setWorkflow(aiChatWorkflow);
		setExecutionData(aiChatExecutionResponse);

		const rendered = render();

		await waitFor(() =>
			expect(rendered.queryByTestId('log-details-header')).toHaveTextContent('AI Model'),
		);
		expect(rendered.queryByTestId('log-details-input')).toBeInTheDocument();
		expect(rendered.queryByTestId('log-details-output')).toBeInTheDocument();
	});

	it('should auto-select the errored AI Agent entry and display the failed sub-node name in output', async () => {
		const memoryNode = createTestNode({ name: 'Postgres Chat Memory' });
		const workflow = createTestWorkflow({
			nodes: [chatTriggerNode, aiAgentNode, memoryNode],
			connections: {
				[chatTriggerNode.name]: {
					[NodeConnectionTypes.Main]: [
						[{ node: aiAgentNode.name, index: 0, type: NodeConnectionTypes.Main }],
					],
				},
				[memoryNode.name]: {
					[NodeConnectionTypes.AiMemory]: [
						[{ node: aiAgentNode.name, index: 0, type: NodeConnectionTypes.AiMemory }],
					],
				},
			},
		});

		logsStore.toggleOpen(true);
		setWorkflow(workflow);
		setExecutionData(
			createTestWorkflowExecutionResponse({
				id: 'prior-success-exec',
				workflowData: workflow,
				status: 'success',
				finished: true,
				startedAt: new Date('2025-03-26T00:00:00.001Z'),
				stoppedAt: new Date('2025-03-26T00:00:01.000Z'),
				data: createRunExecutionData({
					resultData: {
						lastNodeExecuted: aiAgentNode.name,
						runData: {
							[chatTriggerNode.name]: [
								createTestTaskData({
									executionIndex: 0,
									executionStatus: 'success',
									startTime: Date.parse('2025-03-26T00:00:00.001Z'),
									data: {
										[NodeConnectionTypes.Main]: [[{ json: { chatInput: 'Previous message' } }]],
									},
								}),
							],
							[aiAgentNode.name]: [
								createTestTaskData({
									executionIndex: 1,
									executionStatus: 'success',
									startTime: Date.parse('2025-03-26T00:00:00.002Z'),
									data: {
										[NodeConnectionTypes.Main]: [[{ json: { output: 'Previous response' } }]],
									},
								}),
							],
						},
					},
				}),
			}),
		);

		const rendered = render();

		await userEvent.click(
			await within(rendered.getByTestId('logs-overview-body')).findByText(chatTriggerNode.name),
		);
		expect(rendered.getByRole('treeitem', { selected: true })).toHaveTextContent(
			chatTriggerNode.name,
		);

		setExecutionData(
			createTestWorkflowExecutionResponse({
				id: 'sub-node-error-exec',
				workflowData: workflow,
				status: 'error',
				finished: true,
				startedAt: new Date('2025-03-26T00:00:02.001Z'),
				stoppedAt: new Date('2025-03-26T00:00:04.000Z'),
				data: createRunExecutionData({
					resultData: {
						lastNodeExecuted: aiAgentNode.name,
						runData: {
							[chatTriggerNode.name]: [
								createTestTaskData({
									executionIndex: 0,
									executionStatus: 'success',
									startTime: Date.parse('2025-03-26T00:00:02.001Z'),
									data: {
										[NodeConnectionTypes.Main]: [[{ json: { chatInput: 'Test the code tool' } }]],
									},
								}),
							],
							[aiAgentNode.name]: [
								createTestTaskData({
									executionIndex: 1,
									executionStatus: 'error',
									startTime: Date.parse('2025-03-26T00:00:02.002Z'),
									error: new NodeOperationError(
										memoryNode,
										`Error in sub-node ${memoryNode.name}`,
										{
											description: 'The service refused the connection - perhaps it is offline',
											functionality: 'configuration-node',
										},
									),
								}),
							],
							[memoryNode.name]: [
								createTestTaskData({
									executionIndex: 2,
									executionStatus: 'error',
									startTime: Date.parse('2025-03-26T00:00:02.003Z'),
									source: [{ previousNode: aiAgentNode.name, previousNodeRun: 0 }],
									error: new NodeOperationError(
										memoryNode,
										'The service refused the connection - perhaps it is offline',
									),
								}),
							],
						},
					},
				}),
			}),
		);
		vi.advanceTimersByTime(LOGS_EXECUTION_DATA_THROTTLE_DURATION + 1);

		await waitFor(() => {
			expect(rendered.getAllByRole('treeitem')).toHaveLength(3);
			expect(rendered.getByRole('treeitem', { selected: true })).toHaveTextContent('AI Agent');
		});
		const outputPanel = rendered.getByTestId('log-details-output');
		expect(outputPanel).toHaveTextContent('Error in sub-node');
		expect(outputPanel).toHaveTextContent(memoryNode.name);
	});

	it('toggles panel when header is clicked', async () => {
		setWorkflow(aiChatWorkflow);

		const rendered = render();

		await fireEvent.click(await rendered.findByTestId('logs-overview-header'));

		expect(await rendered.findByTestId('logs-overview-empty')).toBeInTheDocument();

		await fireEvent.click(await rendered.findByTestId('logs-overview-header'));

		await waitFor(() =>
			expect(rendered.queryByTestId('logs-overview-empty')).not.toBeInTheDocument(),
		);
	});

	it('should toggle panel when chevron icon button in the overview panel is clicked', async () => {
		setWorkflow(aiChatWorkflow);

		const rendered = render();

		const overviewPanel = await rendered.findByTestId('logs-overview-header');

		await fireEvent.click(within(overviewPanel).getByLabelText('Open panel'));
		expect(rendered.getByTestId('logs-overview-empty')).toBeInTheDocument();

		await fireEvent.click(within(overviewPanel).getByLabelText('Collapse panel'));
		expect(rendered.queryByTestId('logs-overview-empty')).not.toBeInTheDocument();
	});

	it('should open log details panel when a log entry is clicked in the logs overview panel', async () => {
		setWorkflow(aiChatWorkflow);
		setExecutionData(aiChatExecutionResponse);

		const rendered = render();

		await fireEvent.click(await rendered.findByTestId('logs-overview-header'));
		await fireEvent.click(await rendered.findByText('AI Agent'));
		expect(rendered.getByTestId('log-details')).toBeInTheDocument();

		// Click again to close the panel
		await fireEvent.click(
			await within(rendered.getByTestId('logs-overview-body')).findByText('AI Agent'),
		);
		expect(rendered.queryByTestId('log-details')).not.toBeInTheDocument();
	});

	it("should show the button to toggle panel in the header of log details panel when it's opened", async () => {
		setWorkflow(aiChatWorkflow);
		setExecutionData(aiChatExecutionResponse);

		const rendered = render();

		await fireEvent.click(await rendered.findByTestId('logs-overview-header'));
		await fireEvent.click(await rendered.findByText('AI Agent'));

		// Click the toggle button to close the panel
		await fireEvent.click(
			within(rendered.getByTestId('log-details')).getByLabelText('Collapse panel'),
		);
		expect(rendered.queryByTestId('logs-overview-body')).not.toBeInTheDocument();

		// Click again to open the panel
		await fireEvent.click(
			within(rendered.getByTestId('logs-overview')).getByLabelText('Open panel'),
		);
		expect(await rendered.findByTestId('logs-overview-body')).toBeInTheDocument();
	});

	it('should open itself by pulling up the resizer', async () => {
		logsStore.toggleOpen(false);

		const rendered = render();

		expect(logsStore.state).toBe(LOGS_PANEL_STATE.CLOSED);
		expect(rendered.queryByTestId('logs-overview-body')).not.toBeInTheDocument();

		await startResize(
			rendered.getByTestId('resize-handle'),
			{ height: 40 },
			{ clientY: VIEWPORT_HEIGHT - 40 },
		);
		await moveResize({ clientY: 500 });
		await fireEvent.mouseUp(window);

		await waitFor(() => {
			expect(logsStore.state).toBe(LOGS_PANEL_STATE.ATTACHED);
			expect(rendered.queryByTestId('logs-overview-body')).toBeInTheDocument();
		});
	});

	it('should close itself by pulling down the resizer', async () => {
		logsStore.toggleOpen(true);

		const rendered = render();

		expect(logsStore.state).toBe(LOGS_PANEL_STATE.ATTACHED);
		expect(rendered.queryByTestId('logs-overview-body')).toBeInTheDocument();

		await startResize(
			rendered.getByTestId('resize-handle'),
			{ height: 240 },
			{ clientY: VIEWPORT_HEIGHT - 240 },
		);
		await moveResize({ clientY: VIEWPORT_HEIGHT });
		await fireEvent.mouseUp(window);

		await waitFor(() => {
			expect(logsStore.state).toBe(LOGS_PANEL_STATE.CLOSED);
			expect(rendered.queryByTestId('logs-overview-body')).not.toBeInTheDocument();
		});
	});

	it('should reflect changes to execution data in workflow store if execution is in progress', async () => {
		logsStore.toggleOpen(true);
		setWorkflow(aiChatWorkflow);
		setExecutionData({
			...aiChatExecutionResponse,
			id: IN_PROGRESS_EXECUTION_ID,
			status: 'running',
			finished: false,
			startedAt: new Date('2025-04-20T12:34:50.000Z'),
			stoppedAt: undefined,
			data: createRunExecutionData({
				resultData: { runData: { Chat: [createTestTaskData()] } },
			}),
		});

		const rendered = render();

		await waitFor(() => expect(rendered.getByText('Overview')).toBeInTheDocument());
		await fireEvent.click(rendered.getByText('Overview'));

		expect(rendered.getByText(/Running/)).toBeInTheDocument();
		expect(rendered.queryByText('AI Agent')).not.toBeInTheDocument();

		// The run gets its id before node pushes arrive, as in the executionStarted handler.
		const executionStateStore = useWorkflowExecutionStateStore(
			createWorkflowDocumentId(workflowsStore.workflowId),
		);
		executionStateStore.promotePendingExecution('567');

		useExecutionDataStore(createExecutionDataId('567')).addNodeExecutionStartedData({
			nodeName: 'AI Agent',
			sequenceNumber: 0,
			executionId: '567',
			data: { executionIndex: 0, startTime: Date.parse('2025-04-20T12:34:51.000Z'), source: [] },
		});

		vi.advanceTimersByTime(2000);

		await waitFor(() => expect(rendered.getAllByRole('treeitem')).toHaveLength(2));
		const lastTreeItem = within(rendered.getAllByRole('treeitem')[1]);

		expect(lastTreeItem.getByText('AI Agent')).toBeInTheDocument();
		expect(lastTreeItem.getByText(/Running/)).toBeInTheDocument();

		useExecutionDataStore(createExecutionDataId('567')).updateNodeExecutionStatus({
			nodeName: 'AI Agent',
			executionId: '567',
			itemCountByConnectionType: { ai_agent: [1] },
			data: {
				executionIndex: 0,
				startTime: Date.parse('2025-04-20T12:34:51.000Z'),
				source: [],
				executionTime: 33,
				executionStatus: 'success',
			},
		});

		vi.advanceTimersByTime(1000);

		expect(await lastTreeItem.findByText('AI Agent')).toBeInTheDocument();
		expect(await lastTreeItem.findByText('Success')).toBeInTheDocument();
		expect(lastTreeItem.getByText('in 33ms')).toBeInTheDocument();

		executionStateStore.setActiveExecutionId(undefined);
		setExecutionData({
			...useExecutionDataStore(createExecutionDataId('567')).getExecutionSnapshot()!,
			id: '1234',
			status: 'success',
			finished: true,
			startedAt: new Date('2025-04-20T12:34:50.000Z'),
			stoppedAt: new Date('2025-04-20T12:34:56.000Z'),
		});

		vi.advanceTimersByTime(1000);

		expect(await rendered.findByText('Success in 6s')).toBeInTheDocument();
		expect(rendered.queryByText('AI Agent')).toBeInTheDocument();
	});

	it('should still show logs for a removed node', async () => {
		const operations = useCanvasOperations();

		const workflow = deepCopy(aiChatWorkflow);
		setWorkflow(workflow);
		logsStore.toggleOpen(true);
		setExecutionData({
			...aiChatExecutionResponse,
			id: '2345',
			status: 'success',
			finished: true,
			startedAt: new Date('2025-04-20T12:34:50.000Z'),
			stoppedAt: new Date('2025-04-20T12:34:56.000Z'),
		});

		const rendered = render();

		expect(await rendered.findByText('AI Agent')).toBeInTheDocument();

		operations.deleteNode(aiAgentNode.id);

		await nextTick();

		const docStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));
		expect(docStore.allNodes.find((n) => n.name === 'AI Agent')).toBeUndefined();
		expect(rendered.queryByText('AI Agent')).toBeInTheDocument();
	});

	it('should open NDV if the button is clicked', async () => {
		logsStore.toggleOpen(true);
		setWorkflow(aiChatWorkflow);
		setExecutionData(aiChatExecutionResponse);

		const rendered = render();
		const aiAgentRow = (await rendered.findAllByRole('treeitem'))[0];

		expect(ndvStore.activeNodeName).toBe(null);
		expect(ndvStore.output.run).toBe(undefined);

		await fireEvent.click(within(aiAgentRow).getAllByLabelText('Open...')[0]);

		await waitFor(() => {
			expect(ndvStore.activeNodeName).toBe('AI Agent');
			expect(ndvStore.output.run).toBe(0);
		});
	});

	it('should open the renamed node after a rename while the run is pending', async () => {
		const canvasOperations = useCanvasOperations();

		logsStore.toggleOpen(true);
		// Create deep copy so that renaming doesn't affect other test cases
		const workflow = deepCopy(aiChatWorkflow);
		workflow.id = 'pending-rename-workflow-id';
		setWorkflow(workflow);
		setExecutionData({
			...aiChatExecutionResponse,
			id: IN_PROGRESS_EXECUTION_ID,
			status: 'running',
			finished: false,
			stoppedAt: undefined,
		});

		const rendered = render();
		await rendered.findAllByRole('treeitem');

		await canvasOperations.renameNode('AI Agent', 'Renamed Agent');

		async function openFirstRow() {
			vi.advanceTimersByTime(LOGS_EXECUTION_DATA_THROTTLE_DURATION + 1);
			await flushPromises();
			const agentRow = (await rendered.findAllByRole('treeitem'))[0];
			await fireEvent.click(within(agentRow).getAllByLabelText('Open...')[0]);
		}

		await openFirstRow();
		await waitFor(() => expect(ndvStore.activeNodeName).toBe('Renamed Agent'));

		ndvStore.unsetActiveNodeName();
		useWorkflowExecutionStateStore(createWorkflowDocumentId(workflow.id)).promotePendingExecution(
			'exec-1',
		);

		await openFirstRow();
		await waitFor(() => expect(ndvStore.activeNodeName).toBe('Renamed Agent'));
	});

	it('should toggle subtree when chevron icon button is pressed', async () => {
		logsStore.toggleOpen(true);
		setWorkflow(aiChatWorkflow);
		setExecutionData(aiChatExecutionResponse);

		const rendered = render();
		const overview = within(rendered.getByTestId('logs-overview'));

		await waitFor(() => expect(overview.queryAllByRole('treeitem')).toHaveLength(2));
		expect(overview.queryByText('AI Agent')).toBeInTheDocument();
		expect(overview.queryByText('AI Model')).toBeInTheDocument();

		// Close subtree of AI Agent
		await fireEvent.click(overview.getAllByLabelText('Toggle row')[0]);

		await waitFor(() => expect(overview.queryAllByRole('treeitem')).toHaveLength(1));
		expect(overview.queryByText('AI Agent')).toBeInTheDocument();
		expect(overview.queryByText('AI Model')).not.toBeInTheDocument();

		// Re-open subtree of AI Agent
		await fireEvent.click(overview.getAllByLabelText('Toggle row')[0]);

		await waitFor(() => expect(overview.queryAllByRole('treeitem')).toHaveLength(2));
		expect(overview.queryByText('AI Agent')).toBeInTheDocument();
		expect(overview.queryByText('AI Model')).toBeInTheDocument();
	});

	it('should toggle input and output panel when the button is clicked', async () => {
		logsStore.toggleOpen(true);
		setWorkflow(aiChatWorkflow);
		setExecutionData(aiChatExecutionResponse);

		const rendered = render();

		await waitFor(() => expect(rendered.getByTestId('log-details-header')).toBeInTheDocument());
		const header = within(rendered.getByTestId('log-details-header'));

		expect(rendered.queryByTestId('log-details-input')).toBeInTheDocument();
		expect(rendered.queryByTestId('log-details-output')).toBeInTheDocument();

		await fireEvent.click(header.getByText('Input'));

		expect(rendered.queryByTestId('log-details-input')).not.toBeInTheDocument();
		expect(rendered.queryByTestId('log-details-output')).toBeInTheDocument();

		await fireEvent.click(header.getByText('Output'));

		expect(rendered.queryByTestId('log-details-input')).toBeInTheDocument();
		expect(rendered.queryByTestId('log-details-output')).not.toBeInTheDocument();
	});

	it('should show new name when a node is renamed', async () => {
		const canvasOperations = useCanvasOperations();

		logsStore.toggleOpen(true);

		// Create deep copy so that renaming doesn't affect other test cases
		const workflow = deepCopy(aiChatWorkflow);
		workflow.id = 'test-workflow-id';
		setWorkflow(workflow);
		setExecutionData(aiChatExecutionResponse);

		const rendered = render();

		await nextTick();

		expect(
			within(rendered.getByTestId('log-details-header')).getByText('AI Model'),
		).toBeInTheDocument();
		expect(within(rendered.getByRole('tree')).getByText('AI Model')).toBeInTheDocument();

		await canvasOperations.renameNode('AI Model', 'Renamed!!');

		await waitFor(() => {
			expect(rendered.getByTestId('log-details-header')).toHaveTextContent('Renamed!!');
			expect(
				within(rendered.getByRole('tree')).getAllByText('Renamed!!').length,
			).toBeGreaterThanOrEqual(1);
		});
	});

	describe('selection', () => {
		beforeEach(() => {
			logsStore.toggleOpen(true);
			setWorkflow(aiChatWorkflow);
			setExecutionData(aiChatExecutionResponse);
		});

		it('should allow to select previous and next row via keyboard shortcut', async () => {
			const { getByTestId, findByRole } = render();
			const overview = getByTestId('logs-overview');

			await waitFor(async () =>
				expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/),
			);
			await fireEvent.keyDown(overview, { key: 'K' });
			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Agent/);
			await fireEvent.keyDown(overview, { key: 'J' });
			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/);
		});

		it('should handle arrow navigation without bubbling to canvas shortcuts', async () => {
			const { getByTestId, findByRole } = render();
			const overview = getByTestId('logs-overview');
			const documentKeydown = vi.fn();
			document.addEventListener('keydown', documentKeydown);

			try {
				await waitFor(async () =>
					expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/),
				);
				await fireEvent.keyDown(overview, { key: 'ArrowUp' });

				expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Agent/);
				await fireEvent.keyDown(overview, { key: 'ArrowDown' });
				expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/);
				expect(documentKeydown).not.toHaveBeenCalled();
			} finally {
				document.removeEventListener('keydown', documentKeydown);
			}
		});

		it('should not select a log for the selected node on canvas if sync is disabled', async () => {
			logsStore.toggleLogSelectionSync(false);

			const { findByRole, rerender } = render();

			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/);
			uiStore.lastSelectedNode = 'AI Agent';
			await rerender({});
			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/);
		});

		it('should automatically select a log for the selected node on canvas if sync is enabled', async () => {
			logsStore.toggleLogSelectionSync(true);

			const { rerender, findByRole } = render();

			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/);
			uiStore.lastSelectedNode = 'AI Agent';
			await rerender({});
			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Agent/);
		});

		it('should automatically expand and select a log for the selected node on canvas if the log entry is collapsed', async () => {
			logsStore.toggleLogSelectionSync(true);

			const { rerender, findByRole, getByLabelText, findByText, queryByText } = render();

			await fireEvent.click(await findByText('AI Agent'));
			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Agent/);
			await fireEvent.click(getByLabelText('Toggle row'));
			await rerender({});
			expect(queryByText(/AI Model/)).not.toBeInTheDocument();
			uiStore.lastSelectedNode = 'AI Model';
			await rerender({});
			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/);
		});

		it("should automatically select a log for the selected node on canvas even after it's renamed", async () => {
			const canvasOperations = useCanvasOperations();

			const workflow = deepCopy(aiChatWorkflow);
			workflow.id = 'test-workflow-id';
			setWorkflow(workflow);
			setExecutionData(aiChatExecutionResponse);

			logsStore.toggleLogSelectionSync(true);

			const { rerender, findByRole } = render();

			await waitFor(async () =>
				expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/AI Model/),
			);

			await canvasOperations.renameNode('AI Agent', 'Renamed Agent');
			uiStore.lastSelectedNode = 'Renamed Agent';

			await rerender({});
			expect(await findByRole('treeitem', { selected: true })).toHaveTextContent(/Renamed Agent/);
		});
	});

	describe('chat', () => {
		beforeEach(() => {
			logsStore.toggleOpen(true);
			setWorkflow(aiChatWorkflow);
		});

		describe('rendering', () => {
			it('should render chat when panel is open', () => {
				const { getByTestId } = render();
				expect(getByTestId('canvas-chat-body')).toBeInTheDocument();
			});

			it('should not render chat when panel is closed', async () => {
				const { queryByTestId } = render();
				logsStore.toggleOpen(false);
				await waitFor(() => expect(queryByTestId('canvas-chat-body')).not.toBeVisible());
			});

			it('shows the low Gateway credits card of the open session only', async () => {
				const { getByTestId, findByTestId, queryByTestId } = render();
				await userEvent.click(getByTestId('chat-session-id'));
				const sessionId: string = mockCopy.mock.calls.at(-1)?.[0];
				const experimentStore = useGatewayCreditsTopUpNudgesStore();
				const nudge = { level: 'low', balance: 0.2, runsLeft: 0 } as const;

				experimentStore.setChatNudge('canvas_chat', { ...nudge, chatKey: 'another-session' });
				await nextTick();
				expect(queryByTestId('ai-gateway-low-balance-chat-card')).not.toBeInTheDocument();

				experimentStore.setChatNudge('canvas_chat', { ...nudge, chatKey: sessionId });
				expect(await findByTestId('ai-gateway-low-balance-chat-card')).toBeInTheDocument();
			});

			it('should show correct input placeholder', async () => {
				const { findByTestId } = render();
				expect(await findByTestId('chat-input')).toBeInTheDocument();
			});
		});

		describe('session management', () => {
			it('should allow copying session ID', async () => {
				const { getByTestId } = render();

				const sessionIdElement = getByTestId('chat-session-id');

				await userEvent.click(sessionIdElement);

				// Verify clipboard was called with the full session ID
				expect(mockCopy).toHaveBeenCalledTimes(1);
				const copiedSessionId = mockCopy.mock.calls[0][0];
				expect(typeof copiedSessionId).toBe('string');

				// Verify toast was shown
				const toast = useToast();
				expect(toast.showMessage).toHaveBeenCalledWith({
					message: '',
					title: 'Copied to clipboard',
					type: 'success',
				});
			});

			it('should refresh session when messages exist', async () => {
				const { getByTestId } = render();

				const originalSessionId = getByTestId('chat-session-id').textContent;
				await userEvent.click(getByTestId('refresh-session-button'));

				expect(getByTestId('chat-session-id').textContent).not.toEqual(originalSessionId);
			});
		});
	});
});
