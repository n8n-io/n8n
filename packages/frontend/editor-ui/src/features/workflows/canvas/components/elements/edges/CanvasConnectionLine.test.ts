import CanvasConnectionLine from './CanvasConnectionLine.vue';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { ConnectionLineProps } from '@xyflow/vue';
import { Position } from '@xyflow/vue';
import {
	createCanvasGraphNode,
	createCanvasProvide,
} from '@/features/workflows/canvas/__tests__/utils';
import { CANVAS_NODE_GROUP_INPUT_HANDLE } from '../../../canvas.types';
import { waitFor } from '@testing-library/vue';

const DEFAULT_PROPS = {
	fromX: 0,
	fromY: 0,
	fromPosition: Position.Top,
	toX: 100,
	toY: 100,
	toPosition: Position.Bottom,
	pointer: { x: 100, y: 100 },
	connectionStatus: null,
} satisfies Partial<ConnectionLineProps>;
const renderComponent = createComponentRenderer(CanvasConnectionLine, {
	props: DEFAULT_PROPS,
	global: {
		provide: {
			...createCanvasProvide(),
		},
	},
});

const renderComponentFromInputHandle = createComponentRenderer(CanvasConnectionLine, {
	props: DEFAULT_PROPS,
	global: {
		provide: {
			...createCanvasProvide({
				connectingHandle: {
					nodeId: 'group:g1',
					handleId: CANVAS_NODE_GROUP_INPUT_HANDLE,
					handleType: 'target',
					isEmptyGroupTargetStart: true,
				},
			}),
		},
	},
});

beforeEach(() => {
	const pinia = createTestingPinia();
	setActivePinia(pinia);
});

describe('CanvasConnectionLine', () => {
	it('should render a correct bezier path', () => {
		const { container } = renderComponent({
			props: DEFAULT_PROPS,
		});

		const edge = container.querySelector('.vue-flow__edge-path');

		expect(edge).toHaveAttribute('d', 'M0,0 C0,-62.5 100,162.5 100,100');
		expect(edge).toHaveStyle({
			strokeLinecap: 'round',
			strokeLinejoin: 'round',
		});
	});

	it('should render a correct smooth step path when the connection is backwards', () => {
		const { container } = renderComponent({
			props: {
				...DEFAULT_PROPS,
				fromX: 0,
				fromY: 0,
				fromPosition: Position.Right,
				toX: -100,
				toY: -100,
				toPosition: Position.Left,
				pointer: { x: -100, y: -100 },
			},
		});

		const edges = container.querySelectorAll('.vue-flow__edge-path');

		// Vue Flow 2 leaves out the points that lie on a straight segment
		expect(edges[0]).toHaveAttribute('d', 'M0 0L 24,0Q 40,0 40,16L 40,114Q 40,130 24,130L-50 130');
		expect(edges[1]).toHaveAttribute(
			'd',
			'M-50 130L -124,130Q -140,130 -140,114L -140,-84Q -140,-100 -124,-100L-100 -100',
		);
	});

	it('should render a bezier path when the connection starts from an input handle', () => {
		const { container } = renderComponentFromInputHandle({
			props: {
				...DEFAULT_PROPS,
				fromX: 100,
				fromY: 0,
				fromPosition: Position.Left,
				toX: -100,
				toY: -100,
				toPosition: Position.Left,
				pointer: { x: -100, y: -100 },
			},
		});

		const edge = container.querySelector('.vue-flow__edge-path');

		expect(edge).toHaveAttribute('d', 'M100,0 C0,0 -188.38834764831844,-100 -100,-100');
	});

	it('should end at the pointer when the handle near the pointer cannot take the connection', () => {
		const { container } = renderComponent({
			props: { ...DEFAULT_PROPS, toX: 500, toY: 500, connectionStatus: 'invalid' },
		});

		expect(container.querySelector('.vue-flow__edge-path')).toHaveAttribute(
			'd',
			'M0,0 C0,-62.5 100,162.5 100,100',
		);
	});

	it('should end at the handle that can take the connection', () => {
		const { container } = renderComponent({
			props: { ...DEFAULT_PROPS, pointer: { x: 500, y: 500 }, connectionStatus: 'valid' },
		});

		expect(container.querySelector('.vue-flow__edge-path')).toHaveAttribute(
			'd',
			'M0,0 C0,-62.5 100,162.5 100,100',
		);
	});

	it('should start at the side of the handle, not at its centre', () => {
		const fromHandle = {
			id: 'outputs/main/0',
			nodeId: 'node',
			type: 'source' as const,
			position: Position.Top,
			x: 40,
			y: -8,
			width: 16,
			height: 16,
		};
		const fromNode = createCanvasGraphNode({ id: 'node', position: { x: 0, y: 0 } });
		fromNode.internals.handleBounds = { source: [fromHandle], target: null };
		const { container } = renderComponent({
			props: { ...DEFAULT_PROPS, fromX: 48, fromY: 0, fromNode, fromHandle },
		});

		expect(container.querySelector('.vue-flow__edge-path')?.getAttribute('d')).toMatch(/^M48,-8 /);
	});

	it('should show the connection line after a short delay', async () => {
		vi.useFakeTimers();
		const { container } = renderComponent({
			props: DEFAULT_PROPS,
		});

		const edge = container.querySelector('.vue-flow__edge-path');

		expect(edge).not.toHaveClass('visible');

		vi.advanceTimersByTime(300);

		await waitFor(() => expect(edge).toHaveClass('visible'));
	});
});
