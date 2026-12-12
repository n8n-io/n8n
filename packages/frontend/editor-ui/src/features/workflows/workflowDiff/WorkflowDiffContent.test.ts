import { describe, it, expect, vi, beforeEach } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { render, screen } from '@testing-library/vue';
import type { INodeUi } from '@/Interface';
import { CanvasRenderDataKey } from '@/app/constants/injectionKeys';
import {
	createCanvasNodeElement,
	createCanvasNodeProps,
	createCanvasProvide,
} from '@/features/workflows/canvas/__tests__/utils';
import { CanvasNodeRenderType, type CanvasNode } from '@/features/workflows/canvas/canvas.types';
import { createEmptyCanvasRenderData } from '@/features/workflows/canvas/canvas.utils';

interface CapturedCanvasProps {
	id: string;
	nodes: unknown[];
	connections: unknown[];
	applyLayout?: boolean;
}

// Track what props are passed to child components
let capturedSyncedCanvasProps: { top?: CapturedCanvasProps; bottom?: CapturedCanvasProps } = {};

// Mock SyncedWorkflowCanvas
vi.mock('@/features/workflows/workflowDiff/SyncedWorkflowCanvas.vue', () => ({
	default: defineComponent({
		name: 'SyncedWorkflowCanvas',
		props: ['id', 'nodes', 'connections', 'applyLayout'],
		setup(props, { slots }) {
			if (props.id === 'top') {
				capturedSyncedCanvasProps.top = { ...props };
			} else if (props.id === 'bottom') {
				capturedSyncedCanvasProps.bottom = { ...props };
			}
			return () =>
				h('div', { 'data-test-id': `synced-canvas-${props.id}` }, [
					props.id,
					...props.nodes.flatMap((node: CanvasNode) =>
						node.data
							? (slots.node?.({
									nodeProps: createCanvasNodeProps({ id: node.id, data: node.data }),
								}) ?? [])
							: [],
					),
				]);
		},
	}),
}));

vi.mock('@/app/composables/useWorkflowId', () => ({
	useWorkflowId: () => ref(''),
	useRouteWorkflowId: () => ref(''),
}));

vi.mock('@/app/composables/useRunWorkflow', () => ({
	useRunWorkflow: () => ({ runEntireWorkflow: vi.fn() }),
}));

vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: () => ({ startChat: vi.fn() }),
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: () => ({
		getNodeType: () => ({ name: 'test', description: 'Test node' }),
		getAllNodeTypes: () => ({
			nodeTypes: {},
			init: async () => {},
			getByNameAndVersion: () => undefined,
		}),
	}),
}));

// Mock WorkflowDiffAside
vi.mock('@/features/workflows/workflowDiff/WorkflowDiffAside.vue', () => ({
	default: defineComponent({
		name: 'WorkflowDiffAside',
		props: ['node'],
		emits: ['close'],
		setup(props) {
			return () =>
				h('div', { 'data-test-id': 'workflow-diff-aside' }, `Aside: ${props.node?.name}`);
		},
	}),
}));

// Mock NodeDiff
vi.mock('@/features/workflows/workflowDiff/NodeDiff.vue', () => ({
	default: defineComponent({
		name: 'NodeDiff',
		props: ['oldString', 'newString', 'outputFormat'],
		setup() {
			return () => h('div', { 'data-test-id': 'node-diff' });
		},
	}),
}));

// Mock useProvideViewportSync and useInjectViewportSync
vi.mock('@/features/workflows/workflowDiff/useViewportSync', () => ({
	useProvideViewportSync: () => ({
		selectedDetailId: ref(undefined),
		onNodeClick: vi.fn(),
		syncIsEnabled: ref(true),
	}),
	useInjectViewportSync: () => ({
		triggerViewportChange: vi.fn(),
		onViewportChange: vi.fn(),
		selectedDetailId: ref(undefined),
		triggerNodeClick: vi.fn(),
	}),
}));

vi.mock('@n8n/i18n', async (importOriginal) => {
	const actual = (await importOriginal()) as object;
	return {
		...actual,
		useI18n: () => ({
			baseText: (key: string) => key,
		}),
	};
});

// Import after mocks
import WorkflowDiffContent from './WorkflowDiffContent.vue';

