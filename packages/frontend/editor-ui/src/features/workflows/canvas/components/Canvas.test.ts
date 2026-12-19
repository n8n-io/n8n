// @vitest-environment jsdom
import { createEvent, fireEvent, waitFor, within } from '@testing-library/vue';
import {
	camelize,
	computed,
	defineComponent,
	h,
	nextTick,
	ref,
	toHandlerKey,
	watch,
	type Component,
} from 'vue';
import type { MockInstance } from 'vitest';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import Canvas from './Canvas.vue';
import { createPinia, setActivePinia } from 'pinia';
import {
	CANVAS_NODE_GROUP_TYPE,
	CanvasConnectionMode,
	type CanvasConnection,
	type CanvasEventBusEvents,
	type CanvasGroupNode,
	type CanvasNode,
	type CanvasNodeMoveEvent,
	type CanvasNodeOrGroup,
} from '../canvas.types';
import {
	createCanvasConnection,
	createCanvasGroupElement,
	createCanvasNodeElement,
	mockMeasuredNodeSize,
} from '@/features/workflows/canvas/__tests__/utils';
import { createEmptyCanvasRenderData, injectCanvasRenderData } from '../canvas.utils';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';

import type { useDeviceSupport } from '@n8n/composables/useDeviceSupport';
import {
	NodeChangeset,
	setupVueFlow,
	storeToRefs,
	useVueFlowStore,
	type VueFlowInstance,
	type VueFlowState,
} from '@xyflow/vue';
import { EXECUTE_WORKFLOW_NODE_TYPE, NO_OP_NODE_TYPE, SIMULATE_NODE_TYPE } from '@/app/constants';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import { createEventBus } from '@n8n/utils/event-bus';
import { GROUP_PADDING_Y_BOTTOM, GROUP_PADDING_Y_TOP } from '../stores/canvasNodeGroups.constants';
import { computeGroupFrameRects } from '../composables/useCanvasMapping.groups';
import type { CanvasLayoutEvent } from '../composables/useCanvasLayout';
import {
	NodeGroupViewKey,
	useCanvasNodeGroupView,
	type CanvasNodeGroupView,
} from '../composables/useCanvasNodeGroupView';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useContextMenu } from '@/features/shared/contextMenu/composables/useContextMenu';
import { useUIStore } from '@/app/stores/ui.store';
import { createTestNode } from '@/__tests__/mocks';
import { MESSAGE_AN_AGENT_NODE_TYPE } from '@/app/constants/nodeTypes';
import { useAgentNodeCanvasGeometryStore } from '@/features/agents/agentNodeCanvasGeometry.store';
import { mockedStore } from '@/__tests__/utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { defaultSettings } from '@n8n/frontend-test-utils';
import { NodeConnectionTypes } from 'n8n-workflow';
import { DEFAULT_NODE_SIZE, GRID_SIZE, NODE_X_SPACING } from '@/app/utils/nodeViewUtils';

// Instantiates a store that derives the workflow id from the route. These tests run
// without a router, so resolve the id directly.
vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => ''),
		useRouteWorkflowId: () => computed(() => ''),
	};
});

const trackSpy = vi.hoisted(() => vi.fn());
const { messagePrompt } = vi.hoisted(() => ({ messagePrompt: vi.fn() }));
const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));
const { isSelectionExtractableMock } = vi.hoisted(() => ({
	isSelectionExtractableMock: vi.fn(() => ({ valid: false })),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ prompt: messagePrompt }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showToast }),
}));

// Extraction validity needs node types and connections that the jsdom setup
// doesn't provide — mock only this check, keeping grouping validation real.
vi.mock('@/app/composables/useSelectionValidation', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/app/composables/useSelectionValidation')>();
	return {
		...actual,
		useSelectionValidation: () => ({
			...actual.useSelectionValidation(),
			isSelectionExtractable: isSelectionExtractableMock,
		}),
	};
});

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(() => ({ track: trackSpy })),
}));

let workflowDocumentStore: ReturnType<typeof useWorkflowDocumentStore>;

vi.mock('@/app/stores/workflowDocument.store', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/app/stores/workflowDocument.store')>();
	return {
		...actual,
		injectWorkflowDocumentStore: () => computed(() => workflowDocumentStore),
	};
});

const matchMedia = global.window.matchMedia;
const DOMMatrixReadOnly = global.window.DOMMatrixReadOnly;
// @ts-expect-error Initialize window object
global.window = jsdom.window as unknown as Window & typeof globalThis;
global.window.matchMedia = matchMedia;
global.window.DOMMatrixReadOnly = DOMMatrixReadOnly;

vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof useDeviceSupport>();
	return { ...actual, useDeviceSupport: vi.fn(() => ({ isCtrlKeyPressed: vi.fn() })) };
});

vi.mock('@/features/workflows/canvas/canvas.utils', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/features/workflows/canvas/canvas.utils')>();
	return {
		...actual,
		injectCanvasRenderData: vi.fn(() => ({ value: actual.createEmptyCanvasRenderData() })),
	};
});

const canvasId = 'canvas';
const LEFT_MOUSE_BUTTON = 0;
const MIDDLE_MOUSE_BUTTON = 1;

type CanvasVueFlowInstance = VueFlowInstance<CanvasNodeOrGroup, CanvasConnection>;

let vueFlowInstance: CanvasVueFlowInstance | undefined;
let vueFlowState: VueFlowState<CanvasNodeOrGroup, CanvasConnection> | undefined;
// Runs after the host creates the store and before the canvas reads it, for example to add a spy
let onCanvasStoreSetup: ((instance: CanvasVueFlowInstance) => void) | undefined;

const VueFlowStateProbe = defineComponent({
	setup() {
		vueFlowState = useVueFlowStore<CanvasNodeOrGroup, CanvasConnection>();
		return () => null;
	},
});

const canvasEventNames = (Canvas as { emits?: string[] }).emits ?? [];

/**
 * Owns the Vue Flow store of the canvas, like WorkflowCanvas.vue, and emits the events of the
 * canvas again, so that the tests can read them with `emitted()`.
 */
const CanvasHost = defineComponent({
	inheritAttrs: false,
	emits: canvasEventNames,
	setup(_, { attrs, emit }) {
		vueFlowInstance = setupVueFlow<CanvasNodeOrGroup, CanvasConnection>({
			id: typeof attrs.id === 'string' ? attrs.id : canvasId,
		});
		onCanvasStoreSetup?.(vueFlowInstance);
		const listeners = Object.fromEntries(
			canvasEventNames.map((name) => [
				toHandlerKey(camelize(name)),
				(...args: unknown[]) => emit(name, ...args),
			]),
		);
		return () => [h(Canvas as Component, { ...attrs, ...listeners }), h(VueFlowStateProbe)];
	},
}) as unknown as typeof Canvas;

/** The Vue Flow store of the canvas that the test rendered last. */
function getTestVueFlow() {
	if (!vueFlowInstance || !vueFlowState) throw new Error('Render the canvas first');
	return { ...storeToRefs(vueFlowState), ...vueFlowInstance };
}

function createCanvasGroupNode({
	id = 'g1',
	nodesRect = { x: 0, y: 0, width: 300, height: 100 },
	selectable = true,
	nodeIds = ['node-1'],
	position = { x: 0, y: 0 },
	isCollapsed = false,
}: {
	id?: string;
	nodesRect?: NonNullable<CanvasGroupNode['data']>['nodesRect'];
	selectable?: boolean;
	nodeIds?: string[];
	position?: { x: number; y: number };
	isCollapsed?: boolean;
} = {}): CanvasGroupNode {
	return {
		id: `group:${id}`,
		type: CANVAS_NODE_GROUP_TYPE,
		position,
		width: 300,
		height: 40,
		selectable,
		data: {
			group: { id, name: `Group ${id}`, nodeIds },
			nodesRect,
			isCollapsed,
		},
	};
}

function getSelectionRing(container: Element) {
	return container.querySelector('[data-test-id="canvas-node-group-selection-ring"]');
}

function createNodeGroupViewMock(
	initialCollapsed: boolean,
	overrides: Partial<CanvasNodeGroupView> = {},
) {
	const collapsedByGroupId = new Map<string, boolean>();
	return {
		isGroupCollapsed: (id: string) => collapsedByGroupId.get(id) ?? initialCollapsed,
		toggleCollapsed: (id: string) => {
			collapsedByGroupId.set(id, !(collapsedByGroupId.get(id) ?? initialCollapsed));
		},
		getVisualOffsetForNode: () => ({ x: 0, y: 0 }),
		getVisualOffsetForComponent: () => ({ x: 0, y: 0 }),
		syncLayoutComponents: () => {},
		settleManualNodePositions: (events: unknown) => events,
		commitMovedPushSourceEffects: () => [],
		...overrides,
	} as unknown as CanvasNodeGroupView;
}

let renderComponent: ReturnType<typeof createComponentRenderer>;
beforeEach(() => {
	mockMeasuredNodeSize();
	const pinia = createPinia();
	setActivePinia(pinia);
	vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockReturnValue(false);
	workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId('wf-test'));

	renderComponent = createComponentRenderer(CanvasHost, {
		pinia,
		props: {
			id: canvasId,
			nodes: [],
			connections: [],
		},
	});
});

afterEach(() => {
	onCanvasStoreSetup = undefined;
	vi.clearAllMocks();
	vi.useRealTimers();
});

