import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { defineComponent, h, nextTick, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createEmptyRunExecutionData } from 'n8n-workflow';
import WorkflowCanvas from './WorkflowCanvas.vue';
import { createEventBus } from '@n8n/utils/event-bus';
import { createComponentRenderer } from '@/__tests__/render';
import { STICKY_NODE_TYPE } from '@/app/constants';
import {
	CANVAS_NODE_GROUP_ID_PREFIX,
	CanvasNodeRenderType,
	type CanvasEventBusEvents,
} from '../canvas.types';
import {
	createTestNode,
	createTestTaskData,
	createTestWorkflow,
	createTestWorkflowExecutionResponse,
	defaultNodeDescriptions,
} from '@/__tests__/mocks';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import type { IWorkflowDb } from '@/Interface';
import * as vueuse from '@vueuse/core';
import { setupVueFlow } from '@xyflow/vue';
import { mockMeasuredNodeSize } from '@/features/workflows/canvas/__tests__/utils';

// Instantiates a store that derives the workflow id from the route. These tests run
// without a router, so resolve the id directly.
vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => ''),
		useRouteWorkflowId: () => computed(() => ''),
	};
});

vi.mock('@vueuse/core', async () => {
	const actual = await vi.importActual('@vueuse/core');
	return {
		...actual,
		throttledRef: vi.fn(actual.throttledRef as typeof vueuse.throttledRef),
	};
});

// WorkflowCanvas creates the Vue Flow store of the canvas. Spy on it to reach the store.
vi.mock('@xyflow/vue', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@xyflow/vue')>();
	return { ...actual, setupVueFlow: vi.fn(actual.setupVueFlow) };
});

function getTestVueFlow() {
	const result = vi.mocked(setupVueFlow).mock.results[0];
	if (result?.type !== 'return') throw new Error('Render the canvas first');
	return result.value;
}

function setupWorkflow(workflow: IWorkflowDb) {
	useWorkflowsStore().workflowId = workflow.id;
	const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));
	workflowDocumentStore.hydrate(workflow);
}

const renderComponent = createComponentRenderer(WorkflowCanvas, {
	props: {
		id: 'canvas',
		eventBus: createEventBus(),
	},
});

beforeEach(() => {
	const pinia = createPinia();
	setActivePinia(pinia);

	const nodeTypesStore = useNodeTypesStore();
	nodeTypesStore.setNodeTypes(defaultNodeDescriptions);

	setupWorkflow(
		createTestWorkflow({
			id: '1',
			name: 'Test Workflow',
			nodes: [],
			connections: {},
		}),
	);
});

afterEach(() => {
	vi.clearAllMocks();
});

