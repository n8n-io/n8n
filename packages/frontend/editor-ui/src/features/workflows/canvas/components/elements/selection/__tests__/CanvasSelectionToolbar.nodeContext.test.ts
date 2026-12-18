import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { renderComponent } from '@/__tests__/render';
import { STICKY_NODE_TYPE } from '@/app/constants';
import CanvasSelectionToolbar from '../CanvasSelectionToolbar.vue';
import type { CanvasLayoutNode } from '@/features/workflows/canvas/canvas.types';
import {
	createCanvasGraphNode,
	withVueFlowProvider,
} from '@/features/workflows/canvas/__tests__/utils';

const CanvasSelectionToolbarHost = withVueFlowProvider(CanvasSelectionToolbar);

const isEnabled = { value: true };
vi.mock('@/features/ai/instanceAi/composables/useIsNodeContextEnabled', () => ({
	useIsNodeContextEnabled: () => isEnabled,
}));

function nodes(count: number): CanvasLayoutNode[] {
	return Array.from({ length: count }, (_, i) =>
		createCanvasGraphNode({ id: `n${i}`, position: { x: i, y: 0 } }),
	);
}

describe('CanvasSelectionToolbar — add to chat', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		isEnabled.value = true;
	});

	it('shows the button when flag on and multiple nodes selected', () => {
		const { queryByTestId } = renderComponent(CanvasSelectionToolbarHost, {
			props: { selectedNodes: nodes(2) },
		});
		expect(queryByTestId('canvas-selection-toolbar-add-to-chat')).toBeTruthy();
	});

	it('hides the button for a single selected node (its own hover toolbar owns that)', () => {
		const { queryByTestId } = renderComponent(CanvasSelectionToolbarHost, {
			props: { selectedNodes: nodes(1) },
		});
		expect(queryByTestId('canvas-selection-toolbar-add-to-chat')).toBeNull();
	});

	it('hides the button when only sticky notes are selected', () => {
		const stickies = nodes(2).map((node) => ({
			...node,
			data: { type: STICKY_NODE_TYPE },
		})) as CanvasLayoutNode[];
		const { queryByTestId } = renderComponent(CanvasSelectionToolbarHost, {
			props: { selectedNodes: stickies },
		});
		expect(queryByTestId('canvas-selection-toolbar-add-to-chat')).toBeNull();
	});

	it('shows the button when sticky notes are selected with a node', () => {
		const [node, sticky] = nodes(2);
		const { queryByTestId } = renderComponent(CanvasSelectionToolbarHost, {
			props: {
				selectedNodes: [node, { ...sticky, data: { type: STICKY_NODE_TYPE } } as CanvasLayoutNode],
			},
		});
		expect(queryByTestId('canvas-selection-toolbar-add-to-chat')).toBeTruthy();
	});

	it('hides the button when the flag is off', () => {
		isEnabled.value = false;
		const { queryByTestId } = renderComponent(CanvasSelectionToolbarHost, {
			props: { selectedNodes: nodes(2) },
		});
		expect(queryByTestId('canvas-selection-toolbar-add-to-chat')).toBeNull();
	});
});
