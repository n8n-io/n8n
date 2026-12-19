import { describe, it, expect, vi, beforeEach } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { render } from '@testing-library/vue';
import type { EventBus } from '@n8n/utils/event-bus';
import type { CanvasEventBusEvents } from '@/features/workflows/canvas/canvas.types';
import { createEmptyCanvasRenderData } from '@/features/workflows/canvas/canvas.utils';

// Mock setupVueFlow - capture onNodesInitialized callback and updateNode spy
let nodesInitializedCallback: (() => void) | null = null;
const updateNodeSpy = vi.fn();
const vueFlowMocks = vi.hoisted(() => ({
	fitView: vi.fn(),
	getNode: vi.fn(),
	getInternalNode: vi.fn(),
	selectedDetailId: undefined as { value: string | undefined } | undefined,
}));

vi.mock('@xyflow/vue', () => ({
	setupVueFlow: vi.fn(() => ({
		setViewport: vi.fn(),
		onViewportChange: vi.fn(),
		onNodeClick: vi.fn(),
		fitView: vueFlowMocks.fitView,
		getNode: vueFlowMocks.getNode,
		getInternalNode: vueFlowMocks.getInternalNode,
		addSelectedNodes: vi.fn(),
		onPaneClick: vi.fn(),
		onNodesInitialized: (cb: () => void) => {
			nodesInitializedCallback = cb;
		},
		updateNode: updateNodeSpy,
	})),
}));

// Mock useViewportSync
vi.mock('@/features/workflows/workflowDiff/useViewportSync', () => ({
	useInjectViewportSync: () => {
		const selectedDetailId = ref<string | undefined>(undefined);
		vueFlowMocks.selectedDetailId = selectedDetailId;
		return {
			triggerViewportChange: vi.fn(),
			onViewportChange: vi.fn(),
			selectedDetailId,
			triggerNodeClick: vi.fn(),
		};
	},
}));

// Capture eventBus from Canvas component props and tidy-up handler
let capturedEventBus: EventBus<CanvasEventBusEvents> | null = null;
let capturedTidyUpHandler: ((event: unknown) => void) | null = null;
const emitSpy = vi.fn();

// Mock Canvas component to capture eventBus and emit handler
vi.mock('@/features/workflows/canvas/components/Canvas.vue', () => ({
	default: defineComponent({
		name: 'MockedCanvas',
		props: ['id', 'nodes', 'connections', 'readOnly', 'eventBus', 'showNodeGroups'],
		emits: ['tidy-up'],
		setup(props, { emit }) {
			if (props.eventBus) {
				capturedEventBus = props.eventBus as EventBus<CanvasEventBusEvents>;
				// Spy on the emit method
				const originalEmit = capturedEventBus.emit.bind(capturedEventBus);
				capturedEventBus.emit = ((...args: Parameters<typeof originalEmit>) => {
					emitSpy(...args);
					return originalEmit(...args);
				}) as typeof originalEmit;
			}
			// Capture the tidy-up handler by exposing a way to trigger it
			capturedTidyUpHandler = (event: unknown) => emit('tidy-up', event);
			return () => h('div', { 'data-test-id': 'canvas-mock' });
		},
	}),
}));

vi.mock('@/features/workflows/canvas/components/elements/background/CanvasBackground.vue', () => ({
	default: defineComponent({
		name: 'CanvasBackground',
		setup() {
			return () => h('div');
		},
	}),
}));

// Import after mocks
import SyncedWorkflowCanvas from './SyncedWorkflowCanvas.vue';