describe('WorkflowCanvas', () => {
	describe('ensureNodesAreVisible', () => {
		async function renderWithExposedCanvas() {
			const eventBus = createEventBus<CanvasEventBusEvents>();
			const emit = vi.spyOn(eventBus, 'emit');
			const canvas = ref<InstanceType<typeof WorkflowCanvas>>();
			const Host = defineComponent({
				setup: () => () => h(WorkflowCanvas, { ref: canvas, id: 'canvas', eventBus }),
			});
			const { container } = createComponentRenderer(Host)();
			await waitFor(() => expect(container.querySelector('.vue-flow__pane')).toBeInTheDocument());
			return { canvas, emit };
		}

		it('asks the canvas to select and pan to nodes that are not mounted yet', async () => {
			const { canvas, emit } = await renderWithExposedCanvas();

			canvas.value?.ensureNodesAreVisible(['new']);

			expect(emit).toHaveBeenCalledWith('nodes:select', { ids: ['new'], panIntoView: true });
		});

		it('keeps the selection when there are no nodes to show', async () => {
			const { canvas, emit } = await renderWithExposedCanvas();

			canvas.value?.ensureNodesAreVisible([]);

			expect(emit).not.toHaveBeenCalledWith('nodes:select', expect.anything());
		});
	});

	it('should initialize with default props', () => {
		const { getByTestId } = renderComponent();

		expect(getByTestId('canvas')).toBeVisible();
	});

	it('should render nodes and connections', async () => {
		const workflow = createTestWorkflow({
			nodes: [
				createTestNode({ id: '1', name: 'Node 1' }),
				createTestNode({ id: '2', name: 'Node 2' }),
			],
			connections: { 'Node 1': { main: [[{ node: 'Node 2', type: 'main', index: 0 }]] } },
		});
		setupWorkflow(workflow);
		mockMeasuredNodeSize();

		const { container } = renderComponent();

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));
		// jsdom has no ResizeObserver to report the node sizes, so measure the nodes again
		getTestVueFlow().updateNodeInternals(['1', '2']);
		await nextTick();

		expect(container.querySelector('[data-id="1"]')).toBeInTheDocument();
		expect(container.querySelector('[data-id="2"]')).toBeInTheDocument();
		expect(
			container.querySelector('[data-id="[1/outputs/main/0][2/inputs/main/0]"]'),
		).toBeInTheDocument();
		expect(container.querySelector('[data-test-id="edge"]')).toBeInTheDocument();
	});

	it('should render workflow node groups from the workflow document store collapsed by default', async () => {
		const workflow = createTestWorkflow({
			nodes: [createTestNode({ id: '1', name: 'Node 1' })],
			connections: {},
			nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: ['1'] }],
		});
		setupWorkflow(workflow);

		const { container } = renderComponent();

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

		expect(
			container.querySelector(`[data-id="${CANVAS_NODE_GROUP_ID_PREFIX}g1"]`),
		).toBeInTheDocument();
		expect(container.querySelector('[data-id="1"]')).not.toBeInTheDocument();
	});

	it('expands every group when groupExpansionMode is "all"', async () => {
		const workflow = createTestWorkflow({
			nodes: [createTestNode({ id: '1', name: 'Node 1' })],
			connections: {},
			nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: ['1'] }],
		});
		setupWorkflow(workflow);

		const { container } = renderComponent({ props: { groupExpansionMode: 'all' } });

		// An expanded group renders its member node; a collapsed one hides it.
		await waitFor(() => expect(container.querySelector('[data-id="1"]')).toBeInTheDocument());
	});

	it('keeps groups without an errored node collapsed when groupExpansionMode is "errored"', async () => {
		const workflow = createTestWorkflow({
			nodes: [createTestNode({ id: '1', name: 'Node 1' })],
			connections: {},
			nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: ['1'] }],
		});
		setupWorkflow(workflow);

		const { container } = renderComponent({ props: { groupExpansionMode: 'errored' } });

		await waitFor(() =>
			expect(
				container.querySelector(`[data-id="${CANVAS_NODE_GROUP_ID_PREFIX}g1"]`),
			).toBeInTheDocument(),
		);
		expect(container.querySelector('[data-id="1"]')).not.toBeInTheDocument();
	});

	it('restores the selected expansion default when switching modes or reloading groups', async () => {
		mockMeasuredNodeSize();
		const workflow = createTestWorkflow({
			nodes: [
				createTestNode({ id: '1', name: 'Failed node' }),
				createTestNode({ id: '2', name: 'Other node', position: [400, 0] }),
			],
			connections: { 'Failed node': { main: [[{ node: 'Other node', type: 'main', index: 0 }]] } },
			nodeGroups: [
				{ id: 'g1', name: 'Failed group', nodeIds: ['1'] },
				{ id: 'g2', name: 'Other group', nodeIds: ['2'] },
			],
		});
		setupWorkflow(workflow);
		const data = createEmptyRunExecutionData();
		data.resultData.runData['Failed node'] = [createTestTaskData({ executionStatus: 'error' })];
		useWorkflowExecutionStateStore(createWorkflowDocumentId(workflow.id)).setWorkflowExecutionData(
			createTestWorkflowExecutionResponse({ workflowData: workflow, data }),
		);

		const { container, rerender } = renderComponent({
			props: { readOnly: true, groupExpansionMode: 'errored' },
		});
		const failedNode = () => container.querySelector('[data-id="1"]');
		const otherNode = () => container.querySelector('[data-id="2"]');
		await waitFor(() => expect(failedNode()).toBeInTheDocument());
		expect(otherNode()).not.toBeInTheDocument();

		await rerender({ groupExpansionMode: 'all' });
		await waitFor(() => expect(otherNode()).toBeInTheDocument());
		const vueFlow = getTestVueFlow();
		expect(vueFlow.getSelectedNodes.value).toHaveLength(0);
		vueFlow.updateNodeInternals(['1', '2']);
		await waitFor(() =>
			expect(
				container.querySelector('[data-id="[1/outputs/main/0][2/inputs/main/0]"]'),
			).toBeInTheDocument(),
		);
		const otherGroup = container.querySelector<HTMLElement>(
			`[data-id="${CANVAS_NODE_GROUP_ID_PREFIX}g2"]`,
		)!;
		await userEvent.click(within(otherGroup).getByTestId('canvas-node-group-toggle'));
		await waitFor(() => expect(otherNode()).not.toBeInTheDocument());

		// Selecting another execution of the same version hydrates the same document.
		setupWorkflow(workflow);
		await waitFor(() => expect(otherNode()).toBeInTheDocument());

		await rerender({ groupExpansionMode: 'errored' });
		await waitFor(() => expect(otherNode()).not.toBeInTheDocument());
		expect(failedNode()).toBeInTheDocument();

		// A new document must not inherit the expanded state of a group with the same ID.
		const nextWorkflow = createTestWorkflow({
			id: '2',
			nodes: [createTestNode({ id: '3', name: 'Next node' })],
			connections: {},
			nodeGroups: [{ id: 'g1', name: 'Next group', nodeIds: ['3'] }],
		});
		setupWorkflow(nextWorkflow);
		await waitFor(() => expect(container).toHaveTextContent('Next group'));
		expect(container.querySelector('[data-id="3"]')).not.toBeInTheDocument();
	});

	it('keeps selection synchronized with group members when groupExpansionMode toggles', async () => {
		const workflow = createTestWorkflow({
			nodes: [
				createTestNode({ id: '1', name: 'Failed node' }),
				createTestNode({ id: '2', name: 'Member A', position: [400, 0] }),
				createTestNode({ id: '3', name: 'Member B', position: [600, 0] }),
			],
			connections: {},
			nodeGroups: [
				{ id: 'g1', name: 'Failed group', nodeIds: ['1'] },
				{ id: 'g2', name: 'Other group', nodeIds: ['2', '3'] },
			],
		});
		setupWorkflow(workflow);
		const data = createEmptyRunExecutionData();
		data.resultData.runData['Failed node'] = [createTestTaskData({ executionStatus: 'error' })];
		useWorkflowExecutionStateStore(createWorkflowDocumentId(workflow.id)).setWorkflowExecutionData(
			createTestWorkflowExecutionResponse({ workflowData: workflow, data }),
		);

		const { container, rerender } = renderComponent({
			props: { readOnly: true, groupExpansionMode: 'errored' },
		});
		const groupNodeId = `${CANVAS_NODE_GROUP_ID_PREFIX}g2`;
		await waitFor(() =>
			expect(container.querySelector(`[data-id="${groupNodeId}"]`)).toBeInTheDocument(),
		);

		const vueFlow = getTestVueFlow();
		vueFlow.addSelectedNodes([vueFlow.getNode(groupNodeId)!]);
		await waitFor(() =>
			expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual([groupNodeId]),
		);

		// Expanding extends the selected collapsed group header to its newly visible members.
		await rerender({ groupExpansionMode: 'all' });
		await waitFor(() =>
			expect([...vueFlow.getSelectedNodes.value.map(({ id }) => id)].sort()).toEqual(
				['2', '3', groupNodeId].sort(),
			),
		);

		// Collapsing drops hidden members while keeping the group header selected.
		await rerender({ groupExpansionMode: 'errored' });
		await waitFor(() =>
			expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual([groupNodeId]),
		);

		// Opening another group must not turn a direct member selection into a group selection.
		vueFlow.removeSelectedNodes([...vueFlow.getSelectedNodes.value]);
		vueFlow.addSelectedNodes([vueFlow.getNode('1')!]);
		await waitFor(() => expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(['1']));
		await rerender({ groupExpansionMode: 'all' });
		await waitFor(() => expect(container.querySelector('[data-id="2"]')).toBeInTheDocument());
		expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(['1']);

		// Collapsing also drops a standalone selected member when the header was not selected.
		vueFlow.removeSelectedNodes([...vueFlow.getSelectedNodes.value]);
		vueFlow.addSelectedNodes([vueFlow.getNode('2')!]);
		await waitFor(() => expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(['2']));

		await rerender({ groupExpansionMode: 'errored' });
		await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(0));
	});

	it('should handle empty nodes and connections gracefully', async () => {
		const { container } = renderComponent();

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(0));
		expect(container.querySelectorAll('.vue-flow__connection')).toHaveLength(0);
	});

	it('should render fallback nodes when sticky nodes are present', async () => {
		const stickyNodes = [createTestNode({ id: '2', name: 'Sticky Node', type: STICKY_NODE_TYPE })];
		const fallbackNodes = [
			createTestNode({
				id: CanvasNodeRenderType.AddNodes,
				type: CanvasNodeRenderType.AddNodes,
				name: CanvasNodeRenderType.AddNodes,
			}),
		];

		const workflow = createTestWorkflow({
			id: '1',
			name: 'Test Workflow',
			nodes: [...stickyNodes],
			connections: {},
		});
		setupWorkflow(workflow);

		const { container } = renderComponent({
			props: {
				fallbackNodes,
				showFallbackNodes: true,
			},
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));

		expect(container.querySelector(`[data-id="${stickyNodes[0].id}"]`)).toBeInTheDocument();
		expect(container.querySelector(`[data-id="${fallbackNodes[0].id}"]`)).toBeInTheDocument();
	});

	it('should not render fallback nodes when showFallbackNodes is false', async () => {
		const nodes = [createTestNode({ id: '1', name: 'Non-Sticky Node 1' })];
		const fallbackNodes = [
			createTestNode({
				id: CanvasNodeRenderType.AddNodes,
				type: CanvasNodeRenderType.AddNodes,
				name: CanvasNodeRenderType.AddNodes,
			}),
		];

		const workflow = createTestWorkflow({
			id: '1',
			name: 'Test Workflow',
			nodes,
			connections: {},
		});
		setupWorkflow(workflow);

		const { container } = renderComponent({
			props: {
				fallbackNodes,
				showFallbackNodes: false,
			},
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

		expect(container.querySelector(`[data-id="${nodes[0].id}"]`)).toBeInTheDocument();
		expect(container.querySelector(`[data-id="${fallbackNodes[0].id}"]`)).not.toBeInTheDocument();
	});

	describe('debouncing behavior', () => {
		it('should configure debouncing with delay when executing', async () => {
			renderComponent({
				props: {
					executing: true,
				},
			});

			expect(vueuse.throttledRef).toHaveBeenCalledTimes(2);

			// Find calls related to our specific debouncing logic
			const calls = vi.mocked(vueuse.throttledRef).mock.calls;
			const executingCalls = calls.filter((call) => call[1] === 200);

			expect(executingCalls.length).toBeGreaterThanOrEqual(2);
			expect(executingCalls[0][1]).toBe(200);
		});
	});
});