describe('Canvas', () => {
	it('should initialize with default props', () => {
		const { getByTestId } = renderComponent();

		expect(getByTestId('canvas')).toBeVisible();
		expect(getByTestId('canvas-background')).toBeVisible();
		expect(getByTestId('canvas-controls')).toBeVisible();
		expect(getByTestId('canvas-minimap')).toBeInTheDocument();
	});

	it('should render nodes and edges', async () => {
		const nodes: CanvasNode[] = [
			createCanvasNodeElement({
				id: '1',
				label: 'Node 1',
			}),
			createCanvasNodeElement({
				id: '2',
				label: 'Node 2',
				position: { x: 200, y: 200 },
			}),
		];

		const connections: CanvasConnection[] = [createCanvasConnection(nodes[0], nodes[1])];
		// Vue Flow 2 draws an edge only between handles that the nodes render
		const renderData = createEmptyCanvasRenderData();
		const mainPort = { type: NodeConnectionTypes.Main, index: 0 };
		renderData.nodeOutputsByNodeId.set(
			nodes[0].id,
			computed(() => [mainPort]),
		);
		renderData.nodeInputsByNodeId.set(
			nodes[1].id,
			computed(() => [mainPort]),
		);
		const injectRenderData = vi.mocked(injectCanvasRenderData);
		const defaultInjectRenderData = injectRenderData.getMockImplementation();
		injectRenderData.mockReturnValue(
			ref(renderData) as unknown as ReturnType<typeof injectCanvasRenderData>,
		);
		onTestFinished(() => {
			if (defaultInjectRenderData) injectRenderData.mockImplementation(defaultInjectRenderData);
		});

		const { container } = renderComponent({
			props: {
				nodes,
				connections,
				renderData,
			},
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));
		// jsdom has no ResizeObserver to report the node sizes, so measure the nodes again
		getTestVueFlow().updateNodeInternals(nodes.map(({ id }) => id));
		await nextTick();

		expect(container.querySelector(`[data-id="${nodes[0].id}"]`)).toBeInTheDocument();
		expect(container.querySelector(`[data-id="${nodes[1].id}"]`)).toBeInTheDocument();
		expect(container.querySelector(`[data-id="${connections[0].id}"]`)).toBeInTheDocument();
	});

	it('emits its selection', async () => {
		const node = createCanvasNodeElement({ id: 'node-1' });
		const { container, emitted } = renderComponent({ props: { nodes: [node] } });
		await waitFor(() => expect(container.querySelector('[data-id="node-1"]')).toBeInTheDocument());
		const vueFlow = getTestVueFlow();

		vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!]);

		await waitFor(() =>
			expect(emitted<[CanvasNodeOrGroup[]]>()['update:selected-nodes']?.at(-1)?.[0]).toEqual([
				expect.objectContaining({ id: 'node-1' }),
			]),
		);
	});

	it('emits a clipboard paste from the empty-canvas context menu', async () => {
		workflowDocumentStore.setScopes(['workflow:update']);
		vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);

		const { container, emitted, getByTestId } = renderComponent({
			props: { nodes: [], connections: [] },
		});

		await fireEvent.contextMenu(container.querySelector('.vue-flow__pane')!);
		await waitFor(() => expect(getByTestId('context-menu-item-paste')).toBeInTheDocument());
		await fireEvent.click(getByTestId('context-menu-item-paste'));

		expect(emitted()['paste:clipboard']).toHaveLength(1);
		useContextMenu().close();
	});

	it('places an added sticky at the canvas right-click after the canvas is panned', async () => {
		workflowDocumentStore.setScopes(['workflow:update']);
		vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);

		const { container, emitted, getByTestId } = renderComponent({
			props: { nodes: [], connections: [] },
		});
		const { setViewport } = getTestVueFlow();
		await setViewport({ x: 400, y: 0, zoom: 1 });

		const pane = container.querySelector('.vue-flow__pane');
		expect(pane).not.toBeNull();
		await fireEvent.contextMenu(pane!, { clientX: 80, clientY: 64 });

		const cursorPosition = emitted<[{ x: number; y: number }]>()['cursor:position']?.at(-1)?.[0];
		expect(cursorPosition?.x).toBeLessThan(0);

		await waitFor(() => expect(getByTestId('context-menu-item-add_sticky')).toBeInTheDocument());
		await fireEvent.click(getByTestId('context-menu-item-add_sticky'));

		expect(emitted()['create:sticky']?.at(-1)).toEqual([cursorPosition]);
		useContextMenu().close();
	});

	it('clears the selection and opens the canvas menu on an empty-canvas right-click', async () => {
		workflowDocumentStore.setScopes(['workflow:update']);
		vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
		workflowDocumentStore.setNodes([createTestNode({ id: 'sticky-1', name: 'Note' })]);
		const note = createCanvasNodeElement({
			id: 'sticky-1',
			label: 'Note',
			position: { x: 400, y: 200 },
		});
		const { container, emitted, getByTestId, queryByTestId } = renderComponent({
			props: { nodes: [note], connections: [] },
		});
		await waitFor(() =>
			expect(container.querySelector(`[data-id="${note.id}"]`)).toBeInTheDocument(),
		);

		const vueFlow = getTestVueFlow();
		vueFlow.addSelectedNodes([vueFlow.getNode(note.id)!]);
		await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(1));

		const pane = container.querySelector('.vue-flow__pane');
		expect(pane).not.toBeNull();
		await fireEvent.contextMenu(pane!);

		await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(0));
		expect(emitted()['update:node:selected']?.at(-1)).toEqual([undefined]);
		await waitFor(() => expect(getByTestId('context-menu-item-add_sticky')).toBeInTheDocument());
		expect(useContextMenu().target.value).toEqual(
			expect.objectContaining({ source: 'canvas', nodeIds: [] }),
		);
		expect(queryByTestId('context-menu-item-open')).not.toBeInTheDocument();
		useContextMenu().close();
	});

	it('tidies hidden members when using the context menu on a collapsed group', async () => {
		workflowDocumentStore.setScopes(['workflow:update']);
		vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
		workflowDocumentStore.setNodes([
			createTestNode({ id: 'first-member', name: 'First member' }),
			createTestNode({ id: 'second-member', name: 'Second member' }),
		]);
		workflowDocumentStore.setNodeGroups([
			{
				id: 'collapsed-group',
				name: 'Collapsed group',
				nodeIds: ['first-member', 'second-member'],
			},
		]);

		const firstMember = {
			...createCanvasNodeElement({
				id: 'first-member',
				label: 'First member',
				position: { x: -272, y: 320 },
				data: {
					name: 'First member',
					connections: {
						[CanvasConnectionMode.Input]: {},
						[CanvasConnectionMode.Output]: {
							[NodeConnectionTypes.Main]: [
								[{ node: 'Second member', type: NodeConnectionTypes.Main, index: 0 }],
							],
						},
					},
				},
			}),
			hidden: true,
		};
		const secondMember = {
			...createCanvasNodeElement({
				id: 'second-member',
				label: 'Second member',
				position: { x: 160, y: 144 },
				data: { name: 'Second member' },
			}),
			hidden: true,
		};
		const groupNode = createCanvasGroupNode({
			id: 'collapsed-group',
			nodeIds: ['first-member', 'second-member'],
			isCollapsed: true,
			nodesRect: { x: -272, y: 144, width: 528, height: 272 },
			position: { x: -336, y: 48 },
		});
		const { emitted, getByTestId } = renderComponent({
			props: {
				nodes: [firstMember, secondMember, groupNode],
				renderData: createEmptyCanvasRenderData(),
			},
			global: {
				provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(true) },
			},
		});

		await waitFor(() => expect(getByTestId('canvas-node-group')).toBeInTheDocument());
		await fireEvent.contextMenu(getByTestId('canvas-node-group'));
		await waitFor(() => expect(getByTestId('context-menu-item-tidy_up')).toBeInTheDocument());
		await fireEvent.click(getByTestId('context-menu-item-tidy_up'));

		await waitFor(() => expect(emitted()['tidy-up']).toHaveLength(1));
		const { getSelectedNodes } = getTestVueFlow();
		expect(getSelectedNodes.value.map(({ id }) => id)).toEqual([groupNode.id]);
		const tidyUpEvent = (emitted()['tidy-up'] as Array<[CanvasLayoutEvent]>)[0][0];
		expect(tidyUpEvent.source).toBe('context-menu');
		expect(tidyUpEvent.target).toBe('selection');
		const first = tidyUpEvent.result.nodes.find((node) => node.id === 'first-member');
		const second = tidyUpEvent.result.nodes.find((node) => node.id === 'second-member');
		expect(first).toBeDefined();
		expect(second).toBeDefined();
		expect(second!.x - first!.x).toBe(DEFAULT_NODE_SIZE[0] + NODE_X_SPACING);
		expect(second!.y - first!.y).toBe(0);
	});

	it('keeps tidy-up scoped to a group context menu with one member', async () => {
		workflowDocumentStore.setScopes(['workflow:update']);
		vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
		workflowDocumentStore.setNodes([
			createTestNode({ id: 'group-member', name: 'Group member' }),
			createTestNode({ id: 'loose-node', name: 'Loose node' }),
		]);
		workflowDocumentStore.setNodeGroups([
			{
				id: 'single-group',
				name: 'Single group',
				nodeIds: ['group-member'],
			},
		]);
		const groupMember = {
			...createCanvasNodeElement({
				id: 'group-member',
				label: 'Group member',
				position: { x: -272, y: 144 },
				data: { name: 'Group member' },
			}),
			hidden: true,
		};
		const groupNode = createCanvasGroupNode({
			id: 'single-group',
			nodeIds: ['group-member'],
			isCollapsed: true,
			nodesRect: { x: -272, y: 144, width: 96, height: 96 },
			position: { x: -336, y: 48 },
		});
		const looseNode = createCanvasNodeElement({
			id: 'loose-node',
			label: 'Loose node',
			position: { x: 600, y: 0 },
		});
		const { emitted, getByTestId } = renderComponent({
			props: {
				nodes: [groupMember, groupNode, looseNode],
				renderData: createEmptyCanvasRenderData(),
			},
			global: {
				provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(true) },
			},
		});

		await waitFor(() => expect(getByTestId('canvas-node-group')).toBeInTheDocument());
		await fireEvent.contextMenu(getByTestId('canvas-node-group'));
		await waitFor(() => expect(getByTestId('context-menu-item-tidy_up')).toBeInTheDocument());
		await fireEvent.click(getByTestId('context-menu-item-tidy_up'));

		await waitFor(() => expect(emitted()['tidy-up']).toHaveLength(1));
		const tidyUpEvent = (emitted()['tidy-up'] as Array<[CanvasLayoutEvent]>)[0][0];
		expect(tidyUpEvent.target).toBe('selection');
		expect(tidyUpEvent.targetNodeCount).toBe(1);
		expect(tidyUpEvent.result.nodes).toHaveLength(1);
		expect(tidyUpEvent.result.nodes[0]?.id).toBe('group-member');
	});

	it('copies a node from its context menu with context-menu item IDs', async () => {
		workflowDocumentStore.setNodes([createTestNode({ id: 'node-1', name: 'Node 1' })]);
		const { emitted, getByTestId, queryByTestId } = renderComponent({
			props: {
				nodes: [createCanvasNodeElement({ id: 'node-1', label: 'Node 1' })],
				renderData: createEmptyCanvasRenderData(),
			},
		});

		await waitFor(() => expect(getByTestId('canvas-default-node')).toBeInTheDocument());
		await fireEvent.contextMenu(getByTestId('canvas-default-node'));
		await waitFor(() => expect(getByTestId('context-menu-item-copy')).toBeInTheDocument());
		expect(queryByTestId('canvas-node-menu-item-copy')).not.toBeInTheDocument();
		await fireEvent.click(getByTestId('context-menu-item-copy'));

		await waitFor(() => expect(emitted()['copy:nodes']).toEqual([[['node-1']]]));
	});

	it('keeps nodes editable when interaction is suppressed and makes only menu actions read-only', async () => {
		workflowDocumentStore.setScopes(['workflow:update']);
		workflowDocumentStore.setNodes([createTestNode({ id: 'node-1', name: 'Node 1' })]);
		const { getByTestId, emitted } = renderComponent({
			props: {
				suppressInteraction: true,
				nodes: [createCanvasNodeElement({ id: 'node-1', label: 'Node 1' })],
				renderData: createEmptyCanvasRenderData(),
			},
		});

		await waitFor(() => expect(getByTestId('disable-node-button')).toBeInTheDocument());
		await userEvent.click(getByTestId('disable-node-button'));
		expect(emitted()['update:node:enabled']).toEqual([['node-1']]);
		expect(getByTestId('delete-node-button')).toBeEnabled();
		await userEvent.click(getByTestId('overflow-node-button'));
		expect(getByTestId('canvas-node-menu-item-delete')).toHaveAttribute('aria-disabled', 'true');
	});

	it('tidies the whole workflow from the node dropdown menu even with a current selection', async () => {
		workflowDocumentStore.setScopes(['workflow:update']);
		vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
		workflowDocumentStore.setNodes([
			createTestNode({ id: 'node-1', name: 'Node 1' }),
			createTestNode({ id: 'node-2', name: 'Node 2' }),
			createTestNode({ id: 'node-3', name: 'Node 3' }),
		]);
		const firstNode = createCanvasNodeElement({ id: 'node-1', label: 'Node 1' });
		const secondNode = createCanvasNodeElement({ id: 'node-2', label: 'Node 2' });
		const menuNode = createCanvasNodeElement({
			id: 'node-3',
			label: 'Node 3',
			position: { x: 600, y: 0 },
		});
		const { container, emitted, getByTestId } = renderComponent({
			props: {
				nodes: [firstNode, secondNode, menuNode],
				connections: [createCanvasConnection(firstNode, secondNode)],
				renderData: createEmptyCanvasRenderData(),
			},
		});

		await waitFor(() =>
			expect(container.querySelector(`[data-id="${menuNode.id}"]`)).toBeInTheDocument(),
		);
		const vueFlow = getTestVueFlow();
		vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!, vueFlow.getNode('node-2')!]);
		await waitFor(() =>
			expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(['node-1', 'node-2']),
		);

		const menuNodeElement = container.querySelector(`[data-id="${menuNode.id}"]`);
		expect(menuNodeElement).not.toBeNull();
		await userEvent.click(
			within(menuNodeElement as HTMLElement).getByTestId('overflow-node-button'),
		);
		await waitFor(() => expect(getByTestId('canvas-node-menu-item-tidy_up')).toBeInTheDocument());
		expect(getByTestId('canvas-node-menu')).toBeInTheDocument();
		expect(
			document.querySelector('[data-test-id="context-menu-item-tidy_up"]'),
		).not.toBeInTheDocument();
		expect(useContextMenu().isOpen.value).toBe(false);
		await fireEvent.click(getByTestId('canvas-node-menu-item-tidy_up'));

		await waitFor(() => expect(emitted()['tidy-up']).toHaveLength(1));
		const tidyUpEvent = (emitted()['tidy-up'] as Array<[CanvasLayoutEvent]>)[0][0];
		expect(tidyUpEvent.target).toBe('all');
		expect(tidyUpEvent.targetNodeCount).toBe(3);
		expect(tidyUpEvent.result.nodes).toHaveLength(3);
		expect(tidyUpEvent.result.nodes.map(({ id }) => id)).toEqual(
			expect.arrayContaining(['node-1', 'node-2', 'node-3']),
		);
	});

	it('settles node group offsets before emitting tidy positions', async () => {
		workflowDocumentStore.setNodes([
			createTestNode({ id: 'node-1', name: 'Node 1', position: [0, 0] }),
			createTestNode({ id: 'node-2', name: 'Node 2', position: [0, 0] }),
			createTestNode({ id: 'node-3', name: 'Node 3', position: [0, 0] }),
		]);
		const settleManualNodePositions = vi.fn(() => [
			{ id: 'node-1', position: { x: 160, y: 0 } },
			{ id: 'node-2', position: { x: 384, y: 0 } },
			{ id: 'node-3', position: { x: 608, y: 0 } },
		]);
		const eventBus = createEventBus<CanvasEventBusEvents>();
		const node1 = createCanvasNodeElement({ id: 'node-1', label: 'Node 1' });
		const node2 = createCanvasNodeElement({ id: 'node-2', label: 'Node 2' });

		const { emitted } = renderComponent({
			props: {
				nodes: [node1, node2],
				connections: [createCanvasConnection(node1, node2)],
				eventBus,
				renderData: createEmptyCanvasRenderData(),
			},
			global: {
				provide: {
					[NodeGroupViewKey as symbol]: createNodeGroupViewMock(false, {
						settleManualNodePositions,
					}),
				},
			},
		});

		eventBus.emit('tidyUp', { source: 'canvas-button' });

		await waitFor(() => expect(emitted()['tidy-up']).toHaveLength(1));
		const tidyUpEvent = (emitted()['tidy-up'] as Array<[CanvasLayoutEvent]>)[0][0];
		expect(settleManualNodePositions).toHaveBeenCalled();
		expect(tidyUpEvent.result.nodes).toEqual([
			{ id: 'node-1', x: 160, y: 0 },
			{ id: 'node-2', x: 384, y: 0 },
			{ id: 'node-3', x: 608, y: 0 },
		]);
		expect(tidyUpEvent.targetNodeCount).toBe(2);
	});

	it('should render group frame from live VueFlow node data', async () => {
		const groupNode = createCanvasGroupNode();

		const { getByTestId } = renderComponent({
			props: {
				nodes: [groupNode],
			},
		});

		await waitFor(() => expect(getByTestId('canvas-node-group-frame')).toBeInTheDocument());

		const { updateNode } = getTestVueFlow();
		updateNode(groupNode.id, {
			data: {
				...groupNode.data,
				nodesRect: { x: 0, y: 0, width: 300, height: 240 },
			},
		});

		await waitFor(() => {
			expect(getByTestId('canvas-node-group-frame')).toHaveStyle({
				height: `${240 + GROUP_PADDING_Y_TOP + GROUP_PADDING_Y_BOTTOM}px`,
			});
		});
	});

	it('includes the title bar and hidden members of a collapsed group in select all', async () => {
		workflowDocumentStore.setNodeGroups([{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }]);
		const node = createCanvasNodeElement({ id: 'node-1' });
		const groupNode = createCanvasGroupNode({ isCollapsed: true });
		const eventBus = createEventBus<CanvasEventBusEvents>();

		const { container } = renderComponent({
			props: { nodes: [{ ...node, hidden: true }, groupNode], eventBus },
			global: { provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(true) } },
		});

		await waitFor(() =>
			expect(container.querySelector('[data-id="group:g1"]')).toBeInTheDocument(),
		);

		const { getSelectedNodes } = getTestVueFlow();
		eventBus.emit('nodes:selectAll');
		await nextTick();

		expect(getSelectedNodes.value.map(({ id }) => id).sort()).toEqual([groupNode.id, node.id]);
	});

	it('should clear selected members but keep the title bar selected when their group is collapsed', async () => {
		workflowDocumentStore.setNodeGroups([{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }]);

		const nodeGroupView = createNodeGroupViewMock(false);

		const node = createCanvasNodeElement({ id: 'node-1' });
		const groupNode = createCanvasGroupNode();
		const eventBus = createEventBus<CanvasEventBusEvents>();

		const { container, getByTestId } = renderComponent({
			props: { nodes: [node, groupNode], eventBus },
			global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));

		const { getSelectedNodes } = getTestVueFlow();
		eventBus.emit('nodes:selectAll');
		await waitFor(() => expect(getSelectedNodes.value.map(({ id }) => id)).toContain('node-1'));

		await fireEvent.click(getByTestId('canvas-node-group-toggle'));

		await waitFor(() => expect(getSelectedNodes.value.map(({ id }) => id)).not.toContain('node-1'));
		expect(getSelectedNodes.value.map(({ id }) => id)).toContain('group:g1');
	});

	it('should select the group node when a collapsed group member is selected', async () => {
		workflowDocumentStore.setNodeGroups([{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }]);

		const nodeGroupView = createNodeGroupViewMock(true);

		const node = createCanvasNodeElement({ id: 'node-1' });
		const groupNode = createCanvasGroupNode();
		const eventBus = createEventBus<CanvasEventBusEvents>();

		const { container } = renderComponent({
			props: { nodes: [node, groupNode], eventBus },
			global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));

		const { getSelectedNodes } = getTestVueFlow();
		eventBus.emit('nodes:select', { ids: ['node-1'] });

		await waitFor(() => expect(getSelectedNodes.value.map(({ id }) => id)).toEqual(['group:g1']));
	});

	describe('group header click model', () => {
		const setupGroup = async ({ collapsed = false } = {}) => {
			workflowDocumentStore.setNodeGroups([{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }]);
			const nodeGroupView = createNodeGroupViewMock(collapsed);
			const rendered = renderComponent({
				props: {
					nodes: [
						createCanvasNodeElement({ id: 'node-1' }),
						createCanvasGroupNode({ isCollapsed: collapsed }),
					],
				},
				global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
			});

			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(2),
			);

			return { ...rendered, nodeGroupView, vueFlow: getTestVueFlow() };
		};

		it('selects the title bar and toggles collapse on a plain header click', async () => {
			const { getByTestId, nodeGroupView, vueFlow } = await setupGroup();

			await fireEvent.click(getByTestId('canvas-node-group-header'));

			await waitFor(() => expect(nodeGroupView.isGroupCollapsed('g1')).toBe(true));
			// Staying selected pairs the click with Space-to-rename, like nodes.
			expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toContain('group:g1');
		});

		it('expands and selects the whole group when a collapsed header is clicked', async () => {
			const { getByTestId, nodeGroupView, vueFlow } = await setupGroup({ collapsed: true });

			await fireEvent.click(getByTestId('canvas-node-group-header'));

			await waitFor(() => expect(nodeGroupView.isGroupCollapsed('g1')).toBe(false));
			// Expanding extends the title bar's selection to its members.
			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(
					expect.arrayContaining(['group:g1', 'node-1']),
				),
			);
		});

		// event.timeStamp is a readonly getter, so fireEvent can't set it
		// through the event init — shadow it on the instance instead.
		const clickHeaderAt = async (header: HTMLElement, timeStamp: number, detail = 1) => {
			await fireEvent.pointerDown(header);
			const click = createEvent.click(header, { detail });
			Object.defineProperty(click, 'timeStamp', { value: timeStamp });
			await fireEvent(header, click);
		};

		it('toggles only once when a double-click delivers two header clicks', async () => {
			const { getByTestId, nodeGroupView, vueFlow } = await setupGroup();

			const header = getByTestId('canvas-node-group-header');
			// A browser double-click fires two full click gestures in rapid
			// succession with an increasing detail count, then a dblclick.
			await clickHeaderAt(header, 1000, 1);
			await clickHeaderAt(header, 1100, 2);
			await fireEvent.dblClick(header);

			// A second toggle would expand the group right back.
			await waitFor(() => expect(nodeGroupView.isGroupCollapsed('g1')).toBe(true));
			expect(useTelemetry().track).not.toHaveBeenCalledWith(
				'User expanded group',
				expect.anything(),
			);
			expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toContain('group:g1');
		});

		it('treats a fast re-click past the double-click window as a second toggle', async () => {
			const { getByTestId, nodeGroupView } = await setupGroup();

			const header = getByTestId('canvas-node-group-header');
			// Two deliberate clicks: past the suppression window, so each is a
			// separate click sequence (detail resets to 1) and both toggle.
			await clickHeaderAt(header, 1000);
			await waitFor(() => expect(nodeGroupView.isGroupCollapsed('g1')).toBe(true));
			await clickHeaderAt(header, 1400);

			await waitFor(() => expect(nodeGroupView.isGroupCollapsed('g1')).toBe(false));
			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User expanded group',
				expect.objectContaining({ source: 'group-header' }),
			);
		});

		it('selects the title bar without toggling on a modifier click', async () => {
			const { getByTestId, nodeGroupView, vueFlow } = await setupGroup();

			await fireEvent.click(getByTestId('canvas-node-group-header'), { metaKey: true });

			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toContain('group:g1'),
			);
			expect(nodeGroupView.isGroupCollapsed('g1')).toBe(false);
		});

		it('neither toggles nor selects when the rename field is clicked', async () => {
			const { getByTestId, nodeGroupView, vueFlow } = await setupGroup();

			const title = within(getByTestId('canvas-node-group-title'));
			await fireEvent.click(title.getByTestId('inline-edit-preview'));

			expect(nodeGroupView.isGroupCollapsed('g1')).toBe(false);
			expect(vueFlow.getSelectedNodes.value).toHaveLength(0);
		});

		it('toggles a collapsed group when its title text is clicked', async () => {
			// Collapsed groups have no inline rename: the title is part of the
			// plain header surface, so clicking it toggles like the rest.
			const { getByTestId, nodeGroupView } = await setupGroup({ collapsed: true });

			await fireEvent.click(getByTestId('canvas-node-group-collapsed-title'));

			await waitFor(() => expect(nodeGroupView.isGroupCollapsed('g1')).toBe(false));
		});

		it('keeps a multi-selected group selected when a plain header click toggles it', async () => {
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] },
				{ id: 'g2', name: 'Group 2', nodeIds: ['node-2'] },
			]);
			const nodeGroupView = createNodeGroupViewMock(false);
			const { container } = renderComponent({
				props: {
					nodes: [
						createCanvasNodeElement({ id: 'node-1' }),
						createCanvasNodeElement({ id: 'node-2', position: { x: 400, y: 0 } }),
						createCanvasGroupNode({ id: 'g1' }),
						createCanvasGroupNode({ id: 'g2', nodeIds: ['node-2'], position: { x: 400, y: 0 } }),
					],
				},
				global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
			});

			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(4));

			// Both title bars selected, as with cmd+click.
			const vueFlow = getTestVueFlow();
			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!, vueFlow.getNode('group:g2')!]);
			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(
					expect.arrayContaining(['group:g1', 'group:g2']),
				),
			);

			const header = container.querySelector<HTMLElement>(
				'[data-id="group:g1"] [data-test-id="canvas-node-group-header"]',
			)!;
			// Pointerdown precedes the click, as in a real browser gesture.
			await fireEvent.pointerDown(header);
			await fireEvent.click(header);

			await waitFor(() => expect(nodeGroupView.isGroupCollapsed('g1')).toBe(true));
			expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(
				expect.arrayContaining(['group:g1', 'group:g2']),
			);
		});
	});

	describe('group rename via Space', () => {
		beforeEach(() => {
			messagePrompt.mockReset();
		});

		const setupSelectedGroup = async ({ collapsed }: { collapsed: boolean }) => {
			workflowDocumentStore.setScopes(['workflow:update']);
			vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
			]);
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['a', 'b'],
				isCollapsed: collapsed,
			});
			const rendered = renderComponent({
				props: { nodes: [groupNode] },
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(collapsed) },
				},
			});
			await waitFor(() => expect(rendered.getByTestId('canvas-node-group')).toBeInTheDocument());

			const vueFlow = getTestVueFlow();
			const graphNode = vueFlow.getNode(groupNode.id)!;
			vueFlow.addSelectedNodes([graphNode]);
			await waitFor(() => expect(vueFlow.getNode(groupNode.id)?.selected).toBe(true));

			return { group, groupNode, ...rendered };
		};

		const pressSpace = async () => {
			await fireEvent.keyDown(document, { key: ' ', view: window });
			await fireEvent.keyUp(document, { key: ' ', view: window });
		};

		it('renames a collapsed group through the prompt on Space', async () => {
			messagePrompt.mockResolvedValue({ action: 'confirm', value: 'Better name' });
			const { group } = await setupSelectedGroup({ collapsed: true });

			await pressSpace();

			await waitFor(() =>
				expect(workflowDocumentStore.getGroupById(group.id)?.name).toBe('Better name'),
			);
			expect(messagePrompt).toHaveBeenCalledTimes(1);
		});

		it('keeps the name when the prompt is dismissed', async () => {
			messagePrompt.mockResolvedValue({ action: 'cancel', value: 'Ignored' });
			const { group } = await setupSelectedGroup({ collapsed: true });

			await pressSpace();

			await waitFor(() => expect(messagePrompt).toHaveBeenCalledTimes(1));
			expect(workflowDocumentStore.getGroupById(group.id)?.name).toBe('My Group');
		});

		it('focuses the inline title editor instead of the prompt for an expanded group', async () => {
			const { getByTestId } = await setupSelectedGroup({ collapsed: false });

			await pressSpace();

			const title = within(getByTestId('canvas-node-group-title'));
			await waitFor(() => expect(title.getByTestId('inline-edit-input')).toBeInTheDocument());
			expect(messagePrompt).not.toHaveBeenCalled();
		});

		it('renames the group, not a member node, when the whole group is selected', async () => {
			// Clicking a collapsed header expands the group and selects the title
			// bar plus its members — Space must then target the group.
			workflowDocumentStore.setScopes(['workflow:update']);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
			]);
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['a', 'b'],
				isCollapsed: false,
			});
			const rendered = renderComponent({
				props: {
					nodes: [
						groupNode,
						createCanvasNodeElement({ id: 'a', position: { x: 40, y: 40 } }),
						createCanvasNodeElement({ id: 'b', position: { x: 200, y: 40 } }),
					],
				},
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});
			await waitFor(() => expect(rendered.getByTestId('canvas-node-group')).toBeInTheDocument());

			const vueFlow = getTestVueFlow();
			const graphNode = vueFlow.getNode(groupNode.id)!;
			vueFlow.addSelectedNodes([graphNode, vueFlow.getNode('a')!, vueFlow.getNode('b')!]);
			await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(3));

			await pressSpace();

			const title = within(rendered.getByTestId('canvas-node-group-title'));
			await waitFor(() => expect(title.getByTestId('inline-edit-input')).toBeInTheDocument());
			expect(rendered.emitted()['update:node:name']).toBeUndefined();
			expect(messagePrompt).not.toHaveBeenCalled();
		});

		it('flags duplicate group names inline in the prompt', async () => {
			messagePrompt.mockResolvedValue({ action: 'cancel', value: '' });
			const { group } = await setupSelectedGroup({ collapsed: true });
			// Another group whose name the rename could collide with.
			workflowDocumentStore.createGroup(['x'], 'Taken');

			await pressSpace();

			await waitFor(() => expect(messagePrompt).toHaveBeenCalledTimes(1));
			const options = messagePrompt.mock.calls[0][2] as {
				inputValidator: (value: string) => string | true;
			};
			expect(options.inputValidator('Taken')).toBe('A group with this name already exists');
			expect(options.inputValidator('  Taken  ')).toBe('A group with this name already exists');
			// Keeping the current name and picking a fresh one stay valid.
			expect(options.inputValidator(group.name)).toBe(true);
			expect(options.inputValidator('Fresh name')).toBe(true);
			expect(options.inputValidator('   ')).toBe('Invalid Name');
		});

		it('opens the prompt from the context menu rename on a collapsed group', async () => {
			messagePrompt.mockResolvedValue({ action: 'confirm', value: 'Menu name' });
			const { group, getByTestId } = await setupSelectedGroup({ collapsed: true });

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));
			await waitFor(() =>
				expect(getByTestId('context-menu-item-rename_group')).toBeInTheDocument(),
			);
			await fireEvent.click(getByTestId('context-menu-item-rename_group'));

			await waitFor(() =>
				expect(workflowDocumentStore.getGroupById(group.id)?.name).toBe('Menu name'),
			);
		});
	});

	describe('inline group rename', () => {
		const setupExpandedGroup = async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
			]);
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['a', 'b'],
				isCollapsed: false,
			});
			const rendered = renderComponent({
				props: { nodes: [groupNode] },
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});
			await waitFor(() => expect(rendered.getByTestId('canvas-node-group')).toBeInTheDocument());

			return { group, ...rendered };
		};

		const commitInlineRename = async (
			rendered: Awaited<ReturnType<typeof setupExpandedGroup>>,
			name: string,
		) => {
			const title = within(rendered.getByTestId('canvas-node-group-title'));
			await fireEvent.click(title.getByTestId('inline-edit-preview'));
			const input = title.getByTestId('inline-edit-input') as HTMLInputElement;
			await fireEvent.update(input, name);
			await fireEvent.keyDown(input, { key: 'Enter' });
			return input;
		};

		it("rejects an inline rename to another group's name", async () => {
			const rendered = await setupExpandedGroup();
			// Another group whose name the rename could collide with.
			workflowDocumentStore.createGroup(['x'], 'Taken');

			const input = await commitInlineRename(rendered, 'Taken');

			expect(showToast).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'error',
					title: 'Group not renamed',
					message: 'A group with this name already exists',
				}),
			);
			// Neither renamed nor silently uniquified.
			expect(workflowDocumentStore.getGroupById(rendered.group.id)?.name).toBe('My Group');
			// The editor re-opens (data-focused mirrors reka's edit mode, which a
			// plain commit exits — see the fresh-name test) holding the rejected
			// value so the user can correct it.
			const title = within(rendered.getByTestId('canvas-node-group-title'));
			await waitFor(() =>
				expect(title.getByTestId('inline-editable-area')).toHaveAttribute('data-focused'),
			);
			expect(input).toHaveValue('Taken');
			expect(input).toHaveFocus();
		});

		it('applies an inline rename to a fresh name without a toast', async () => {
			const rendered = await setupExpandedGroup();

			await commitInlineRename(rendered, 'Fresh name');

			await waitFor(() =>
				expect(workflowDocumentStore.getGroupById(rendered.group.id)?.name).toBe('Fresh name'),
			);
			expect(showToast).not.toHaveBeenCalled();
			// A successful commit leaves edit mode.
			const title = within(rendered.getByTestId('canvas-node-group-title'));
			expect(title.getByTestId('inline-editable-area')).not.toHaveAttribute('data-focused');
		});
	});

	describe('group toolbar extract and selection toolbar suppression', () => {
		beforeEach(() => {
			isSelectionExtractableMock.mockImplementation(() => ({ valid: true }));
		});

		afterEach(() => {
			isSelectionExtractableMock.mockImplementation(() => ({ valid: false }));
		});

		const setupExpandedGroupWithLooseNodes = async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
				createTestNode({ id: 'c', name: 'Node C' }),
				createTestNode({ id: 'd', name: 'Node D' }),
			]);
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['a', 'b'],
				isCollapsed: false,
			});
			const rendered = renderComponent({
				props: {
					nodes: [
						groupNode,
						createCanvasNodeElement({ id: 'a', position: { x: 40, y: 40 } }),
						createCanvasNodeElement({ id: 'b', position: { x: 200, y: 40 } }),
						createCanvasNodeElement({ id: 'c', position: { x: 400, y: 300 } }),
						createCanvasNodeElement({ id: 'd', position: { x: 600, y: 300 } }),
					],
				},
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});
			await waitFor(() => expect(rendered.getByTestId('canvas-node-group')).toBeInTheDocument());
			return { group, groupNode, ...rendered };
		};

		it('selects an expanded empty group when its anchor is selected', async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			workflowDocumentStore.setNodes([
				createTestNode({
					id: 'anchor',
					type: NO_OP_NODE_TYPE,
					parameters: { emptyGroupAnchor: true },
				}),
			]);
			const group = workflowDocumentStore.createGroup(['anchor'], 'Empty group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['anchor'],
				isCollapsed: false,
			});
			groupNode.data!.isEmptyGroup = true;
			const rendered = renderComponent({
				props: {
					nodes: [groupNode, createCanvasNodeElement({ id: 'anchor', position: { x: 40, y: 40 } })],
				},
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});
			const vueFlow = getTestVueFlow();

			await waitFor(() => expect(vueFlow.getNode('anchor')).toBeDefined());
			vueFlow.addSelectedNodes([vueFlow.getNode('anchor')!]);

			await waitFor(() => expect(getSelectionRing(rendered.container)).toBeInTheDocument());
		});

		it('hides the selection toolbar when the selection is exactly one group', async () => {
			const { groupNode, queryByTestId } = await setupExpandedGroupWithLooseNodes();
			const vueFlow = getTestVueFlow();

			// Control: an extractable multi-node selection outside the group
			// shows the selection toolbar.
			vueFlow.addSelectedNodes([vueFlow.getNode('c')!, vueFlow.getNode('d')!]);
			await waitFor(() => expect(queryByTestId('canvas-selection-toolbar')).toBeInTheDocument());

			// The group as a unit (title bar plus only its members) acts through
			// the group's own toolbar instead.
			vueFlow.removeSelectedNodes([...vueFlow.getSelectedNodes.value]);
			vueFlow.addSelectedNodes([
				vueFlow.getNode(groupNode.id)!,
				vueFlow.getNode('a')!,
				vueFlow.getNode('b')!,
			]);
			await waitFor(() => expect(queryByTestId('canvas-selection-toolbar')).toBeNull());
		});

		it('emits extract-workflow with the member ids from the group toolbar convert button', async () => {
			const rendered = await setupExpandedGroupWithLooseNodes();

			await waitFor(() =>
				expect(rendered.getByTestId('canvas-node-group-extract')).toBeInTheDocument(),
			);
			await fireEvent.click(rendered.getByTestId('canvas-node-group-extract'));

			expect(rendered.emitted()['extract-workflow']).toEqual([[['a', 'b']]]);
		});

		it('hides the convert button when the group is not extractable', async () => {
			isSelectionExtractableMock.mockImplementation(() => ({ valid: false }));
			const rendered = await setupExpandedGroupWithLooseNodes();

			expect(rendered.queryByTestId('canvas-node-group-extract')).toBeNull();
		});

		it('hides the convert button when executeWorkflow is excluded', async () => {
			vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockImplementation(
				(type) => type === EXECUTE_WORKFLOW_NODE_TYPE,
			);

			const rendered = await setupExpandedGroupWithLooseNodes();

			expect(rendered.queryByTestId('canvas-node-group-extract')).toBeNull();
		});
	});

	describe('expanded group selection', () => {
		const setupExpandedGroup = async (initialCollapsed = false) => {
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['node-1', 'node-2'] },
			]);

			const nodeGroupView = createNodeGroupViewMock(initialCollapsed);
			const nodes = [
				createCanvasNodeElement({ id: 'node-1', label: 'Node 1' }),
				createCanvasNodeElement({ id: 'node-2', label: 'Node 2', position: { x: 200, y: 0 } }),
				createCanvasGroupNode({ nodeIds: ['node-1', 'node-2'] }),
			];

			const rendered = renderComponent({
				props: { nodes },
				global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
			});

			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(3),
			);

			return { ...rendered, vueFlow: getTestVueFlow() };
		};

		const selectedIds = (vueFlow: ReturnType<typeof getTestVueFlow>) =>
			vueFlow.getSelectedNodes.value.map(({ id }) => id).sort();

		it('selects all members when the title bar is selected', async () => {
			const { vueFlow } = await setupExpandedGroup();
			const groupNode = vueFlow.getNode('group:g1');

			vueFlow.addSelectedNodes([groupNode!]);

			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['group:g1', 'node-1', 'node-2']));
		});

		it('selects the title bar when all members are selected', async () => {
			const { vueFlow } = await setupExpandedGroup();

			vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!, vueFlow.getNode('node-2')!]);

			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['group:g1', 'node-1', 'node-2']));
		});

		it('deselects the title bar when a member leaves a full selection', async () => {
			const { vueFlow } = await setupExpandedGroup();

			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!]);
			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['group:g1', 'node-1', 'node-2']));

			vueFlow.removeSelectedNodes([vueFlow.getNode('node-1')!]);

			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['node-2']));
		});

		it('deselects the members when the title bar leaves a full selection', async () => {
			const { vueFlow } = await setupExpandedGroup();

			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!]);
			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['group:g1', 'node-1', 'node-2']));

			vueFlow.removeSelectedNodes([vueFlow.getNode('group:g1')!]);

			await waitFor(() => expect(selectedIds(vueFlow)).toEqual([]));
		});

		it('keeps partial member selections without selecting the title bar', async () => {
			const { vueFlow } = await setupExpandedGroup();

			vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!]);

			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['node-1']));
		});

		it('keeps a sole expanded group member selectable without selecting the title bar', async () => {
			workflowDocumentStore.setNodeGroups([{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }]);
			const rendered = renderComponent({
				props: {
					nodes: [
						createCanvasNodeElement({ id: 'node-1', label: 'Node 1' }),
						createCanvasGroupNode({ nodeIds: ['node-1'] }),
					],
				},
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});

			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(2),
			);

			const vueFlow = getTestVueFlow();
			vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!]);

			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(['node-1']),
			);
		});

		it('extends the selection to members when a selected group is expanded', async () => {
			const { vueFlow, getByTestId } = await setupExpandedGroup(true);

			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!]);
			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['group:g1']));

			await fireEvent.click(getByTestId('canvas-node-group-toggle'));

			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['group:g1', 'node-1', 'node-2']));
		});

		it('hides member selection rings while the whole group is selected', async () => {
			const { vueFlow, container } = await setupExpandedGroup();

			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!]);
			await waitFor(() => expect(selectedIds(vueFlow)).toEqual(['group:g1', 'node-1', 'node-2']));

			// Members carry no individual selection ring; the group surfaces it.
			await waitFor(() => {
				expect(
					container.querySelector('[data-id="node-1"] [data-test-id="canvas-node"]'),
				).not.toHaveClass('selected');
				expect(getSelectionRing(container)).toBeInTheDocument();
			});

			// A partial selection shows individual rings again.
			vueFlow.removeSelectedNodes([vueFlow.getNode('node-1')!]);
			await waitFor(() => {
				expect(
					container.querySelector('[data-id="node-2"] [data-test-id="canvas-node"]'),
				).toHaveClass('selected');
				expect(getSelectionRing(container)).not.toBeInTheDocument();
			});
		});
	});

	describe('selection box', () => {
		const setupGroupAndLooseNode = async (initialCollapsed: boolean) => {
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['node-1', 'node-2'] },
			]);

			const nodes = [
				createCanvasNodeElement({ id: 'node-1', label: 'Node 1' }),
				createCanvasNodeElement({ id: 'node-2', label: 'Node 2', position: { x: 200, y: 0 } }),
				createCanvasNodeElement({ id: 'node-3', label: 'Node 3', position: { x: 800, y: 0 } }),
				createCanvasGroupNode({ nodeIds: ['node-1', 'node-2'] }),
			];

			const rendered = renderComponent({
				props: { nodes },
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(initialCollapsed) },
				},
			});

			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(4),
			);

			return { ...rendered, vueFlow: getTestVueFlow() };
		};

		it('keeps the selection box when a collapsed group is selected alongside a node', async () => {
			const { vueFlow } = await setupGroupAndLooseNode(true);

			vueFlow.nodesSelectionActive.value = true;
			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!, vueFlow.getNode('node-3')!]);

			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id).sort()).toEqual([
					'group:g1',
					'node-3',
				]),
			);
			expect(vueFlow.nodesSelectionActive.value).toBe(true);
		});

		it('drops the selection box when the selection folds into a single group', async () => {
			const { vueFlow } = await setupGroupAndLooseNode(false);

			vueFlow.nodesSelectionActive.value = true;
			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!]);

			await waitFor(() => expect(vueFlow.nodesSelectionActive.value).toBe(false));
		});

		it('sizes the selection box to include expanded group frames', async () => {
			const { vueFlow, getByTestId } = await setupGroupAndLooseNode(false);

			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!, vueFlow.getNode('node-3')!]);
			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toHaveLength(4),
			);

			// The group's data.nodesRect is 300x100 at (0, 0); its expanded frame
			// spans the header plus vertical paddings below the title bar node.
			const { expanded } = computeGroupFrameRects({ x: 0, y: 0, width: 300, height: 100 });

			await waitFor(() => {
				const style = getByTestId('canvas').style;
				expect(style.getPropertyValue('--canvas-selection-box--height')).toBe(
					`${expanded.height}px`,
				);
				// Bounds stretch from the group frame's left edge to the loose node.
				expect(style.getPropertyValue('--canvas-selection-box--left')).toBe('0px');
				expect(style.getPropertyValue('--canvas-selection-box--width')).toBe('800px');
			});
		});
	});

	it('should expand a selected collapsed group to its members when copying', async () => {
		const groupNode = createCanvasGroupElement({ id: 'g1', nodeIds: ['node-1', 'node-2'] });

		const { container, emitted } = renderComponent({
			props: { nodes: [groupNode] },
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

		const { addSelectedNodes, nodes: graphNodes } = getTestVueFlow();
		addSelectedNodes(graphNodes.value);

		await fireEvent.keyDown(document, { key: 'c', ctrlKey: true, metaKey: true });

		// The group title bar isn't a real node, so copy must carry its members.
		expect(emitted()['copy:nodes']).toEqual([[['node-1', 'node-2']]]);
	});

	describe('shortcuts disabled in canvas-only mode', () => {
		const shortcuts = [
			{ name: 'save:workflow', event: { key: 's', ctrlKey: true, metaKey: true } },
			{
				name: 'create:workflow',
				event: { key: 'n', ctrlKey: true, metaKey: true, altKey: true },
			},
		];

		const setCanvasOnly = (canvasOnly: boolean) => {
			const settingsStore = mockedStore(useSettingsStore);
			settingsStore.settings = { ...defaultSettings, canvasOnly };
		};

		it.each(shortcuts)('emits `$name` when canvas-only mode is off', async ({ name, event }) => {
			setCanvasOnly(false);

			const { container, emitted } = renderComponent();
			await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());

			await fireEvent.keyDown(document, event);

			expect(emitted()[name]).toEqual([[]]);
		});

		it.each(shortcuts)(
			'does not emit `$name` when canvas-only mode is on',
			async ({ name, event }) => {
				setCanvasOnly(true);

				const { container, emitted } = renderComponent();
				await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());

				await fireEvent.keyDown(document, event);

				expect(emitted()[name]).toBeUndefined();
			},
		);
	});

	it('should emit `update:nodes:position` event', async () => {
		const nodes = [createCanvasNodeElement()];
		const { container, emitted } = renderComponent({
			props: {
				nodes,
			},
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

		const node = container.querySelector(`[data-id="${nodes[0].id}"]`) as Element;
		await fireEvent.mouseDown(node, { view: window });
		await fireEvent.mouseMove(node, {
			view: window,
			clientX: 20,
			clientY: 20,
		});
		await fireEvent.mouseMove(node, {
			view: window,
			clientX: 40,
			clientY: 40,
		});
		await fireEvent.mouseUp(node, { view: window });

		// The position that Vue Flow dragged and snapped the node to
		const draggedPosition = getTestVueFlow().getNode('1')?.position;
		expect(draggedPosition).not.toEqual({ x: 100, y: 100 });
		// Vue Flow snaps the dragged node to the grid
		expect(draggedPosition!.x % GRID_SIZE).toBe(0);
		expect(draggedPosition!.y % GRID_SIZE).toBe(0);
		expect(emitted()['update:nodes:position']).toEqual([
			[
				[
					{
						id: '1',
						position: draggedPosition,
					},
				],
			],
		]);
	});

	it('places a newly added agent by its handle when its rendered height is first measured', async () => {
		const agent = createTestNode({
			id: 'agent',
			name: 'Agent',
			position: [112, 112],
			type: MESSAGE_AN_AGENT_NODE_TYPE,
			typeVersion: 2,
		});
		workflowDocumentStore.addNode(agent);
		const geometryStore = useAgentNodeCanvasGeometryStore();
		geometryStore.setPendingCenterY(canvasId, agent.id, 176);
		// The card reports its content once loaded; only then does its size count.
		geometryStore.setNodeContentKey(canvasId, agent.id, 'summary');

		const { container } = renderComponent({
			props: {
				nodes: [
					createCanvasNodeElement({
						id: agent.id,
						position: { x: 112, y: 112 },
						data: {
							type: agent.type,
							typeVersion: agent.typeVersion,
						},
					}),
				],
			},
		});

		await waitFor(() =>
			expect(container.querySelector(`[data-id="${agent.id}"]`)).toBeInTheDocument(),
		);

		const vueFlow = getTestVueFlow();
		await vueFlow.emits.nodesChange(
			new NodeChangeset([
				{ id: agent.id, type: 'dimensions', dimensions: { width: 320, height: 224 } },
			]),
		);

		expect(workflowDocumentStore.getNodeById(agent.id)?.position).toEqual([112, 64]);
	});

	it('should emit `update:node:name` event', async () => {
		const nodes = [createCanvasNodeElement()];
		const { container, emitted } = renderComponent({
			props: {
				nodes,
			},
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

		const node = container.querySelector(`[data-id="${nodes[0].id}"]`) as Element;

		const { addSelectedNodes, nodes: graphNodes } = getTestVueFlow();
		addSelectedNodes(graphNodes.value);

		await waitFor(() => expect(container.querySelector('.selected')).toBeInTheDocument());

		await fireEvent.keyDown(node, { key: ' ', view: window });
		await fireEvent.keyUp(node, { key: ' ', view: window });

		expect(emitted()['update:node:name']).toEqual([['1']]);
	});

	it('should update viewport if nodes:select event is received with panIntoView=true', async () => {
		// Pan without animation: jsdom has no layout, and the animated zoom of Vue Flow 2 needs one.
		// The tests in 'pan into view' check the animation duration.
		mockedStore(useSettingsStore).settings = { ...defaultSettings, inE2ETests: true };
		const node = createCanvasNodeElement({ position: { x: -1000, y: -500 } });

		renderComponent({
			props: {
				id: 'c0',
				nodes: [node],
				eventBus: canvasEventBus,
			},
		});

		const { getViewport } = getTestVueFlow();

		expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 });
		canvasEventBus.emit('nodes:select', { ids: [node.id], panIntoView: true });
		await waitFor(() => expect(getViewport()).toEqual({ x: 1100, y: 600, zoom: 1 }));
	});

	it('should not emit `update:node:name` event if long key press', async () => {
		vi.useFakeTimers();

		const nodes = [createCanvasNodeElement()];
		const { container, emitted } = renderComponent({
			props: {
				nodes,
			},
		});

		await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

		const node = container.querySelector(`[data-id="${nodes[0].id}"]`) as Element;

		const { addSelectedNodes, nodes: graphNodes } = getTestVueFlow();
		addSelectedNodes(graphNodes.value);

		await waitFor(() => expect(container.querySelector('.selected')).toBeInTheDocument());

		await fireEvent.keyDown(node, { key: ' ', view: window });
		await vi.advanceTimersByTimeAsync(1000);
		await fireEvent.keyUp(node, { key: ' ', view: window });

		expect(emitted()['update:node:name']).toBeUndefined();
	});

	describe('minimap', () => {
		const minimapVisibilityDelay = 1000;
		const minimapTransitionDuration = 300;

		it('should show minimap for 1sec after panning', async () => {
			vi.useFakeTimers();

			const nodes = [createCanvasNodeElement()];
			const { getByTestId, container } = renderComponent({
				props: {
					nodes,
				},
			});

			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

			const canvas = getByTestId('canvas');
			const pane = canvas.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			await fireEvent.keyDown(pane, { view: window, key: ' ' });
			await fireEvent.mouseDown(pane, { view: window });
			await fireEvent.mouseMove(pane, {
				view: window,
				clientX: 100,
				clientY: 100,
			});
			await fireEvent.mouseUp(pane, { view: window });
			await fireEvent.keyUp(pane, { view: window, key: ' ' });

			vi.advanceTimersByTime(minimapTransitionDuration);
			await waitFor(() => expect(getByTestId('canvas-minimap')).toBeVisible());
			vi.advanceTimersByTime(minimapVisibilityDelay + minimapTransitionDuration);
			await waitFor(() => expect(getByTestId('canvas-minimap')).not.toBeVisible());
		});

		it('should keep minimap visible when hovered', async () => {
			vi.useFakeTimers();

			const nodes = [createCanvasNodeElement()];
			const { getByTestId, container } = renderComponent({
				props: {
					nodes,
				},
			});

			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

			const canvas = getByTestId('canvas');
			const pane = canvas.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			await fireEvent.keyDown(pane, { view: window, key: ' ' });
			await fireEvent.mouseDown(pane, { view: window });
			await fireEvent.mouseMove(pane, {
				view: window,
				clientX: 100,
				clientY: 100,
			});
			await fireEvent.mouseUp(pane, { view: window });
			await fireEvent.keyUp(pane, { view: window, key: ' ' });

			vi.advanceTimersByTime(minimapTransitionDuration);
			await waitFor(() => expect(getByTestId('canvas-minimap')).toBeVisible());

			await fireEvent.mouseEnter(getByTestId('canvas-minimap'));
			vi.advanceTimersByTime(minimapVisibilityDelay + minimapTransitionDuration);
			await waitFor(() => expect(getByTestId('canvas-minimap')).toBeVisible());

			await fireEvent.mouseLeave(getByTestId('canvas-minimap'));
			vi.advanceTimersByTime(minimapVisibilityDelay + minimapTransitionDuration);
			await waitFor(() => expect(getByTestId('canvas-minimap')).not.toBeVisible());
		});
	});

	describe('background', () => {
		it('should render default background', () => {
			const { container } = renderComponent();
			const patternCanvas = container.querySelector('#pattern-canvas');
			expect(patternCanvas).toBeInTheDocument();
			expect(patternCanvas?.innerHTML).toContain('<circle');
			expect(patternCanvas?.innerHTML).not.toContain('<path');
		});

		it('should render striped background', () => {
			const { container } = renderComponent({ props: { readOnly: true } });
			const patternCanvas = container.querySelector('#pattern-canvas');
			expect(patternCanvas).toBeInTheDocument();
			expect(patternCanvas?.innerHTML).toContain('<path');
			expect(patternCanvas?.innerHTML).not.toContain('<circle');
		});

		it('should render default background in read-only mode when striped background is disabled', () => {
			const { container } = renderComponent({
				props: { readOnly: true, stripedBackground: false },
			});
			const patternCanvas = container.querySelector('#pattern-canvas');
			expect(patternCanvas).toBeInTheDocument();
			expect(patternCanvas?.innerHTML).toContain('<circle');
			expect(patternCanvas?.innerHTML).not.toContain('<path');
		});
	});

	describe('simulate', () => {
		it('should render simulate node', async () => {
			const nodes = [
				createCanvasNodeElement({
					id: '1',
					label: 'Node',
					position: { x: 200, y: 200 },
					data: {
						type: SIMULATE_NODE_TYPE,
						typeVersion: 1,
					},
				}),
			];

			const { container } = renderComponent({
				props: {
					nodes,
				},
			});

			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

			expect(container.querySelector('.icon')).toBeInTheDocument();
		});
	});

	describe('hideControls prop', () => {
		it('should not render CanvasControlButtons when hideControls is true', () => {
			const { queryByTestId } = renderComponent({
				props: {
					hideControls: true,
				},
			});

			expect(queryByTestId('canvas-controls')).not.toBeInTheDocument();
		});
	});

	describe('delete / backspace on group title bar', () => {
		it("deletes a collapsed group's member nodes when backspace is pressed with a group title bar selected", async () => {
			const group = workflowDocumentStore.createGroup([], 'My Group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['a', 'b'],
			});

			const { container, emitted } = renderComponent({
				props: { nodes: [groupNode] },
			});

			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

			const { addSelectedNodes, nodes: graphNodes } = getTestVueFlow();
			addSelectedNodes(graphNodes.value);

			await fireEvent.keyDown(document, { key: 'Backspace' });
			await fireEvent.keyUp(document, { key: 'Backspace' });

			expect(emitted()['delete:nodes']?.[0]).toEqual([['a', 'b'], [group.id]]);
		});

		it('only suppresses anchor preservation for explicitly selected groups', async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a1', name: 'Node A1' }),
				createTestNode({ id: 'a2', name: 'Node A2' }),
				createTestNode({ id: 'b1', name: 'Node B1' }),
			]);
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['a1', 'a2'] },
				{ id: 'g2', name: 'Group 2', nodeIds: ['b1'] },
			]);

			const rendered = renderComponent({
				props: {
					nodes: [
						createCanvasGroupElement({ id: 'g1', nodeIds: ['a1', 'a2'] }),
						createCanvasGroupElement({ id: 'g2', nodeIds: ['b1'], position: { x: 400, y: 0 } }),
						createCanvasNodeElement({ id: 'a1', label: 'Node A1' }),
						createCanvasNodeElement({ id: 'a2', label: 'Node A2' }),
						createCanvasNodeElement({ id: 'b1', label: 'Node B1', position: { x: 400, y: 120 } }),
					],
				},
				global: {
					provide: {
						[NodeGroupViewKey as symbol]: createNodeGroupViewMock(false),
					},
				},
			});

			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(5),
			);

			const vueFlow = getTestVueFlow();
			vueFlow.addSelectedNodes([vueFlow.getNode('group:g1')!, vueFlow.getNode('b1')!]);
			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(
					expect.arrayContaining(['group:g1', 'a1', 'a2', 'b1']),
				),
			);

			await fireEvent.keyDown(document, { key: 'Backspace' });
			await fireEvent.keyUp(document, { key: 'Backspace' });

			const deleteEvent = rendered.emitted()['delete:nodes']?.at(-1) as
				| [string[], string[]?]
				| undefined;
			const [ids, deleteWholeGroupIds] = deleteEvent ?? [];
			expect(ids).toEqual(expect.arrayContaining(['a1', 'a2', 'b1']));
			expect(deleteWholeGroupIds).toEqual(['g1']);
		});
	});

	describe('group selection reconciliation', () => {
		it('replaces the node clicked inside a fully selected regular group', async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
			]);
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const memberA = createCanvasNodeElement({ id: 'a', label: 'Node A' });
			const memberB = createCanvasNodeElement({
				id: 'b',
				label: 'Node B',
				position: { x: 300, y: 100 },
			});
			const rendered = renderComponent({
				props: {
					nodes: [
						createCanvasGroupElement({ id: group.id, name: group.name, nodeIds: ['a', 'b'] }),
						memberA,
						memberB,
					],
				},
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});
			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(3),
			);

			const vueFlow = getTestVueFlow();
			vueFlow.addSelectedNodes([
				vueFlow.getNode(`group:${group.id}`)!,
				vueFlow.getNode('a')!,
				vueFlow.getNode('b')!,
			]);
			await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(3));

			await fireEvent.click(rendered.container.querySelector('[data-id="b"]')!);
			await waitFor(() =>
				expect(vueFlow.getSelectedNodes.value.map(({ id }) => id)).toEqual(['b']),
			);
			await fireEvent.keyDown(document, { key: 'r' });
			await fireEvent.keyUp(document, { key: 'r' });

			expect(rendered.emitted()['replace:node']).toEqual([['b']]);
		});

		it('folds the selection into the group when one is created around fully selected nodes', async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
			]);
			const memberA = createCanvasNodeElement({ id: 'a', label: 'Node A' });
			const memberB = createCanvasNodeElement({
				id: 'b',
				label: 'Node B',
				position: { x: 300, y: 100 },
			});
			const rendered = renderComponent({
				props: { nodes: [memberA, memberB] },
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});
			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(2),
			);

			const { addSelectedNodes, getNode, getSelectedNodes, nodesSelectionActive } =
				getTestVueFlow();
			addSelectedNodes([getNode('a')!, getNode('b')!]);
			nodesSelectionActive.value = true;
			await waitFor(() => expect(getSelectedNodes.value).toHaveLength(2));

			// The title bar node mounts a pass after the group is created, as in
			// the real mapping flow — without any selection change.
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			await rendered.rerender({
				nodes: [
					createCanvasGroupElement({ id: group.id, name: group.name, nodeIds: ['a', 'b'] }),
					memberA,
					memberB,
				],
			});

			await waitFor(() =>
				expect([...getSelectedNodes.value.map(({ id }) => id)].sort()).toEqual([
					'a',
					'b',
					`group:${group.id}`,
				]),
			);
			// The selection now folds into a single element — the box goes away
			expect(nodesSelectionActive.value).toBe(false);
		});

		it('folds an already-selected single node into a newly created group', async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			workflowDocumentStore.setNodes([createTestNode({ id: 'a', name: 'Node A' })]);
			const member = createCanvasNodeElement({ id: 'a', label: 'Node A' });
			const rendered = renderComponent({
				props: { nodes: [member] },
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
				},
			});
			await waitFor(() =>
				expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(1),
			);

			const { addSelectedNodes, getNode, getSelectedNodes } = getTestVueFlow();
			addSelectedNodes([getNode('a')!]);
			await waitFor(() => expect(getSelectedNodes.value.map(({ id }) => id)).toEqual(['a']));

			const group = workflowDocumentStore.createGroup(['a'], 'My Group');
			await rendered.rerender({
				nodes: [
					createCanvasGroupElement({ id: group.id, name: group.name, nodeIds: ['a'] }),
					member,
				],
			});

			await waitFor(() =>
				expect([...getSelectedNodes.value.map(({ id }) => id)].sort()).toEqual([
					'a',
					`group:${group.id}`,
				]),
			);
		});
	});

	describe('group context menu', () => {
		// The context menu state is a module-scoped singleton — reset it so an
		// open menu can't leak into other tests.
		afterEach(() => {
			useContextMenu().close();
		});

		async function renderWithGroup(
			props: { readOnly?: boolean; suppressInteraction?: boolean } = {},
			{
				initialCollapsed = true,
				withMemberElements = false,
			}: { initialCollapsed?: boolean; withMemberElements?: boolean } = {},
		) {
			// The menu items are disabled unless the workflow is editable: these
			// tests run without a router, so isReadOnlyView would resolve to true.
			workflowDocumentStore.setScopes(['workflow:update']);
			vi.spyOn(useUIStore(), 'isReadOnlyView', 'get').mockReturnValue(false);
			// Member nodes must resolve for the group menu to show the bulk actions.
			// The loose node resolves too, so it counts as an ungrouped document
			// node for the groups-only expand/collapse rule.
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
				createTestNode({ id: 'node-3', name: 'Node 3' }),
			]);
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['a', 'b'],
			});
			const looseNode = createCanvasNodeElement({
				id: 'node-3',
				label: 'Node 3',
				position: { x: 600, y: 0 },
			});
			// Expanded groups render their members as canvas elements — include
			// them when a test exercises member selection.
			const memberElements = withMemberElements
				? [
						createCanvasNodeElement({ id: 'a', label: 'Node A', position: { x: 40, y: 40 } }),
						createCanvasNodeElement({ id: 'b', label: 'Node B', position: { x: 200, y: 40 } }),
					]
				: [];

			const rendered = renderComponent({
				props: { nodes: [groupNode, looseNode, ...memberElements], ...props },
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(initialCollapsed) },
				},
			});
			await waitFor(() => expect(rendered.getByTestId('canvas-node-group')).toBeInTheDocument());

			return { group, groupNode, looseNode, ...rendered };
		}

		it('shows the group actions and the bulk actions when right-clicking a group title bar', async () => {
			const { getByTestId } = await renderWithGroup();

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));

			await waitFor(() =>
				expect(getByTestId('context-menu-item-rename_group')).toBeInTheDocument(),
			);
			expect(getByTestId('context-menu-item-rename_group')).not.toHaveAttribute('aria-disabled');
			// Space renames the selected group; the menu advertises the shortcut.
			expect(getByTestId('context-menu-item-rename_group')).toHaveTextContent('Space');
			expect(getByTestId('context-menu-item-ungroup_nodes')).toBeInTheDocument();
			expect(getByTestId('context-menu-item-ungroup_nodes')).not.toHaveAttribute('aria-disabled');
			expect(getByTestId('context-menu-item-copy')).toHaveTextContent('Copy group');
			expect(getByTestId('context-menu-item-delete')).toHaveTextContent('Delete group');
		});

		it('selects the group when right-clicking its title bar', async () => {
			const { group, getByTestId } = await renderWithGroup();

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));

			const { getSelectedNodes } = getTestVueFlow();
			await waitFor(() =>
				expect(getSelectedNodes.value.map(({ id }) => id)).toEqual([`group:${group.id}`]),
			);
		});

		it('keeps the selection when right-clicking the selected expanded group', async () => {
			const { group, getByTestId } = await renderWithGroup(
				{},
				{ initialCollapsed: false, withMemberElements: true },
			);

			// A fully selected expanded group: title bar plus every member
			const { addSelectedNodes, getNode, getSelectedNodes } = getTestVueFlow();
			addSelectedNodes([getNode(`group:${group.id}`)!, getNode('a')!, getNode('b')!]);
			await waitFor(() => expect(getSelectedNodes.value).toHaveLength(3));

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));

			await waitFor(() => expect(useContextMenu().isOpen.value).toBe(true));
			expect(useContextMenu().target.value?.source).toBe('group');
			// Reselecting the group must not round-trip through a state the
			// selection reconciler reads as a title-bar deselect.
			expect(getSelectedNodes.value.map(({ id }) => id).sort()).toEqual([
				'a',
				'b',
				`group:${group.id}`,
			]);
		});

		it('opens the selection menu instead when the group is part of a wider selection', async () => {
			const { groupNode, looseNode, getByTestId } = await renderWithGroup();

			const { addSelectedNodes, getNode } = getTestVueFlow();
			addSelectedNodes([getNode(groupNode.id)!, getNode(looseNode.id)!]);
			await waitFor(() => expect(getNode(groupNode.id)?.selected).toBe(true));

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));

			await waitFor(() => expect(useContextMenu().isOpen.value).toBe(true));
			expect(useContextMenu().target.value?.source).toBe('canvas');
			// The whole selection is targeted: the loose node plus the group members
			expect([...useContextMenu().targetNodeIds.value].sort()).toEqual(['a', 'b', 'node-3']);
		});

		it('only deletes explicitly selected groups from a mixed context-menu selection', async () => {
			const { group, groupNode, looseNode, getByTestId, emitted } = await renderWithGroup();

			const { addSelectedNodes, getNode } = getTestVueFlow();
			addSelectedNodes([getNode(groupNode.id)!, getNode(looseNode.id)!]);
			await waitFor(() => expect(getNode(groupNode.id)?.selected).toBe(true));

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));
			await waitFor(() => expect(useContextMenu().isOpen.value).toBe(true));
			await waitFor(() => expect(getByTestId('context-menu-item-delete')).toBeInTheDocument());
			await fireEvent.click(getByTestId('context-menu-item-delete'));

			const deleteEvent = emitted()['delete:nodes']?.at(-1) as [string[], string[]?] | undefined;
			const [ids, deleteWholeGroupIds] = deleteEvent ?? [];
			expect(ids).toEqual(expect.arrayContaining(['a', 'b', 'node-3']));
			expect(deleteWholeGroupIds).toEqual([group.id]);
		});

		it('copies the group members through the copy action', async () => {
			const { getByTestId, emitted } = await renderWithGroup();

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));
			await waitFor(() => expect(getByTestId('context-menu-item-copy')).toBeInTheDocument());

			await fireEvent.click(getByTestId('context-menu-item-copy'));

			expect(emitted()['copy:nodes']).toEqual([[['a', 'b']]]);
		});

		it('passes explicitly selected groups through the cut action', async () => {
			const { group, groupNode, emitted } = await renderWithGroup();
			const { addSelectedNodes, getNode } = getTestVueFlow();
			addSelectedNodes([getNode(groupNode.id)!]);
			await waitFor(() => expect(getNode(groupNode.id)?.selected).toBe(true));

			await fireEvent.keyDown(document, { key: 'x', ctrlKey: true, metaKey: true });
			await fireEvent.keyUp(document, { key: 'x', ctrlKey: true, metaKey: true });

			const cutEvent = emitted()['cut:nodes']?.at(-1) as [string[], string[]?] | undefined;
			const [ids, deleteWholeGroupIds] = cutEvent ?? [];
			expect(ids).toEqual(['a', 'b']);
			expect(deleteWholeGroupIds).toEqual([group.id]);
		});

		it('opens the group context menu on a read-only canvas, like node menus, with mutating items disabled', async () => {
			// The workflow itself stays editable (see renderWithGroup) — the
			// canvas prop alone must disable the mutating items, so embedded
			// read-only canvases can't mutate through the menu.
			const { getByTestId } = await renderWithGroup({ readOnly: true });

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));

			await waitFor(() => expect(getByTestId('context-menu-item-copy')).toBeInTheDocument());
			expect(getByTestId('context-menu-item-copy')).not.toHaveAttribute('aria-disabled');
			for (const mutating of ['rename_group', 'ungroup_nodes', 'toggle_activation', 'delete']) {
				expect(getByTestId(`context-menu-item-${mutating}`)).toHaveAttribute(
					'aria-disabled',
					'true',
				);
			}
		});

		it('does not open the group context menu when interaction is suppressed', async () => {
			const { getByTestId, queryByTestId } = await renderWithGroup({ suppressInteraction: true });

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));

			expect(useContextMenu().isOpen.value).toBe(false);
			expect(queryByTestId('context-menu')).not.toBeInTheDocument();
		});

		it('expands all groups from the pane context menu', async () => {
			const { group, container, getByTestId } = await renderWithGroup(
				{},
				{ initialCollapsed: true },
			);

			await fireEvent.contextMenu(container.querySelector('.vue-flow__pane')!);
			await waitFor(() =>
				expect(getByTestId('context-menu-item-expand_all_groups')).toBeInTheDocument(),
			);

			await fireEvent.click(getByTestId('context-menu-item-expand_all_groups'));

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User expanded group',
				expect.objectContaining({ group_id: group.id, source: 'context-menu' }),
			);
		});

		it('collapses all groups from the pane context menu', async () => {
			const { group, container, getByTestId } = await renderWithGroup(
				{},
				{ initialCollapsed: false },
			);

			await fireEvent.contextMenu(container.querySelector('.vue-flow__pane')!);
			await waitFor(() =>
				expect(getByTestId('context-menu-item-collapse_all_groups')).toBeInTheDocument(),
			);

			await fireEvent.click(getByTestId('context-menu-item-collapse_all_groups'));

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User collapsed group',
				expect.objectContaining({ group_id: group.id, source: 'context-menu' }),
			);
		});

		it('expands the targeted group through "Expand selected" in the group menu', async () => {
			const { group, getByTestId } = await renderWithGroup({}, { initialCollapsed: true });

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));
			await waitFor(() =>
				expect(getByTestId('context-menu-item-expand_selected_groups')).toBeInTheDocument(),
			);

			await fireEvent.click(getByTestId('context-menu-item-expand_selected_groups'));

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User expanded group',
				expect.objectContaining({ group_id: group.id, source: 'context-menu' }),
			);
		});

		it('omits expand/collapse from the selection menu when the selection mixes in loose nodes', async () => {
			const { groupNode, looseNode, getByTestId, queryByTestId } = await renderWithGroup(
				{},
				{ initialCollapsed: false },
			);

			// Group + loose node selected → right-click on the group opens the
			// selection menu; the groups-only rule hides the collapse actions.
			const { addSelectedNodes, getNode } = getTestVueFlow();
			addSelectedNodes([getNode(groupNode.id)!, getNode(looseNode.id)!]);
			await waitFor(() => expect(getNode(groupNode.id)?.selected).toBe(true));

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));
			await waitFor(() => expect(getByTestId('context-menu-item-copy')).toBeInTheDocument());

			expect(queryByTestId('context-menu-item-collapse_selected_groups')).not.toBeInTheDocument();
			expect(queryByTestId('context-menu-item-expand_selected_groups')).not.toBeInTheDocument();
		});

		it('expands all groups with the Alt+G shortcut', async () => {
			const { group } = await renderWithGroup({}, { initialCollapsed: true });

			await fireEvent.keyDown(document, { key: 'g', altKey: true });

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User expanded group',
				expect.objectContaining({ group_id: group.id, source: 'keyboard-shortcut' }),
			);
		});

		it('collapses all groups with the Shift+Alt+G shortcut, also on a read-only canvas', async () => {
			const { group } = await renderWithGroup({ readOnly: true }, { initialCollapsed: false });

			await fireEvent.keyDown(document, { key: 'G', altKey: true, shiftKey: true });

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User collapsed group',
				expect.objectContaining({ group_id: group.id, source: 'keyboard-shortcut' }),
			);
		});

		it('scopes Alt+G to the selected groups when a selection exists', async () => {
			workflowDocumentStore.setScopes(['workflow:update']);
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'a', name: 'Node A' }),
				createTestNode({ id: 'b', name: 'Node B' }),
			]);
			const group1 = workflowDocumentStore.createGroup(['a'], 'Group 1');
			const group2 = workflowDocumentStore.createGroup(['b'], 'Group 2');
			const nodes = [
				createCanvasGroupElement({ id: group1.id, name: group1.name, nodeIds: ['a'] }),
				createCanvasGroupElement({
					id: group2.id,
					name: group2.name,
					nodeIds: ['b'],
					position: { x: 600, y: 0 },
				}),
			];

			const { container } = renderComponent({
				props: { nodes },
				global: { provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(true) } },
			});
			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));

			const { addSelectedNodes, getNode } = getTestVueFlow();
			addSelectedNodes([getNode(`group:${group1.id}`)!]);
			await waitFor(() => expect(getNode(`group:${group1.id}`)?.selected).toBe(true));

			await fireEvent.keyDown(document, { key: 'g', altKey: true });

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User expanded group',
				expect.objectContaining({ group_id: group1.id, source: 'keyboard-shortcut' }),
			);
			expect(useTelemetry().track).not.toHaveBeenCalledWith(
				'User expanded group',
				expect.objectContaining({ group_id: group2.id }),
			);
		});

		it('does nothing on Alt+G when the selection contains no groups', async () => {
			const { looseNode } = await renderWithGroup({}, { initialCollapsed: true });

			const { addSelectedNodes, getNode } = getTestVueFlow();
			addSelectedNodes([getNode(looseNode.id)!]);
			await waitFor(() => expect(getNode(looseNode.id)?.selected).toBe(true));

			await fireEvent.keyDown(document, { key: 'g', altKey: true });

			expect(useTelemetry().track).not.toHaveBeenCalledWith(
				'User expanded group',
				expect.anything(),
			);
		});

		it('does nothing on Alt+G when the selection mixes groups and loose nodes', async () => {
			// Menu parity: mixed selections offer no expand/collapse, so the
			// shortcut must not act on the selection's groups either.
			const { groupNode, looseNode } = await renderWithGroup({}, { initialCollapsed: true });

			const { addSelectedNodes, getNode } = getTestVueFlow();
			addSelectedNodes([getNode(groupNode.id)!, getNode(looseNode.id)!]);
			await waitFor(() => expect(getNode(groupNode.id)?.selected).toBe(true));

			await fireEvent.keyDown(document, { key: 'g', altKey: true });

			expect(useTelemetry().track).not.toHaveBeenCalledWith(
				'User expanded group',
				expect.anything(),
			);
		});

		it('deletes the group when the ungroup action is selected', async () => {
			const { group, getByTestId } = await renderWithGroup();

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));
			await waitFor(() =>
				expect(getByTestId('context-menu-item-ungroup_nodes')).toBeInTheDocument(),
			);

			await fireEvent.click(getByTestId('context-menu-item-ungroup_nodes'));

			await waitFor(() => expect(workflowDocumentStore.getGroupById(group.id)).toBeUndefined());
			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User ungrouped nodes',
				expect.objectContaining({
					group_id: group.id,
					node_ids: ['a', 'b'],
					source: 'context-menu',
				}),
			);
		});

		it('targets the right-clicked group even if membership changed while the menu was open', async () => {
			const { group, getByTestId } = await renderWithGroup();

			await fireEvent.contextMenu(getByTestId('canvas-node-group'));
			await waitFor(() =>
				expect(getByTestId('context-menu-item-ungroup_nodes')).toBeInTheDocument(),
			);

			// Simulate a concurrent change (e.g. a collaborator): the right-clicked
			// group is dissolved and its first member joins a different group.
			workflowDocumentStore.deleteGroup(group.id);
			const otherGroup = workflowDocumentStore.createGroup(['a'], 'Other Group');

			await fireEvent.click(getByTestId('context-menu-item-ungroup_nodes'));

			// The action must no-op — resolving via the snapshotted member id
			// would wrongly ungroup the unrelated group that now contains it.
			expect(workflowDocumentStore.getGroupById(otherGroup.id)).toBeDefined();
			expect(useTelemetry().track).not.toHaveBeenCalledWith(
				'User ungrouped nodes',
				expect.anything(),
			);
		});
	});

	describe('node group telemetry', () => {
		beforeEach(() => {
			localStorage.clear();
		});

		function buildNodeGroupView() {
			return useCanvasNodeGroupView({
				workflowId: () => 'wf-test',
				getCurrentGroupIds: () => workflowDocumentStore.allGroups.map((group) => group.id),
				onNodeGroupsChange: workflowDocumentStore.onNodeGroupsChange,
			});
		}

		it('tracks an ungroup with the group-toolbar source when the ungroup button is clicked', async () => {
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const groupNode = createCanvasGroupElement({
				id: group.id,
				name: group.name,
				nodeIds: ['a', 'b'],
			});

			const { getByTestId } = renderComponent({ props: { nodes: [groupNode] } });

			await waitFor(() => expect(getByTestId('canvas-node-group-ungroup')).toBeInTheDocument());
			await fireEvent.click(getByTestId('canvas-node-group-ungroup'));

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User ungrouped nodes',
				expect.objectContaining({
					group_id: group.id,
					group_title: 'My Group',
					node_ids: ['a', 'b'],
					node_count: 2,
					source: 'group-toolbar',
				}),
			);
		});

		it('tracks an expand when a collapsed group is toggled open', async () => {
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const nodeGroupView = buildNodeGroupView();
			const groupNode = createCanvasGroupElement({ id: group.id, name: group.name });

			const { getByTestId } = renderComponent({
				props: { nodes: [groupNode] },
				global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
			});

			await waitFor(() => expect(getByTestId('canvas-node-group-toggle')).toBeInTheDocument());
			await fireEvent.click(getByTestId('canvas-node-group-toggle'));

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User expanded group',
				expect.objectContaining({ group_id: group.id, source: 'group-toolbar' }),
			);
		});

		it('tracks a collapse when an expanded group is toggled shut', async () => {
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const nodeGroupView = buildNodeGroupView();
			nodeGroupView.toggleCollapsed(group.id); // start expanded
			const groupNode = createCanvasGroupElement({ id: group.id, name: group.name });

			const { getByTestId } = renderComponent({
				props: { nodes: [groupNode] },
				global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
			});

			await waitFor(() => expect(getByTestId('canvas-node-group-toggle')).toBeInTheDocument());
			await fireEvent.click(getByTestId('canvas-node-group-toggle'));

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User collapsed group',
				expect.objectContaining({ group_id: group.id, source: 'group-toolbar' }),
			);
		});

		it('tracks a collapse with the group-header source when the header is clicked', async () => {
			const group = workflowDocumentStore.createGroup(['a', 'b'], 'My Group');
			const nodeGroupView = buildNodeGroupView();
			nodeGroupView.toggleCollapsed(group.id); // start expanded
			const groupNode = createCanvasGroupElement({ id: group.id, name: group.name });

			const { getByTestId } = renderComponent({
				props: { nodes: [groupNode] },
				global: { provide: { [NodeGroupViewKey as symbol]: nodeGroupView } },
			});

			await waitFor(() => expect(getByTestId('canvas-node-group-header')).toBeInTheDocument());
			await fireEvent.click(getByTestId('canvas-node-group-header'));

			expect(useTelemetry().track).toHaveBeenCalledWith(
				'User collapsed group',
				expect.objectContaining({ group_id: group.id, source: 'group-header' }),
			);
		});
	});

	describe('multi-selection telemetry', () => {
		const MULTI_SELECT_DEBOUNCE = 500;

		it('tracks the settled multi-selection once the debounce elapses', async () => {
			vi.useFakeTimers();

			const nodes = [
				createCanvasNodeElement({ id: 'node-1' }),
				createCanvasNodeElement({ id: 'node-2' }),
			];
			const { container } = renderComponent({ props: { nodes } });

			await waitFor(() =>
				expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(nodes.length),
			);

			const { addSelectedNodes, nodes: graphNodes } = getTestVueFlow();
			addSelectedNodes(graphNodes.value);

			await vi.advanceTimersByTimeAsync(MULTI_SELECT_DEBOUNCE);

			expect(trackSpy).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'User selected multiple nodes' }),
				expect.objectContaining({
					workflow_id: 'wf-test',
					node_count: 2,
					push_ref: expect.any(String),
				}),
			);
		});

		it('excludes groups from the reported node count', async () => {
			vi.useFakeTimers();

			const nodes = [
				createCanvasNodeElement({ id: 'node-1' }),
				createCanvasNodeElement({ id: 'node-2' }),
				createCanvasGroupNode({ id: 'g1', nodeIds: ['node-1'] }),
			];
			const { container } = renderComponent({ props: { nodes } });

			await waitFor(() =>
				expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(nodes.length),
			);

			const { addSelectedNodes, nodes: graphNodes } = getTestVueFlow();
			addSelectedNodes(graphNodes.value);

			await vi.advanceTimersByTimeAsync(MULTI_SELECT_DEBOUNCE);

			// Two nodes plus the group are selected, but the group must not count.
			expect(trackSpy).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'User selected multiple nodes' }),
				expect.objectContaining({ node_count: 2 }),
			);
		});

		it('reports again when one settled multi-selection is replaced with another of the same size', async () => {
			vi.useFakeTimers();

			const nodes = [
				createCanvasNodeElement({ id: 'node-1' }),
				createCanvasNodeElement({ id: 'node-2' }),
				createCanvasNodeElement({ id: 'node-3' }),
			];
			const { container } = renderComponent({ props: { nodes } });

			await waitFor(() =>
				expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(nodes.length),
			);

			const { addSelectedNodes, removeSelectedNodes, getNode } = getTestVueFlow();

			addSelectedNodes([getNode('node-1')!, getNode('node-2')!]);
			await vi.advanceTimersByTimeAsync(MULTI_SELECT_DEBOUNCE);

			trackSpy.mockClear();

			// Swap to a different two-node selection — same count, different ids.
			removeSelectedNodes();
			addSelectedNodes([getNode('node-2')!, getNode('node-3')!]);
			await vi.advanceTimersByTimeAsync(MULTI_SELECT_DEBOUNCE);

			expect(trackSpy).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'User selected multiple nodes' }),
				expect.objectContaining({ node_count: 2 }),
			);
		});
	});

	it('waits for newly visible nodes to be measured before fitting the view', async () => {
		const eventBus = createEventBus<CanvasEventBusEvents>();
		const visibleNode = createCanvasNodeElement({ id: 'node-1' });
		const member = createCanvasNodeElement({ id: 'node-2' });
		let fitView: MockInstance<CanvasVueFlowInstance['fitView']> | undefined;
		onCanvasStoreSetup = (instance) => {
			fitView = vi.spyOn(instance, 'fitView').mockResolvedValue(true);
		};
		const { container, rerender } = renderComponent({
			props: { nodes: [visibleNode, { ...member, hidden: true }], eventBus },
		});
		const vueFlow = getTestVueFlow();
		await waitFor(() => expect(container.querySelector('[data-id="node-1"]')).toBeInTheDocument());
		vueFlow.updateNodeInternals(['node-1']);
		await nextTick();
		fitView?.mockClear();

		eventBus.emit('fitView:onNodesInit');
		expect(fitView).toHaveBeenCalledTimes(1);
		fitView?.mockClear();

		// Delay the measurement that the canvas requests when it shows a hidden member.
		vi.spyOn(vueFlowInstance!, 'updateNodeInternals').mockImplementationOnce(() => {});
		await rerender({ nodes: [visibleNode, member] });
		await waitFor(() => expect(container.querySelector('[data-id="node-2"]')).toBeInTheDocument());
		eventBus.emit('fitView:onNodesInit');
		expect(fitView).not.toHaveBeenCalled();

		vueFlow.updateNodeInternals(['node-2']);
		await waitFor(() => expect(fitView).toHaveBeenCalledTimes(1));
	});

	// Regression tests for CAP-231: Touchscreen on canvas stops working after sending any keystroke
	describe('touchscreen interaction on mobile devices (CAP-231)', () => {
		const IPAD_USER_AGENT =
			'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

		type TouchPoint = { identifier: number; clientX: number; clientY: number };

		let userAgentSpy: ReturnType<typeof vi.spyOn>;
		let originalMaxTouchPoints: PropertyDescriptor | undefined;
		let originalMatchMedia: typeof window.matchMedia;

		function dispatchTouchEvent(
			target: Element,
			type: 'touchstart' | 'touchmove' | 'touchend',
			touches: TouchPoint[],
			changedTouches: TouchPoint[] = touches,
		) {
			const toTouchList = (points: TouchPoint[]) =>
				points.map((point) => ({
					...point,
					pageX: point.clientX,
					pageY: point.clientY,
					target,
				}));

			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperties(event, {
				touches: { value: toTouchList(touches) },
				changedTouches: { value: toTouchList(changedTouches) },
			});
			target.dispatchEvent(event);
			return event;
		}

		function performTouchDrag(
			pane: Element,
			from: { x: number; y: number },
			to: { x: number; y: number },
		) {
			const startPoint = { identifier: 1, clientX: from.x, clientY: from.y };
			const endPoint = { identifier: 1, clientX: to.x, clientY: to.y };

			dispatchTouchEvent(pane, 'touchstart', [startPoint]);
			const moveEvent = dispatchTouchEvent(pane, 'touchmove', [endPoint]);
			dispatchTouchEvent(pane, 'touchend', [], [endPoint]);

			return moveEvent;
		}

		function performPinchZoom(pane: Element) {
			// Spread two touches from 100px apart to 150px apart (1.5x zoom).
			const startTouches: TouchPoint[] = [
				{ identifier: 1, clientX: 100, clientY: 100 },
				{ identifier: 2, clientX: 200, clientY: 100 },
			];
			const spreadTouches: TouchPoint[] = [
				{ identifier: 1, clientX: 75, clientY: 100 },
				{ identifier: 2, clientX: 225, clientY: 100 },
			];

			dispatchTouchEvent(pane, 'touchstart', startTouches);
			const moveEvent = dispatchTouchEvent(pane, 'touchmove', spreadTouches);
			dispatchTouchEvent(pane, 'touchend', [], spreadTouches);

			return moveEvent;
		}

		beforeEach(() => {
			userAgentSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD_USER_AGENT);
			originalMaxTouchPoints = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints');
			Object.defineProperty(navigator, 'maxTouchPoints', {
				value: 5,
				configurable: true,
			});
			originalMatchMedia = window.matchMedia;
			window.matchMedia = vi.fn((query: string) => ({
				matches: query === '(any-pointer: coarse)',
				media: query,
				onchange: null,
				addListener: vi.fn(),
				removeListener: vi.fn(),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				dispatchEvent: vi.fn(),
			})) as unknown as typeof window.matchMedia;
		});

		afterEach(() => {
			userAgentSpy.mockRestore();
			if (originalMaxTouchPoints) {
				Object.defineProperty(navigator, 'maxTouchPoints', originalMaxTouchPoints);
			} else {
				Reflect.deleteProperty(navigator, 'maxTouchPoints');
			}
			window.matchMedia = originalMatchMedia;
		});

		it('pans and pinch-zooms the canvas repeatedly via touch before any keystroke', async () => {
			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			const { getViewport } = getTestVueFlow();
			await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

			const firstDragMove = performTouchDrag(pane, { x: 100, y: 100 }, { x: 200, y: 150 });
			expect(getViewport()).toEqual({ x: 100, y: 50, zoom: 1 });
			expect(firstDragMove.defaultPrevented).toBe(true);

			const secondDragMove = performTouchDrag(pane, { x: 100, y: 100 }, { x: 250, y: 200 });
			expect(getViewport()).toEqual({ x: 250, y: 150, zoom: 1 });
			expect(secondDragMove.defaultPrevented).toBe(true);

			const firstPinchMove = performPinchZoom(pane);
			expect(getViewport().zoom).toBeCloseTo(1.5, 5);
			expect(firstPinchMove.defaultPrevented).toBe(true);

			const secondPinchMove = performPinchZoom(pane);
			expect(getViewport().zoom).toBeCloseTo(2.25, 5);
			expect(secondPinchMove.defaultPrevented).toBe(true);
		});

		it.each(['a', ' '])('keeps touch drag panning working after pressing "%s"', async (key) => {
			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			const { getViewport } = getTestVueFlow();
			await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

			// Touch dragging pans the canvas on initial load.
			const initialMoveEvent = performTouchDrag(pane, { x: 100, y: 100 }, { x: 200, y: 150 });
			expect(getViewport()).toEqual({ x: 100, y: 50, zoom: 1 });
			expect(initialMoveEvent.defaultPrevented).toBe(true);

			// Press a key on a physical or virtual keyboard.
			await fireEvent.keyDown(document, { key });
			await fireEvent.keyUp(document, { key });

			// Touch dragging must continue to pan the canvas instead of scrolling the page.
			const moveEventAfterKey = performTouchDrag(pane, { x: 100, y: 100 }, { x: 250, y: 200 });
			expect(getViewport()).toEqual({ x: 250, y: 150, zoom: 1 });
			expect(moveEventAfterKey.defaultPrevented).toBe(true);
		});

		it.each(['a', ' '])(
			'keeps two-finger pinch-to-zoom working after pressing "%s"',
			async (key) => {
				const { container } = renderComponent({
					props: {
						nodes: [createCanvasNodeElement()],
						initialViewport: { x: 0, y: 0, zoom: 1 },
					},
				});

				const pane = container.querySelector('.vue-flow__pane');
				if (!pane) throw new Error('VueFlow pane not found');

				const { getViewport } = getTestVueFlow();
				await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

				// Two-finger pinch zooms the canvas on initial load.
				const initialPinchEvent = performPinchZoom(pane);
				const zoomBeforeKey = getViewport().zoom;
				expect(zoomBeforeKey).toBeCloseTo(1.5, 5);
				expect(initialPinchEvent.defaultPrevented).toBe(true);

				// Press a key on a physical or virtual keyboard.
				await fireEvent.keyDown(document, { key });
				await fireEvent.keyUp(document, { key });

				// Two-finger pinch must continue to zoom the canvas instead of the whole page.
				const pinchEventAfterKey = performPinchZoom(pane);
				expect(getViewport().zoom).toBeCloseTo(zoomBeforeKey * 1.5, 5);
				expect(pinchEventAfterKey.defaultPrevented).toBe(true);
			},
		);

		it('keeps the pane draggable instead of switching to selection mode after keystrokes and window blur', async () => {
			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			const { getViewport } = getTestVueFlow();
			await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

			expect(pane.classList.contains('draggable')).toBe(true);
			expect(pane.classList.contains('selection')).toBe(false);

			for (const key of ['a', ' ', 'Meta', 'Control']) {
				await fireEvent.keyDown(document, { key });
				await fireEvent.keyUp(document, { key });
				expect(pane.classList.contains('draggable')).toBe(true);
				expect(pane.classList.contains('selection')).toBe(false);
			}

			window.dispatchEvent(new Event('blur'));
			await waitFor(() => {
				expect(pane.classList.contains('draggable')).toBe(true);
				expect(pane.classList.contains('selection')).toBe(false);
			});

			const moveAfterBlur = performTouchDrag(pane, { x: 100, y: 100 }, { x: 220, y: 160 });
			expect(getViewport()).toEqual({ x: 120, y: 60, zoom: 1 });
			expect(moveAfterBlur.defaultPrevented).toBe(true);

			const pinchAfterBlur = performPinchZoom(pane);
			expect(getViewport().zoom).toBeCloseTo(1.5, 5);
			expect(pinchAfterBlur.defaultPrevented).toBe(true);
		});

		it('restores touch panning and pinch-to-zoom after releasing Shift or blurring while Shift is held', async () => {
			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			const { getViewport } = getTestVueFlow();
			await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

			// Holding Shift on an attached keyboard activates selection mode temporarily.
			await fireEvent.keyDown(document, { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
			await waitFor(() => expect(pane.classList.contains('selection')).toBe(true));

			await fireEvent.keyUp(document, { key: 'Shift', code: 'ShiftLeft' });
			await waitFor(() => expect(pane.classList.contains('selection')).toBe(false));

			const moveAfterShift = performTouchDrag(pane, { x: 100, y: 100 }, { x: 180, y: 140 });
			expect(getViewport()).toEqual({ x: 80, y: 40, zoom: 1 });
			expect(moveAfterShift.defaultPrevented).toBe(true);

			// Blurring the window while Shift is held must also return to touch panning.
			await fireEvent.keyDown(document, { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
			await waitFor(() => expect(pane.classList.contains('selection')).toBe(true));

			window.dispatchEvent(new Event('blur'));
			await waitFor(() => expect(pane.classList.contains('selection')).toBe(false));

			const pinchAfterShiftBlur = performPinchZoom(pane);
			expect(getViewport().zoom).toBeCloseTo(1.5, 5);
			expect(pinchAfterShiftBlur.defaultPrevented).toBe(true);
		});

		it('keeps touch panning and pinch-to-zoom working on iPad in desktop mode after keystrokes', async () => {
			userAgentSpy.mockReturnValue(
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
			);
			// Simulate an iPad with an attached trackpad (both coarse and fine pointers present).
			window.matchMedia = vi.fn((query: string) => ({
				matches: query === '(any-pointer: coarse)' || query === '(any-pointer: fine)',
				media: query,
				onchange: null,
				addListener: vi.fn(),
				removeListener: vi.fn(),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				dispatchEvent: vi.fn(),
			})) as unknown as typeof window.matchMedia;

			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			const { getViewport } = getTestVueFlow();
			await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

			const initialDrag = performTouchDrag(pane, { x: 100, y: 100 }, { x: 200, y: 150 });
			expect(getViewport()).toEqual({ x: 100, y: 50, zoom: 1 });
			expect(initialDrag.defaultPrevented).toBe(true);

			await fireEvent.keyDown(document, { key: 'a' });
			await fireEvent.keyUp(document, { key: 'a' });
			window.dispatchEvent(new Event('blur'));

			const dragAfterKey = performTouchDrag(pane, { x: 100, y: 100 }, { x: 250, y: 200 });
			expect(getViewport()).toEqual({ x: 250, y: 150, zoom: 1 });
			expect(dragAfterKey.defaultPrevented).toBe(true);

			// Two-finger trackpad scroll / mouse wheel pans without zooming.
			const wheelEvent = new WheelEvent('wheel', {
				deltaX: 40,
				deltaY: 60,
				clientX: 100,
				clientY: 100,
				bubbles: true,
				cancelable: true,
			});
			pane.dispatchEvent(wheelEvent);
			expect(wheelEvent.defaultPrevented).toBe(true);
			expect(getViewport()).toEqual({ x: 230, y: 120, zoom: 1 });

			const pinchAfterKey = performPinchZoom(pane);
			expect(getViewport().zoom).toBeCloseTo(1.5, 5);
			expect(pinchAfterKey.defaultPrevented).toBe(true);
		});

		it('pans on wheel scroll and zooms on Meta+wheel or trackpad pinch on iPad in desktop mode', async () => {
			userAgentSpy.mockReturnValue(
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
			);
			window.matchMedia = vi.fn((query: string) => ({
				matches: query === '(any-pointer: coarse)' || query === '(any-pointer: fine)',
				media: query,
				onchange: null,
				addListener: vi.fn(),
				removeListener: vi.fn(),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				dispatchEvent: vi.fn(),
			})) as unknown as typeof window.matchMedia;

			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			const { getViewport } = getTestVueFlow();
			await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

			// Plain wheel scroll pans the canvas while keeping zoom at 1.
			const panWheel = new WheelEvent('wheel', {
				deltaX: 40,
				deltaY: 60,
				clientX: 100,
				clientY: 100,
				bubbles: true,
				cancelable: true,
			});
			pane.dispatchEvent(panWheel);
			expect(panWheel.defaultPrevented).toBe(true);
			expect(getViewport()).toEqual({ x: -20, y: -30, zoom: 1 });

			// Holding Meta (controlKeyCode on iPadOS) switches wheel to zoom.
			await fireEvent.keyDown(document, { key: 'Meta', code: 'MetaLeft', metaKey: true });
			const metaWheel = new WheelEvent('wheel', {
				deltaY: -100,
				clientX: 100,
				clientY: 100,
				metaKey: true,
				bubbles: true,
				cancelable: true,
			});
			pane.dispatchEvent(metaWheel);
			expect(metaWheel.defaultPrevented).toBe(true);
			const zoomedAfterMeta = getViewport().zoom;
			expect(zoomedAfterMeta).toBeGreaterThan(1);

			// Releasing Meta returns wheel to panning without changing zoom.
			await fireEvent.keyUp(document, { key: 'Meta', code: 'MetaLeft' });
			const viewportBeforeSecondPan = { ...getViewport() };
			const panAfterMeta = new WheelEvent('wheel', {
				deltaX: 20,
				deltaY: 40,
				clientX: 100,
				clientY: 100,
				bubbles: true,
				cancelable: true,
			});
			pane.dispatchEvent(panAfterMeta);
			expect(getViewport().x).not.toBe(viewportBeforeSecondPan.x);
			expect(getViewport().y).not.toBe(viewportBeforeSecondPan.y);
			expect(getViewport().zoom).toBeCloseTo(zoomedAfterMeta, 5);

			// Trackpad pinch (wheel with ctrlKey: true) zooms the canvas.
			const trackpadPinch = new WheelEvent('wheel', {
				deltaY: -20,
				clientX: 100,
				clientY: 100,
				ctrlKey: true,
				bubbles: true,
				cancelable: true,
			});
			pane.dispatchEvent(trackpadPinch);
			expect(trackpadPinch.defaultPrevented).toBe(true);
			expect(getViewport().zoom).toBeGreaterThan(zoomedAfterMeta);
		});

		it('keeps touch panning and pinch-to-zoom working on touch-only devices in desktop mode after keystrokes', async () => {
			userAgentSpy.mockReturnValue(
				'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
			);

			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			const { getViewport } = getTestVueFlow();
			await waitFor(() => expect(getViewport()).toEqual({ x: 0, y: 0, zoom: 1 }));

			await fireEvent.keyDown(document, { key: 'a' });
			await fireEvent.keyUp(document, { key: 'a' });
			window.dispatchEvent(new Event('blur'));

			const dragAfterKey = performTouchDrag(pane, { x: 100, y: 100 }, { x: 200, y: 150 });
			expect(getViewport()).toEqual({ x: 100, y: 50, zoom: 1 });
			expect(dragAfterKey.defaultPrevented).toBe(true);

			const pinchAfterKey = performPinchZoom(pane);
			expect(getViewport().zoom).toBeCloseTo(1.5, 5);
			expect(pinchAfterKey.defaultPrevented).toBe(true);
		});

		it('preserves Space-to-pan and blur-to-selection switching on desktop devices', async () => {
			userAgentSpy.mockReturnValue(
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
			);
			Object.defineProperty(navigator, 'maxTouchPoints', {
				value: 0,
				configurable: true,
			});
			window.matchMedia = vi.fn((query: string) => ({
				matches: query === '(any-pointer: fine)',
				media: query,
				onchange: null,
				addListener: vi.fn(),
				removeListener: vi.fn(),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				dispatchEvent: vi.fn(),
			})) as unknown as typeof window.matchMedia;

			const { container } = renderComponent({
				props: {
					nodes: [createCanvasNodeElement()],
					initialViewport: { x: 0, y: 0, zoom: 1 },
				},
			});

			const pane = container.querySelector('.vue-flow__pane');
			if (!pane) throw new Error('VueFlow pane not found');

			await waitFor(() => {
				expect(pane.classList.contains('selection')).toBe(true);
				expect(getTestVueFlow().panOnDrag.value).toEqual([MIDDLE_MOUSE_BUTTON]);
			});

			// Holding Space switches desktop canvas to panning mode.
			await fireEvent.keyDown(document, { key: ' ' });
			await waitFor(() => {
				expect(getTestVueFlow().panOnDrag.value).toEqual([LEFT_MOUSE_BUTTON, MIDDLE_MOUSE_BUTTON]);
				expect(pane.classList.contains('selection')).toBe(false);
			});

			// Releasing Space switches back to selection mode.
			await fireEvent.keyUp(document, { key: ' ' });
			await waitFor(() => {
				expect(pane.classList.contains('selection')).toBe(true);
				expect(getTestVueFlow().panOnDrag.value).toEqual([MIDDLE_MOUSE_BUTTON]);
			});

			// Blurring the window while holding Space also resets back to selection mode.
			await fireEvent.keyDown(document, { key: ' ' });
			await waitFor(() =>
				expect(getTestVueFlow().panOnDrag.value).toEqual([LEFT_MOUSE_BUTTON, MIDDLE_MOUSE_BUTTON]),
			);

			window.dispatchEvent(new Event('blur'));
			await waitFor(() => {
				expect(pane.classList.contains('selection')).toBe(true);
				expect(getTestVueFlow().panOnDrag.value).toEqual([MIDDLE_MOUSE_BUTTON]);
			});
		});
	});

	describe('pan into view', () => {
		// Far outside the empty jsdom pane, so that selecting it pans the canvas
		const offscreenNode = () =>
			createCanvasNodeElement({ id: 'new', label: 'New', position: { x: 2000, y: 1000 } });

		function renderWithSetViewportSpy(nodes: CanvasNode[], global = {}) {
			// Canvas reads `setViewport` from the Vue Flow store when it is set up
			let setViewport: MockInstance<CanvasVueFlowInstance['setViewport']> | undefined;
			onCanvasStoreSetup = (instance) => {
				setViewport = vi.spyOn(instance, 'setViewport');
			};
			const eventBus = createEventBus<CanvasEventBusEvents>();
			const rendered = renderComponent({ props: { nodes, eventBus }, global });
			if (!setViewport) throw new Error('The canvas host did not set up the store');
			return { ...rendered, eventBus, setViewport };
		}

		it.each([
			{ mode: 'on', inE2ETests: true, duration: 0 },
			{ mode: 'off (guard)', inE2ETests: false, duration: 200 },
		])(
			'pans with a duration of $duration ms when the E2E test mode is $mode',
			async ({ inE2ETests, duration }) => {
				mockedStore(useSettingsStore).settings = { ...defaultSettings, inE2ETests };
				const { container, eventBus, setViewport } = renderWithSetViewportSpy([offscreenNode()]);
				await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

				eventBus.emit('nodes:select', { ids: ['new'], panIntoView: true });

				await waitFor(() =>
					expect(setViewport).toHaveBeenCalledWith(expect.anything(), {
						duration,
						interpolate: 'linear',
					}),
				);
			},
		);

		it('selects and pans to a node that mounts after the pan request', async () => {
			workflowDocumentStore.setNodes([createTestNode({ id: 'new', name: 'New' })]);
			const { container, eventBus, setViewport, rerender } = renderWithSetViewportSpy([]);
			await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());

			eventBus.emit('nodes:select', { ids: ['new'], panIntoView: true });
			expect(setViewport).not.toHaveBeenCalled();

			await rerender({ nodes: [offscreenNode()] });

			await waitFor(() =>
				expect(setViewport).toHaveBeenCalledWith(
					expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
					expect.anything(),
				),
			);
			const { getSelectedNodes } = getTestVueFlow();
			expect(getSelectedNodes.value.map(({ id }) => id)).toEqual(['new']);
		});

		it('does not pan to a node that was not in the workflow when the pan was requested', async () => {
			const { container, eventBus, setViewport, rerender } = renderWithSetViewportSpy([]);
			await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());

			// For example, a deleted node in the AI builder's list of changes
			eventBus.emit('nodes:select', { ids: ['new'], panIntoView: true });

			// A version restore keeps the node IDs
			workflowDocumentStore.setNodes([createTestNode({ id: 'new', name: 'New' })]);
			await rerender({ nodes: [offscreenNode()] });
			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

			expect(setViewport).not.toHaveBeenCalled();
			const { getSelectedNodes } = getTestVueFlow();
			expect(getSelectedNodes.value).toEqual([]);
		});

		it('drops the request when its node leaves the workflow before it mounts', async () => {
			const newNode = createTestNode({ id: 'new', name: 'New' });
			workflowDocumentStore.setNodes([newNode]);
			const { container, eventBus, setViewport, rerender } = renderWithSetViewportSpy([]);
			await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());

			eventBus.emit('nodes:select', { ids: ['new'], panIntoView: true });

			// Undo, then redo, before the canvas maps the node
			workflowDocumentStore.setNodes([]);
			await nextTick();
			workflowDocumentStore.setNodes([newNode]);
			await rerender({ nodes: [offscreenNode()] });
			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(1));

			expect(setViewport).not.toHaveBeenCalled();
			const { getSelectedNodes } = getTestVueFlow();
			expect(getSelectedNodes.value).toEqual([]);
		});

		describe('when the graph changes before the requested node mounts', () => {
			const otherNode = () => createCanvasNodeElement({ id: 'other', label: 'Other' });

			async function requestPanThenUpdateGraphWithoutNode({
				id = 'new',
				requestedNodes = [offscreenNode()],
				global = {},
			}: {
				id?: string;
				requestedNodes?: CanvasNodeOrGroup[];
				global?: Parameters<typeof renderWithSetViewportSpy>[1];
			} = {}) {
				const rendered = renderWithSetViewportSpy([], global);
				await waitFor(() =>
					expect(rendered.container.querySelector('.vue-flow')).toBeInTheDocument(),
				);

				rendered.eventBus.emit('nodes:select', { ids: [id], panIntoView: true });

				await rendered.rerender({ nodes: [otherNode()] });
				await waitFor(() =>
					expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(1),
				);

				await rendered.rerender({ nodes: [otherNode(), ...requestedNodes] });
				await waitFor(() =>
					expect(rendered.container.querySelectorAll('.vue-flow__node')).toHaveLength(
						1 + requestedNodes.length,
					),
				);

				return rendered;
			}

			it('drops the request when the node is not in the workflow', async () => {
				const { setViewport } = await requestPanThenUpdateGraphWithoutNode();

				expect(setViewport).not.toHaveBeenCalled();
				const { getSelectedNodes } = getTestVueFlow();
				expect(getSelectedNodes.value).toEqual([]);
			});

			it('keeps the request while the node is in the workflow (guard)', async () => {
				workflowDocumentStore.setNodes([createTestNode({ id: 'new', name: 'New' })]);

				const { setViewport } = await requestPanThenUpdateGraphWithoutNode();

				await waitFor(() => expect(setViewport).toHaveBeenCalled());
				const { getSelectedNodes } = getTestVueFlow();
				expect(getSelectedNodes.value.map(({ id }) => id)).toEqual(['new']);
			});

			it('keeps the request while the collapsed group of the node is in the workflow (guard)', async () => {
				workflowDocumentStore.setNodeGroups([{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }]);

				const { setViewport } = await requestPanThenUpdateGraphWithoutNode({
					id: 'node-1',
					requestedNodes: [createCanvasNodeElement({ id: 'node-1' }), createCanvasGroupNode()],
					global: { provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(true) } },
				});

				await waitFor(() => expect(setViewport).toHaveBeenCalled());
				const { getSelectedNodes } = getTestVueFlow();
				expect(getSelectedNodes.value.map(({ id }) => id)).toEqual(['group:g1']);
			});
		});

		it('emits `viewport:change` with the new dimensions when the pane resizes', async () => {
			const { container, emitted } = renderComponent();
			await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());

			const { dimensions } = getTestVueFlow();
			(dimensions as { value: { width: number; height: number } }).value = {
				width: 1200,
				height: 900,
			};

			await waitFor(() =>
				expect(emitted()['viewport:change']?.at(-1)).toEqual([
					expect.anything(),
					{ width: 1200, height: 900 },
				]),
			);
		});
	});

	describe('canvas element objects', () => {
		/** Freezes the node and edge objects that Vue Flow holds, so that a write to them throws. */
		function freezeElements(vueFlow: ReturnType<typeof getTestVueFlow>) {
			for (const node of vueFlow.getNodes.value) {
				Object.freeze(node.position);
				Object.freeze(node.data);
				Object.freeze(node);
			}
			for (const edge of vueFlow.getEdges.value) {
				Object.freeze(edge.data);
				Object.freeze(edge);
			}
		}

		function moved<T extends CanvasNodeOrGroup>(node: T, deltaX: number): T {
			return { ...node, position: { x: node.position.x + deltaX, y: node.position.y } };
		}

		it('does not change a node or an edge object in place', async () => {
			const errors: unknown[] = [];
			workflowDocumentStore.setNodes([
				createTestNode({ id: 'node-1', name: 'Node 1', position: [0, 0] }),
				createTestNode({ id: 'node-2', name: 'Node 2', position: [160, 0] }),
			]);
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['node-1', 'node-2'] },
			]);
			const node1 = createCanvasNodeElement({ id: 'node-1', label: 'Node 1' });
			const node2 = createCanvasNodeElement({
				id: 'node-2',
				label: 'Node 2',
				position: { x: 200, y: 0 },
			});
			const node3 = createCanvasNodeElement({
				id: 'node-3',
				label: 'Node 3',
				position: { x: 400, y: 0 },
			});
			const group = createCanvasGroupNode({ nodeIds: ['node-1', 'node-2'] });
			const connections = [
				createCanvasConnection(node1, node2),
				createCanvasConnection(node2, node3),
			];

			const { container, emitted, rerender } = renderComponent({
				props: { nodes: [node1, node2, node3, group], connections },
				global: {
					provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) },
					config: { errorHandler: (error: unknown) => errors.push(error) },
				},
			});
			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(4));
			const vueFlow = getTestVueFlow();
			// Freeze each node and edge object as soon as Vue Flow stores it
			const stopFreezing = watch(
				[vueFlow.getNodes, vueFlow.getEdges],
				() => freezeElements(vueFlow),
				{ flush: 'sync', immediate: true },
			);
			onTestFinished(stopFreezing);

			// Select and deselect a node, as a click on it and on the pane does
			await fireEvent.click(container.querySelector('[data-id="node-3"]')!);
			await waitFor(() => expect(vueFlow.getNode('node-3')?.selected).toBe(true));
			// A right-click on the pane clears the selection
			await fireEvent.contextMenu(container.querySelector('.vue-flow__pane')!);
			await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(0));
			useContextMenu().close();

			// Select the group by its title bar, which also selects its members
			vueFlow.addSelectedNodes([vueFlow.getNode(group.id)!]);
			await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(3));
			vueFlow.removeSelectedNodes();
			await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(0));

			// Drag a node of the group
			const dragged = vueFlow.getNode('node-1')!;
			const event = new MouseEvent('mousemove');
			await vueFlow.emits.nodeDragStart({ event, node: dragged, nodes: [dragged] });
			await vueFlow.emits.nodeDrag({
				event,
				node: moved(dragged, 40),
				nodes: [moved(dragged, 40)],
			});
			await vueFlow.emits.nodeDragStop({
				event,
				node: moved(dragged, 40),
				nodes: [moved(dragged, 40)],
			});
			expect(emitted<[CanvasNodeMoveEvent[]]>()['update:nodes:position']?.at(-1)?.[0]).toEqual([
				{ id: 'node-1', position: moved(dragged, 40).position },
			]);

			// Drag the group by its title bar
			const titleBar = vueFlow.getNode(group.id)!;
			await vueFlow.emits.nodeDragStart({ event, node: titleBar, nodes: [titleBar] });
			await vueFlow.emits.nodeDrag({
				event,
				node: moved(titleBar, 80),
				nodes: [moved(titleBar, 80)],
			});
			await vueFlow.emits.nodeDragStop({
				event,
				node: moved(titleBar, 80),
				nodes: [moved(titleBar, 80)],
			});
			// Dragging the title bar moves the members of the group
			expect(emitted<[CanvasNodeMoveEvent[]]>()['update:nodes:position']?.at(-1)?.[0]).toEqual([
				{ id: 'node-1', position: { x: 80, y: 0 } },
				{ id: 'node-2', position: { x: 240, y: 0 } },
			]);

			// Update the props with new objects, as the mapping does after a workflow change
			await rerender({
				nodes: [moved(node1, 10), node2, node3, group],
				connections: [...connections],
			});
			await waitFor(() =>
				expect(vueFlow.getNode('node-1')?.position.x).toBe(node1.position.x + 10),
			);

			expect(errors).toEqual([]);
		});

		it('keeps the selection of a node when the props change', async () => {
			const node = createCanvasNodeElement({ id: 'node-1', label: 'Node 1' });
			const { container, rerender } = renderComponent({ props: { nodes: [node] } });
			await waitFor(() =>
				expect(container.querySelector('[data-id="node-1"]')).toBeInTheDocument(),
			);
			const vueFlow = getTestVueFlow();
			vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!]);
			await waitFor(() => expect(vueFlow.getNode('node-1')?.selected).toBe(true));

			await rerender({
				nodes: [createCanvasNodeElement({ id: 'node-1', label: 'Renamed' })],
			});

			await waitFor(() =>
				expect((vueFlow.getNode('node-1') as CanvasNode | undefined)?.data?.label).toBe('Renamed'),
			);
			expect(vueFlow.getNode('node-1')?.selected).toBe(true);
		});

		it('measures a node again when it is shown', async () => {
			let updateNodeInternals:
				| MockInstance<CanvasVueFlowInstance['updateNodeInternals']>
				| undefined;
			onCanvasStoreSetup = (instance) => {
				updateNodeInternals = vi.spyOn(instance, 'updateNodeInternals');
			};
			const hiddenNode = { ...createCanvasNodeElement({ id: 'node-1' }), hidden: true };
			const { rerender } = renderComponent({ props: { nodes: [hiddenNode] } });

			await rerender({ nodes: [{ ...hiddenNode, hidden: undefined }] });

			await waitFor(() => expect(updateNodeInternals).toHaveBeenCalledWith(['node-1']));
		});

		it('shows the minimap for a wheel pan but not for a wheel zoom', async () => {
			const { container, getByTestId } = renderComponent({
				props: { nodes: [createCanvasNodeElement({ id: 'node-1' })] },
			});
			await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());
			const vueFlow = getTestVueFlow();
			const viewport = { x: 0, y: 0, zoom: 1 };

			await vueFlow.emits.move({ event: new WheelEvent('wheel', { ctrlKey: true }), viewport });
			await nextTick();
			expect(getByTestId('canvas-minimap')).not.toBeVisible();

			await vueFlow.emits.move({ event: new WheelEvent('wheel'), viewport });
			await waitFor(() => expect(getByTestId('canvas-minimap')).toBeVisible());
		});

		it('shows the minimap at the start of a wheel pan', async () => {
			const { container, getByTestId } = renderComponent({
				props: { nodes: [createCanvasNodeElement({ id: 'node-1' })] },
			});
			await waitFor(() => expect(getTestVueFlow().viewportInitialized.value).toBe(true));

			// Vue Flow 2 gives only the start of a move for a wheel event that no other one follows
			// in a short time, as with slow steps of a mouse wheel
			await fireEvent.wheel(container.querySelector('.vue-flow__renderer')!, { deltaY: 100 });

			await waitFor(() => expect(getByTestId('canvas-minimap')).toBeVisible());
		});

		describe('fit padding', () => {
			// Vue Flow 2 reads a number as pixels, so each padding is the percentage that gives the
			// space of the padding ratio of Vue Flow 1
			it('fits the view with the space of the padding ratio 0.2', async () => {
				let fitView: MockInstance<CanvasVueFlowInstance['fitView']> | undefined;
				onCanvasStoreSetup = (instance) => {
					fitView = vi.spyOn(instance, 'fitView');
				};

				renderComponent({ props: { nodes: [createCanvasNodeElement({ id: 'node-1' })] } });

				await waitFor(() => expect(fitView).toHaveBeenCalledWith({ maxZoom: 1, padding: '8.3%' }));
			});

			it('fits a tidied selection with the space of the padding ratio 2', async () => {
				let fitBounds: MockInstance<CanvasVueFlowInstance['fitBounds']> | undefined;
				onCanvasStoreSetup = (instance) => {
					fitBounds = vi.spyOn(instance, 'fitBounds');
				};
				const eventBus = createEventBus<CanvasEventBusEvents>();
				const nodes = [
					createCanvasNodeElement({ id: 'node-1' }),
					createCanvasNodeElement({ id: 'node-2', position: { x: 400, y: 100 } }),
				];
				const { container } = renderComponent({
					props: { nodes, eventBus, renderData: createEmptyCanvasRenderData() },
				});
				await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));
				const vueFlow = getTestVueFlow();
				vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!, vueFlow.getNode('node-2')!]);
				await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(2));

				eventBus.emit('tidyUp', { source: 'canvas-button' });

				await waitFor(() =>
					expect(fitBounds).toHaveBeenCalledWith(expect.any(Object), { padding: '33.3%' }),
				);
			});
		});

		it('emits the viewport after a change, not the viewport before it', async () => {
			const { container, emitted } = renderComponent({
				props: { nodes: [createCanvasNodeElement({ id: 'node-1' })] },
			});
			await waitFor(() => expect(container.querySelector('.vue-flow')).toBeInTheDocument());

			await getTestVueFlow().setViewport({ x: 10, y: 20, zoom: 1.5 });

			await waitFor(() =>
				expect(emitted<[{ zoom: number }]>()['viewport:change']?.at(-1)?.[0]).toEqual({
					x: 10,
					y: 20,
					zoom: 1.5,
				}),
			);
		});

		describe('click on a node', () => {
			async function renderWithTwoSelectedNodes() {
				// The positions are on the grid, so a drag smaller than the grid moves no node
				const nodes = [
					createCanvasNodeElement({ id: 'node-1', position: { x: 0, y: 0 } }),
					createCanvasNodeElement({
						id: 'node-2',
						position: { x: 20 * GRID_SIZE, y: 6 * GRID_SIZE },
					}),
				];
				const { container, emitted } = renderComponent({ props: { nodes } });
				await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(2));
				const vueFlow = getTestVueFlow();
				vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!, vueFlow.getNode('node-2')!]);
				await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(2));

				return { vueFlow, emitted, nodeElement: container.querySelector('[data-id="node-1"]')! };
			}

			it('ignores the click that ends a drag of the node', async () => {
				const { vueFlow, emitted, nodeElement } = await renderWithTwoSelectedNodes();

				// A drag smaller than the snap grid moves no node, so Vue Flow still reports a click
				await fireEvent.pointerDown(nodeElement, { clientX: 10, clientY: 10 });
				await fireEvent.mouseDown(nodeElement, { clientX: 10, clientY: 10, view: window });
				await fireEvent.mouseMove(nodeElement, { clientX: 14, clientY: 13, view: window });
				await fireEvent.mouseUp(nodeElement, { clientX: 14, clientY: 13, view: window });
				await fireEvent.click(nodeElement, { clientX: 14, clientY: 13 });
				await nextTick();

				expect(emitted('click:node')).toBeUndefined();
				expect(vueFlow.getSelectedNodes.value).toHaveLength(2);
			});

			it('handles the next click after a drag of the node', async () => {
				const { vueFlow, emitted, nodeElement } = await renderWithTwoSelectedNodes();
				await fireEvent.mouseDown(nodeElement, { clientX: 10, clientY: 10, view: window });
				await fireEvent.mouseMove(nodeElement, { clientX: 14, clientY: 13, view: window });
				await fireEvent.mouseUp(nodeElement, { clientX: 14, clientY: 13, view: window });
				await fireEvent.click(nodeElement, { clientX: 14, clientY: 13 });
				// The browser sends the click of a later press in a later task
				await new Promise((resolve) => setTimeout(resolve));

				await fireEvent.click(nodeElement, { clientX: 14, clientY: 13 });

				expect(emitted('click:node')).toHaveLength(1);
				await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(1));
			});

			it('handles a click whose coordinates differ from the coordinates of the press', async () => {
				const { vueFlow, emitted, nodeElement } = await renderWithTwoSelectedNodes();

				// With fractional display scaling, the browser gives fractional coordinates for the
				// press and whole numbers for the click
				await fireEvent.pointerDown(nodeElement, { clientX: 10.4, clientY: 10.8 });
				await fireEvent.mouseDown(nodeElement, { clientX: 10, clientY: 10, view: window });
				await fireEvent.mouseUp(nodeElement, { clientX: 10, clientY: 10, view: window });
				await fireEvent.click(nodeElement, { clientX: 10, clientY: 10 });

				expect(emitted('click:node')).toHaveLength(1);
				await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(1));
			});
		});

		it('passes the class of the caller to Vue Flow', async () => {
			const { container } = renderComponent({ props: { class: 'caller-class' } });

			await waitFor(() => expect(container.querySelector('.vue-flow')).toHaveClass('caller-class'));
		});

		it('reconciles the group selection when the members of a group change', async () => {
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['node-1', 'node-2'] },
			]);
			const nodes = [
				createCanvasNodeElement({ id: 'node-1' }),
				createCanvasNodeElement({ id: 'node-2', position: { x: 200, y: 0 } }),
				createCanvasNodeElement({ id: 'node-3', position: { x: 400, y: 0 } }),
			];
			const group = createCanvasGroupNode({ nodeIds: ['node-1', 'node-2'] });
			const { container, rerender } = renderComponent({
				props: { nodes: [...nodes, group] },
				global: { provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) } },
			});
			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(4));
			const vueFlow = getTestVueFlow();
			vueFlow.addSelectedNodes([vueFlow.getNode(group.id)!]);
			await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(3));

			// node-3 joins the group but is not selected, so the group is no longer fully selected
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['node-1', 'node-2', 'node-3'] },
			]);
			await rerender({
				nodes: [...nodes, createCanvasGroupNode({ nodeIds: ['node-1', 'node-2', 'node-3'] })],
			});

			await waitFor(() => expect(vueFlow.getNode(group.id)?.selected).toBe(false));
		});

		it('selects a group again when a selection box covers its selected members', async () => {
			workflowDocumentStore.setNodeGroups([
				{ id: 'g1', name: 'Group 1', nodeIds: ['node-1', 'node-2'] },
			]);
			const group = createCanvasGroupNode({ nodeIds: ['node-1', 'node-2'] });
			const { container } = renderComponent({
				props: {
					nodes: [
						createCanvasNodeElement({ id: 'node-1' }),
						createCanvasNodeElement({ id: 'node-2', position: { x: 200, y: 0 } }),
						group,
					],
				},
				global: { provide: { [NodeGroupViewKey as symbol]: createNodeGroupViewMock(false) } },
			});
			await waitFor(() => expect(container.querySelectorAll('.vue-flow__node')).toHaveLength(3));
			const vueFlow = getTestVueFlow();
			vueFlow.addSelectedNodes([vueFlow.getNode(group.id)!]);
			await waitFor(() => expect(vueFlow.getSelectedNodes.value).toHaveLength(3));

			// Vue Flow 2 clears the selection in the same step as it starts the selection box. The
			// box covers the two members, but not the title bar of the group.
			vueFlow.removeSelectedNodes();
			vueFlow.userSelectionActive.value = true;
			vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!, vueFlow.getNode('node-2')!]);
			await nextTick();
			vueFlow.userSelectionActive.value = false;
			await nextTick();

			expect(vueFlow.getSelectedNodes.value.map(({ id }) => id).sort()).toEqual(
				['node-1', 'node-2', group.id].sort(),
			);
		});

		it('emits the id of a node that is selected', async () => {
			const node = createCanvasNodeElement({ id: 'node-1' });
			const { container, emitted } = renderComponent({ props: { nodes: [node] } });
			await waitFor(() =>
				expect(container.querySelector('[data-id="node-1"]')).toBeInTheDocument(),
			);
			const vueFlow = getTestVueFlow();

			vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!]);

			await waitFor(() =>
				expect(emitted<[string | undefined]>()['update:node:selected']?.at(-1)).toEqual(['node-1']),
			);
		});

		it('updates a node component instead of mounting it again when the node changes', async () => {
			const node = createCanvasNodeElement({ id: 'node-1' });
			const { container } = renderComponent({ props: { nodes: [node] } });
			await waitFor(() =>
				expect(container.querySelector('[data-test-id="canvas-node"]')).toBeInTheDocument(),
			);
			const nodeElement = container.querySelector('[data-test-id="canvas-node"]');
			const vueFlow = getTestVueFlow();

			vueFlow.addSelectedNodes([vueFlow.getNode('node-1')!]);
			await waitFor(() => expect(vueFlow.getNode('node-1')?.selected).toBe(true));
			vueFlow.removeSelectedNodes();
			await waitFor(() => expect(vueFlow.getNode('node-1')?.selected).toBe(false));

			expect(container.querySelector('[data-test-id="canvas-node"]')).toBe(nodeElement);
		});
	});
});