describe('SyncedWorkflowCanvas', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		nodesInitializedCallback = null;
		capturedEventBus = null;
		capturedTidyUpHandler = null;
		emitSpy.mockClear();
		updateNodeSpy.mockClear();
		createTestingPinia();
	});

	it('should render successfully', () => {
		const { container } = render(SyncedWorkflowCanvas, {
			props: {
				id: 'test-canvas',
				nodes: [],
				connections: [],
				renderData: createEmptyCanvasRenderData(),
			},
		});
		expect(container).toBeTruthy();
	});

	it('should fit a selected node that is not measured yet with the default padding', async () => {
		vueFlowMocks.getNode.mockReturnValue({ id: 'node-1' });
		vueFlowMocks.getInternalNode.mockReturnValue({ id: 'node-1', measured: {} });
		render(SyncedWorkflowCanvas, {
			props: {
				id: 'test-canvas',
				nodes: [],
				connections: [],
				renderData: createEmptyCanvasRenderData(),
			},
		});

		vueFlowMocks.selectedDetailId!.value = 'node-1';
		await nextTick();

		expect(vueFlowMocks.fitView).toHaveBeenCalledWith({
			nodes: [{ id: 'node-1' }],
			padding: undefined,
			duration: 500,
		});
	});

	it('should fit a measured selected node with the space that the padding ratio of Vue Flow 1 gave', async () => {
		vueFlowMocks.getNode.mockReturnValue({ id: 'node-1' });
		vueFlowMocks.getInternalNode.mockReturnValue({
			id: 'node-1',
			measured: { width: 200, height: 100 },
		});
		render(SyncedWorkflowCanvas, {
			props: {
				id: 'test-canvas',
				nodes: [],
				connections: [],
				renderData: createEmptyCanvasRenderData(),
			},
		});

		vueFlowMocks.selectedDetailId!.value = 'node-1';
		await nextTick();

		// The ratio is 5 times the height divided by the longer side: 500 / 200. Vue Flow 2 reads a
		// number as pixels, so the padding is the percentage of the pane that the ratio gave.
		const ratio = 2.5;
		expect(vueFlowMocks.fitView).toHaveBeenCalledWith({
			nodes: [{ id: 'node-1' }],
			padding: `${(ratio / (2 * (1 + ratio))) * 100}%`,
			duration: 500,
		});
	});

	describe('applyLayout prop', () => {
		it('should trigger tidyUp event after nodes are initialized when applyLayout is true', () => {
			render(SyncedWorkflowCanvas, {
				props: {
					id: 'test-canvas',
					nodes: [],
					connections: [],
					applyLayout: true,
					renderData: createEmptyCanvasRenderData(),
				},
			});

			// Verify eventBus was created and passed to Canvas
			expect(capturedEventBus).toBeTruthy();

			// Simulate nodes being initialized
			if (nodesInitializedCallback) {
				nodesInitializedCallback();
			}

			// Verify tidyUp event was emitted
			expect(emitSpy).toHaveBeenCalledWith('tidyUp', { source: 'import-workflow-data' });
		});

		it('should NOT trigger tidyUp event when applyLayout is false', () => {
			render(SyncedWorkflowCanvas, {
				props: {
					id: 'test-canvas',
					nodes: [],
					connections: [],
					applyLayout: false,
					renderData: createEmptyCanvasRenderData(),
				},
			});

			// Simulate nodes being initialized
			if (nodesInitializedCallback) {
				nodesInitializedCallback();
			}

			// Verify tidyUp event was NOT emitted
			expect(emitSpy).not.toHaveBeenCalled();
		});

		it('should NOT trigger tidyUp event when applyLayout is undefined', () => {
			render(SyncedWorkflowCanvas, {
				props: {
					id: 'test-canvas',
					nodes: [],
					connections: [],
					renderData: createEmptyCanvasRenderData(),
				},
			});

			// Simulate nodes being initialized
			if (nodesInitializedCallback) {
				nodesInitializedCallback();
			}

			// Verify tidyUp event was NOT emitted
			expect(emitSpy).not.toHaveBeenCalled();
		});

		it('should apply calculated positions via updateNode when Canvas emits tidy-up event', () => {
			render(SyncedWorkflowCanvas, {
				props: {
					id: 'test-canvas',
					nodes: [],
					connections: [],
					applyLayout: true,
					renderData: createEmptyCanvasRenderData(),
				},
			});

			// Simulate Canvas emitting tidy-up with calculated positions
			const layoutResult = {
				result: {
					boundingBox: { x: 0, y: 0, width: 500, height: 300 },
					nodes: [
						{ id: 'node-1', x: 100, y: 50 },
						{ id: 'node-2', x: 300, y: 150 },
					],
				},
				source: 'import-workflow-data',
				target: 'all',
			};

			if (capturedTidyUpHandler) {
				capturedTidyUpHandler(layoutResult);
			}

			// Verify updateNode was called for each node with positions offset
			// so the leftmost topmost node (node-1) is at origin {0, 0}
			// node-1 was at {100, 50}, so offset is {-100, -50}
			expect(updateNodeSpy).toHaveBeenCalledTimes(2);
			expect(updateNodeSpy).toHaveBeenCalledWith('node-1', { position: { x: 0, y: 0 } });
			expect(updateNodeSpy).toHaveBeenCalledWith('node-2', { position: { x: 200, y: 100 } });
		});

		it('should fit the view after tidy-up with the space that the padding ratio 1 of Vue Flow 1 gave', () => {
			vi.useFakeTimers();
			render(SyncedWorkflowCanvas, {
				props: {
					id: 'test-canvas',
					nodes: [],
					connections: [],
					applyLayout: true,
					renderData: createEmptyCanvasRenderData(),
				},
			});

			capturedTidyUpHandler?.({
				result: { boundingBox: { x: 0, y: 0, width: 0, height: 0 }, nodes: [] },
				source: 'import-workflow-data',
				target: 'all',
			});
			vi.runAllTimers();
			vi.useRealTimers();

			expect(vueFlowMocks.fitView).toHaveBeenCalledWith({ padding: '25%' });
		});
	});
});
