import CanvasHandleRenderer from './CanvasHandleRenderer.vue';
import { NodeConnectionTypes } from 'n8n-workflow';
import { createComponentRenderer } from '@/__tests__/render';
import { CanvasNodeHandleKey } from '@/app/constants';
import { defineComponent, ref, type ComputedRef } from 'vue';
import {
	CANVAS_HANDLE_PART_CLASS,
	CANVAS_NODE_GROUP_INPUT_HANDLE,
	CanvasConnectionMode,
	type CanvasConnectionPort,
	type CanvasElementPortWithRenderData,
} from '../../../canvas.types';
import { Position } from '@xyflow/vue';
import {
	createCanvasNodeProvide,
	createCanvasProvide,
} from '@/features/workflows/canvas/__tests__/utils';

const renderNodeInputsMap = new Map<string, ComputedRef<CanvasConnectionPort[]>>();
const renderNodeOutputsMap = new Map<string, ComputedRef<CanvasConnectionPort[]>>();

vi.mock('@/features/workflows/canvas/canvas.utils', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/features/workflows/canvas/canvas.utils')>();
	return {
		...actual,
		injectCanvasRenderData: vi.fn(() => ({
			value: actual.createEmptyCanvasRenderData({
				nodeInputsByNodeId: renderNodeInputsMap,
				nodeOutputsByNodeId: renderNodeOutputsMap,
			}),
		})),
	};
});

const renderComponent = createComponentRenderer(CanvasHandleRenderer, {
	global: {
		provide: {
			...createCanvasProvide(),
			...createCanvasNodeProvide(),
		},
	},
});

const Handle = defineComponent({
	props: {
		isConnectableEnd: Boolean,
	},
	template: '<div :data-connectable-end="isConnectableEnd"><slot /></div>',
});

describe('CanvasHandleRenderer', () => {
	it('should render the main input handle correctly', async () => {
		const { container } = renderComponent({
			props: {
				mode: CanvasConnectionMode.Input,
				type: NodeConnectionTypes.Main,
				index: 0,
				position: Position.Left,
				offset: { left: '10px', top: '10px' },
				label: 'Main Input',
			},
			global: {
				stubs: {
					Handle,
				},
			},
		});

		expect(container.querySelector('.handle')).toBeInTheDocument();
		expect(container.querySelector('.inputs.main')).toBeInTheDocument();
	});

	it('should render the main output handle correctly', async () => {
		const { container } = renderComponent({
			props: {
				mode: CanvasConnectionMode.Output,
				type: NodeConnectionTypes.Main,
				index: 0,
				position: Position.Right,
				offset: { right: '10px', bottom: '10px' } as CanvasElementPortWithRenderData['offset'],
				label: 'Main Output',
			},
			global: {
				stubs: {
					Handle,
				},
			},
		});

		expect(container.querySelector('.handle')).toBeInTheDocument();
		expect(container.querySelector('.outputs.main')).toBeInTheDocument();
		expect(container.querySelector('[data-connectable-end="false"]')).toBeInTheDocument();
	});

	it('allows a main output to receive a drag from an empty-group input', async () => {
		const { container } = renderComponent({
			props: {
				mode: CanvasConnectionMode.Output,
				type: NodeConnectionTypes.Main,
				index: 0,
				position: Position.Right,
				offset: { right: '10px', bottom: '10px' } as CanvasElementPortWithRenderData['offset'],
				label: 'Main Output',
			},
			global: {
				provide: {
					...createCanvasProvide({
						connectingHandle: {
							nodeId: 'anchor',
							handleId: CANVAS_NODE_GROUP_INPUT_HANDLE,
							handleType: 'target',
							isEmptyGroupTargetStart: true,
						},
					}),
					...createCanvasNodeProvide(),
				},
				stubs: { Handle },
			},
		});

		expect(container.querySelector('[data-connectable-end="true"]')).toBeInTheDocument();
	});

	it('should render the non-main handle correctly', async () => {
		const { container } = renderComponent({
			props: {
				mode: CanvasConnectionMode.Input,
				type: NodeConnectionTypes.AiTool,
				index: 0,
				position: Position.Top,
				offset: { top: '10px', left: '5px' },
				label: 'AI Tool Input',
			},
			global: {
				stubs: {
					Handle,
				},
			},
		});

		expect(container.querySelector('.handle')).toBeInTheDocument();
		expect(container.querySelector('.inputs.ai_tool')).toBeInTheDocument();
	});

	// Vue Flow 2 measures each element of a node that has the class `source` or `target` as a handle
	it.each([
		[CanvasConnectionMode.Input, NodeConnectionTypes.Main, Position.Left, 'target'],
		[CanvasConnectionMode.Output, NodeConnectionTypes.Main, Position.Right, 'source'],
		[CanvasConnectionMode.Input, NodeConnectionTypes.AiTool, Position.Bottom, 'target'],
		[CanvasConnectionMode.Output, NodeConnectionTypes.AiTool, Position.Top, 'source'],
	] as const)(
		'should mark the parts of the %s %s handle with their own class, not with a Vue Flow handle class',
		(mode, type, position, handleType) => {
			const { container } = renderComponent({
				props: { mode, type, index: 0, position, connectionsCount: 0 },
				global: { stubs: { Handle } },
			});

			expect(
				container.querySelector(`.${CANVAS_HANDLE_PART_CLASS[handleType]}`),
			).toBeInTheDocument();
			expect(container.querySelector('.source, .target')).not.toBeInTheDocument();
		},
	);

	it('should provide the label correctly', async () => {
		const label = 'Test Label';
		const { getByText } = renderComponent({
			props: {
				mode: CanvasConnectionMode.Input,
				type: NodeConnectionTypes.AiTool,
				index: 0,
				position: Position.Top,
				offset: { top: '10px', left: '5px' },
				label,
			},
			global: {
				provide: {
					[String(CanvasNodeHandleKey)]: { label: ref(label) },
				},
				stubs: {
					Handle,
				},
			},
		});

		expect(getByText(label)).toBeInTheDocument();
	});
});