describe('WorkflowDiffContent', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		capturedSyncedCanvasProps = {};
		createTestingPinia();
	});

	const defaultProps = {
		sourceNodes: [],
		sourceConnections: [],
		targetNodes: [],
		targetConnections: [],
		sourceLabel: 'Before',
		targetLabel: 'After',
		sourceExists: true,
		targetExists: true,
		nodeDiffs: { oldString: '', newString: '' },
		isSourceWorkflowNew: false,
		nodesDiff: new Map(),
		connectionsDiff: new Map(),
		sourceRenderData: createEmptyCanvasRenderData(),
		targetRenderData: createEmptyCanvasRenderData(),
	};

	describe('panels', () => {
		it('does not expose workflow execution controls in either diff canvas', () => {
			const trigger = createCanvasNodeElement({
				data: {
					name: 'Manual start',
					type: 'n8n-nodes-base.manualTrigger',
					render: { type: CanvasNodeRenderType.Default, options: { trigger: true } },
				},
			});
			const renderData = createEmptyCanvasRenderData();
			render(WorkflowDiffContent, {
				props: { ...defaultProps, sourceNodes: [trigger], targetNodes: [trigger] },
				global: {
					provide: {
						...createCanvasProvide(),
						[CanvasRenderDataKey as symbol]: ref(renderData),
					},
				},
			});

			expect(screen.getAllByTestId('canvas-trigger-node')).toHaveLength(2);
			expect(screen.queryAllByTestId('execute-workflow-button-Manual start')).toHaveLength(0);
		});

		it('should render two canvas panels when both workflows exist', () => {
			render(WorkflowDiffContent, { props: defaultProps });

			expect(screen.getByTestId('synced-canvas-top')).toBeInTheDocument();
			expect(screen.getByTestId('synced-canvas-bottom')).toBeInTheDocument();
		});

		it('adds the prefix to the canvas ids', () => {
			render(WorkflowDiffContent, {
				props: { ...defaultProps, canvasIdPrefix: 'wf-1' },
			});

			expect(screen.getByTestId('synced-canvas-wf-1-top')).toBeInTheDocument();
			expect(screen.getByTestId('synced-canvas-wf-1-bottom')).toBeInTheDocument();
		});

		it('should display source label', () => {
			render(WorkflowDiffContent, {
				props: { ...defaultProps, sourceLabel: 'Remote' },
			});

			expect(screen.getByText('Remote')).toBeInTheDocument();
		});

		it('should display target label', () => {
			render(WorkflowDiffContent, {
				props: { ...defaultProps, targetLabel: 'Local' },
			});

			expect(screen.getByText('Local')).toBeInTheDocument();
		});

		it('should pass nodes and connections to source canvas', () => {
			const sourceNodes = [{ id: 'node-1', position: { x: 0, y: 0 } }] as CanvasNode[];
			const sourceConnections = [{ id: 'conn-1', source: 'a', target: 'b' }];

			render(WorkflowDiffContent, {
				props: { ...defaultProps, sourceNodes, sourceConnections },
			});

			expect(capturedSyncedCanvasProps.top).toMatchObject({
				nodes: sourceNodes,
				connections: sourceConnections,
			});
		});

		it('should pass nodes and connections to target canvas', () => {
			const targetNodes = [{ id: 'node-2', position: { x: 0, y: 0 } }] as CanvasNode[];
			const targetConnections = [{ id: 'conn-2', source: 'a', target: 'b' }];

			render(WorkflowDiffContent, {
				props: { ...defaultProps, targetNodes, targetConnections },
			});

			expect(capturedSyncedCanvasProps.bottom).toMatchObject({
				nodes: targetNodes,
				connections: targetConnections,
			});
		});
	});

	describe('empty workflow states', () => {
		it('should show "New Workflow" when source does not exist and target does', () => {
			render(WorkflowDiffContent, {
				props: { ...defaultProps, sourceExists: false, isSourceWorkflowNew: true },
			});

			expect(screen.getByText('workflowDiff.newWorkflow')).toBeInTheDocument();
		});

		it('should show "Deleted Workflow" when source does not exist and is not new', () => {
			render(WorkflowDiffContent, {
				props: { ...defaultProps, sourceExists: false, isSourceWorkflowNew: false },
			});

			expect(screen.getByText('workflowDiff.deletedWorkflow')).toBeInTheDocument();
		});

		it('should show "Deleted Workflow" when target does not exist', () => {
			render(WorkflowDiffContent, {
				props: { ...defaultProps, targetExists: false },
			});

			expect(screen.getByText('workflowDiff.deletedWorkflow')).toBeInTheDocument();
		});
	});

	describe('apply layout', () => {
		it('should pass applyLayout=true to both canvases when prop is true', () => {
			render(WorkflowDiffContent, {
				props: { ...defaultProps, applyLayout: true },
			});

			expect(capturedSyncedCanvasProps.top).toMatchObject({ applyLayout: true });
			expect(capturedSyncedCanvasProps.bottom).toMatchObject({ applyLayout: true });
		});

		it('should pass applyLayout as falsy to canvases when prop is not provided', () => {
			render(WorkflowDiffContent, {
				props: defaultProps,
			});

			expect(capturedSyncedCanvasProps.top?.applyLayout).toBeFalsy();
			expect(capturedSyncedCanvasProps.bottom?.applyLayout).toBeFalsy();
		});
	});

	describe('aside panel', () => {
		it('should not render aside when no node is selected', () => {
			render(WorkflowDiffContent, {
				props: defaultProps,
			});

			expect(screen.queryByTestId('workflow-diff-aside')).not.toBeInTheDocument();
		});

		it('should render aside when a node is selected', () => {
			const selectedNode: INodeUi = {
				id: 'node-1',
				name: 'Test Node',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			render(WorkflowDiffContent, {
				props: { ...defaultProps, selectedNode },
			});

			expect(screen.getByTestId('workflow-diff-aside')).toBeInTheDocument();
			expect(screen.getByText('Aside: Test Node')).toBeInTheDocument();
		});
	});
});
