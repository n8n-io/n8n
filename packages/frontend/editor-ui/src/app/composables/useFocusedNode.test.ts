import { computed, defineComponent, h, shallowRef } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import type { INodeProperties } from 'n8n-workflow';
import { createTestNode } from '@/__tests__/mocks';
import { mockedStore } from '@/__tests__/utils';
import { SET_NODE_TYPE } from '@/app/constants';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useFocusPanelStore } from '@/app/stores/focusPanel.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useExperimentalNdvStore } from '@/features/workflows/canvas/experimental/experimentalNdv.store';
import {
	createCanvasGraphGroupNode,
	createCanvasGraphNode,
} from '@/features/workflows/canvas/__tests__/utils';
import {
	CanvasNodeRenderType,
	type CanvasNodeOrGroup,
} from '@/features/workflows/canvas/canvas.types';
import { useFocusedNode } from './useFocusedNode';

vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => 'w0'),
		useRouteWorkflowId: () => computed(() => 'w0'),
	};
});

const parameter: INodeProperties = {
	displayName: 'P0',
	name: 'p0',
	type: 'string',
	default: '',
};

describe('useFocusedNode', () => {
	let experimentalNdvStore: ReturnType<typeof mockedStore<typeof useExperimentalNdvStore>>;
	let focusPanelStore: ReturnType<typeof useFocusPanelStore>;
	let workflowDocumentStore: ReturnType<typeof useWorkflowDocumentStore>;

	function renderComposable(selectedNodes: CanvasNodeOrGroup[]) {
		const selected = shallowRef(selectedNodes);
		let node: ReturnType<typeof useFocusedNode> | undefined;

		render(
			defineComponent({
				setup() {
					node = useFocusedNode(selected);
					return () => h('div');
				},
			}),
			{
				global: {
					provide: { [WorkflowDocumentStoreKey as symbol]: shallowRef(workflowDocumentStore) },
				},
			},
		);

		return { node: computed(() => node?.value?.id), selected };
	}

	function focusParameterOf(nodeId: string) {
		focusPanelStore.openWithFocusedNodeParameter({
			nodeId,
			parameter,
			parameterPath: 'parameters.p0',
		});
	}

	beforeEach(() => {
		localStorage.clear();
		setActivePinia(createTestingPinia({ stubActions: false }));

		workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId('w0'));
		workflowDocumentStore.setNodes([
			createTestNode({ id: 'n0', name: 'N0', parameters: { p0: 'v0' }, type: SET_NODE_TYPE }),
			createTestNode({ id: 'n1', name: 'N1', parameters: { p0: 'v1' }, type: SET_NODE_TYPE }),
		]);

		focusPanelStore = useFocusPanelStore();
		experimentalNdvStore = mockedStore(useExperimentalNdvStore);
		experimentalNdvStore.isNdvInFocusPanelEnabled = true;
	});

	describe('when the experimental NDV is off', () => {
		beforeEach(() => {
			experimentalNdvStore.isNdvInFocusPanelEnabled = false;
		});

		it('ignores the selected node when no parameter is focused', () => {
			const { node } = renderComposable([createCanvasGraphNode({ id: 'n0' })]);

			expect(node.value).toBeUndefined();
		});

		it('gives the node of the focused parameter', () => {
			const { node } = renderComposable([createCanvasGraphNode({ id: 'n0' })]);

			focusParameterOf('n1');

			expect(node.value).toBe('n1');
		});
	});

	describe('when the experimental NDV is on', () => {
		it('gives the node of the focused parameter over the selected node', () => {
			const { node } = renderComposable([createCanvasGraphNode({ id: 'n0' })]);

			focusParameterOf('n1');

			expect(node.value).toBe('n1');
		});

		it('gives no node when nothing is selected', () => {
			const { node } = renderComposable([]);

			expect(node.value).toBeUndefined();
		});

		it('gives the workflow node of one selected default node', () => {
			const { node } = renderComposable([createCanvasGraphNode({ id: 'n0' })]);

			expect(node.value).toBe('n0');
		});

		it('gives no node when a group is selected', () => {
			const { node } = renderComposable([createCanvasGraphGroupNode({ id: 'n0' })]);

			expect(node.value).toBeUndefined();
		});

		it('gives no node when the selected node does not render as a default node', () => {
			const { node } = renderComposable([
				createCanvasGraphNode({
					id: 'n0',
					data: { render: { type: CanvasNodeRenderType.StickyNote, options: {} } },
				}),
			]);

			expect(node.value).toBeUndefined();
		});

		it('gives no node when the selected node is not in the workflow', () => {
			const { node } = renderComposable([createCanvasGraphNode({ id: 'missing' })]);

			expect(node.value).toBeUndefined();
		});

		it('uses the first of several selected nodes', () => {
			const { node, selected } = renderComposable([
				createCanvasGraphNode({ id: 'n1' }),
				createCanvasGraphNode({ id: 'n0' }),
			]);

			expect(node.value).toBe('n1');

			selected.value = [
				createCanvasGraphGroupNode({ id: 'g1' }),
				createCanvasGraphNode({ id: 'n0' }),
			];

			expect(node.value).toBeUndefined();
		});
	});
});
