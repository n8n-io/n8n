import { createComponentRenderer } from '@/__tests__/render';
import { EditorEnabledFeaturesKey } from '@/app/constants/injectionKeys';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	createCanvasNodeProvide,
	createCanvasProvide,
} from '@/features/workflows/canvas/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';
import { NodeConnectionTypes, type IPinData } from 'n8n-workflow';
import { computed, type ComputedRef } from 'vue';
import { setActivePinia } from 'pinia';
import type * as actualVueRouter from 'vue-router';
import { type RouteLocationNormalizedLoadedGeneric, useRoute } from 'vue-router';
import {
	CanvasConnectionMode,
	CanvasNodeRenderType,
	type CanvasConnectionPort,
} from '../../../../canvas.types';
import CanvasNodeDefault from './CanvasNodeDefault.vue';

vi.mock('vue-router', async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...(actual as typeof actualVueRouter),
		useRoute: vi.fn(),
	};
});

const renderNodeInputsMap = new Map<string, ComputedRef<CanvasConnectionPort[]>>();
const renderNodeOutputsMap = new Map<string, ComputedRef<CanvasConnectionPort[]>>();
const pinnedDataByNodeName: IPinData = {};
const executionPinDataByNodeId = new Map<string, ComputedRef<IPinData[string] | undefined>>();

vi.mock('@/features/workflows/canvas/canvas.utils', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/features/workflows/canvas/canvas.utils')>();
	return {
		...actual,
		injectCanvasRenderData: vi.fn(() => ({
			value: actual.createEmptyCanvasRenderData({
				nodeInputsByNodeId: renderNodeInputsMap,
				nodeOutputsByNodeId: renderNodeOutputsMap,
				pinnedDataByNodeName,
				getDisplayedExecutionPinData: (nodeId: string) =>
					executionPinDataByNodeId.get(nodeId)?.value,
			}),
		})),
	};
});

vi.mock('@/features/resolvers/composables/useNodePrivateCredential', () => ({
	useNodePrivateCredential: vi.fn(),
}));

import { useNodePrivateCredential } from '@/features/resolvers/composables/useNodePrivateCredential';

const stubs = {
	NodeIcon: {
		template:
			'<node-icon-stub :data-badge-name="iconSource?.badge?.name" :data-badge-tooltip="iconSource?.badge?.tooltip" :icon-source="iconSource" :size="size" :shrink="shrink" :disabled="disabled"></node-icon-stub>',
		props: ['icon-source', 'size', 'shrink', 'disabled'],
	},
};

const pastRunProvide = (
	blockedNodeTypes: string[] = [],
	blockedCredentialTypes: string[] = [],
) => ({
	[EditorEnabledFeaturesKey as symbol]: computed(() => ({
		pastRun: { blockedNodeTypes, blockedCredentialTypes },
	})),
});

const renderComponent = createComponentRenderer(CanvasNodeDefault, {
	global: {
		stubs,
		provide: {
			...createCanvasProvide(),
		},
	},
});

let nodeTypesStore: MockedStore<typeof useNodeTypesStore>;
let typeAvailabilityPoliciesStore: MockedStore<typeof useTypeAvailabilityPoliciesStore>;
const mockedUseRoute = vi.mocked(useRoute);

beforeEach(() => {
	vi.clearAllMocks();
	renderNodeInputsMap.clear();
	renderNodeOutputsMap.clear();
	for (const key of Object.keys(pinnedDataByNodeName)) {
		delete pinnedDataByNodeName[key];
	}
	executionPinDataByNodeId.clear();
	const pinia = createTestingPinia();
	setActivePinia(pinia);
	nodeTypesStore = mockedStore(useNodeTypesStore);
	typeAvailabilityPoliciesStore = mockedStore(useTypeAvailabilityPoliciesStore);
	mockedUseRoute.mockReturnValue({} as RouteLocationNormalizedLoadedGeneric);
	vi.mocked(useNodePrivateCredential).mockReturnValue({
		hasPrivateCredential: computed(() => false),
		tooltipText: computed(() => ''),
	});
});

describe('CanvasNodeDefault', () => {
	it('should render node correctly', () => {
		const { getByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasNodeProvide(),
				},
				stubs,
			},
		});

		expect(getByTestId('canvas-default-node')).toMatchSnapshot();
	});

	describe('private credential', () => {
		it('shows the private-credential icon (with tooltip) as the node badge, replacing the node badge', () => {
			vi.mocked(useNodePrivateCredential).mockReturnValue({
				hasPrivateCredential: computed(() => true),
				tooltipText: computed(
					() => 'This node uses private credentials that are resolved at runtime.',
				),
			});

			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { icon: { type: 'file', src: 'https://example.com/icon.png' } },
								},
							},
						}),
					},
				},
			});

			const nodeIcon = getByTestId('canvas-default-node').querySelector('node-icon-stub');
			expect(nodeIcon).toHaveAttribute('data-badge-name', 'user-round-key');
			expect(nodeIcon).toHaveAttribute(
				'data-badge-tooltip',
				'This node uses private credentials that are resolved at runtime.',
			);
		});
	});

	describe('restricted node type', () => {
		beforeEach(() => {
			typeAvailabilityPoliciesStore.getNodeTypeAvailability.mockReturnValue({
				name: 'n8n-nodes-base.slack',
				available: false,
				scope: 'instance',
			});
		});

		it('renders the restricted treatment: deactivated look, greyed icon, lock and label', () => {
			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: { type: 'n8n-nodes-base.slack', subtitle: 'send: message' },
						}),
					},
				},
			});

			const node = getByTestId('canvas-default-node');
			expect(node).toHaveClass('disabled');
			expect(node.querySelector('node-icon-stub')).toHaveAttribute('disabled', 'true');
			expect(getByTestId('canvas-node-restricted')).toHaveTextContent('Restricted');
			expect(getByTestId('node-restricted')).toBeInTheDocument();
			expect(node).not.toHaveTextContent('send: message');
		});

		it('renders the normal look for a node restricted now in a past run', () => {
			const { getByTestId, queryByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: { type: 'n8n-nodes-base.slack', subtitle: 'send: message' },
						}),
						...pastRunProvide(),
					},
				},
			});

			const node = getByTestId('canvas-default-node');
			expect(node).not.toHaveClass('disabled');
			expect(node.querySelector('node-icon-stub')).not.toHaveAttribute('disabled', 'true');
			expect(queryByTestId('canvas-node-restricted')).not.toBeInTheDocument();
			expect(node).toHaveTextContent('send: message');
			expect(getByTestId('node-restriction-hint')).toBeInTheDocument();
			expect(queryByTestId('node-restricted')).not.toBeInTheDocument();
		});

		it('keeps the restricted treatment in a past run that was blocked for this node type', () => {
			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: { type: 'n8n-nodes-base.slack', subtitle: 'send: message' },
						}),
						...pastRunProvide(['n8n-nodes-base.slack']),
					},
				},
			});

			expect(getByTestId('canvas-default-node')).toHaveClass('disabled');
			expect(getByTestId('canvas-node-restricted')).toHaveTextContent('Restricted');
		});

		it('keeps the lock visible on a deactivated restricted node', () => {
			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: { type: 'n8n-nodes-base.slack', disabled: true },
						}),
					},
				},
			});

			expect(getByTestId('node-restricted')).toBeInTheDocument();
		});

		it('shows the hint lock on a deactivated node restricted now in a past run', () => {
			const { getByTestId, queryByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: { type: 'n8n-nodes-base.slack', disabled: true },
						}),
						...pastRunProvide(),
					},
				},
			});

			expect(getByTestId('node-restriction-hint')).toBeInTheDocument();
			expect(queryByTestId('node-restricted')).not.toBeInTheDocument();
		});
	});

	describe('inputs and outputs', () => {
		it.each([
			[1, 1, '96px'],
			[1, 3, '128px'],
			[1, 4, '160px'],
			[3, 1, '128px'],
			[4, 1, '160px'],
			[4, 4, '160px'],
		])(
			'should adjust height css variable based on the number of inputs and outputs (%i inputs, %i outputs)',
			(inputCount, outputCount, expected) => {
				renderNodeInputsMap.set(
					'node',
					computed(() =>
						Array.from({ length: inputCount }, () => ({
							type: NodeConnectionTypes.Main,
							index: 0,
						})),
					),
				);
				renderNodeOutputsMap.set(
					'node',
					computed(() =>
						Array.from({ length: outputCount }, () => ({
							type: NodeConnectionTypes.Main,
							index: 0,
						})),
					),
				);

				const { getByText } = renderComponent({
					global: {
						stubs,
						provide: {
							...createCanvasNodeProvide(),
						},
					},
				});

				const nodeElement = getByText('Test Node').closest('.node');
				expect(nodeElement).toHaveStyle({ '--canvas-node--height': expected });
			},
		);
	});

	describe('selected', () => {
		it('should apply selected class when node is selected', () => {
			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({ selected: true }),
					},
				},
			});
			expect(getByText('Test Node').closest('.node')).toHaveClass('selected');
		});

		it('should not apply selected class when node is not selected', () => {
			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide(),
					},
				},
			});
			expect(getByText('Test Node').closest('.node')).not.toHaveClass('selected');
		});
	});

	describe('disabled', () => {
		it('should apply disabled class when node is disabled', () => {
			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								disabled: true,
							},
						}),
					},
				},
			});

			expect(getByText('Test Node').closest('.node')).toHaveClass('disabled');
			expect(getByText('(Deactivated)')).toBeVisible();
		});

		it('should apply disabled class when node is not installed', () => {
			nodeTypesStore.getIsNodeInstalled = vi.fn().mockReturnValue(false);
			const { getByText } = renderComponent({
				global: {
					provide: {
						...createCanvasNodeProvide({ data: { type: 'n8n-nodes-test.testNode' } }),
					},
				},
			});
			expect(getByText('Test Node').closest('.node')).toHaveClass('disabled');
		});

		it('should not apply disabled class when node is not installed and route is demo', () => {
			mockedUseRoute.mockReturnValue({
				name: VIEWS.DEMO,
			} as RouteLocationNormalizedLoadedGeneric);
			nodeTypesStore.getIsNodeInstalled = vi.fn().mockReturnValue(false);
			const { getByText } = renderComponent({
				global: {
					provide: {
						...createCanvasNodeProvide({ data: { type: 'n8n-nodes-test.testNode' } }),
					},
				},
			});
			expect(getByText('Test Node').closest('.node')).not.toHaveClass('disabled');
		});

		it('should not apply disabled class when node is enabled', () => {
			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide(),
					},
				},
			});
			expect(getByText('Test Node').closest('.node')).not.toHaveClass('disabled');
		});

		it('should render strike-through when node is disabled and has node input and output handles', () => {
			renderNodeInputsMap.set(
				'node',
				computed(() => [{ type: NodeConnectionTypes.Main, index: 0 }]),
			);
			renderNodeOutputsMap.set(
				'node',
				computed(() => [{ type: NodeConnectionTypes.Main, index: 0 }]),
			);

			const { container } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								disabled: true,
								connections: {
									[CanvasConnectionMode.Input]: {
										[NodeConnectionTypes.Main]: [
											[{ node: 'node', type: NodeConnectionTypes.Main, index: 0 }],
										],
									},
									[CanvasConnectionMode.Output]: {
										[NodeConnectionTypes.Main]: [
											[{ node: 'node', type: NodeConnectionTypes.Main, index: 0 }],
										],
									},
								},
							},
						}),
					},
				},
			});

			expect(container.querySelector('.disabledStrikeThrough')).toBeVisible();
		});
	});

	describe('waiting', () => {
		it('should apply waiting class when node is waiting', () => {
			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({ data: { execution: { running: true, waiting: '123' } } }),
					},
				},
			});
			const node = getByText('Test Node').closest('.node');
			expect(node).toHaveClass('waiting');
			expect(node?.querySelector('.statusRing')).not.toBeNull();
		});
	});

	describe('running', () => {
		it('should apply running class when node is running', () => {
			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({ data: { execution: { running: true } } }),
					},
				},
			});
			const node = getByText('Test Node').closest('.node');
			expect(node).toHaveClass('running');
			expect(node?.querySelector('.statusRing')).not.toBeNull();
		});

		it('should not render the status ring when node is idle', () => {
			const { getByText } = renderComponent({
				global: { stubs, provide: { ...createCanvasNodeProvide() } },
			});
			expect(getByText('Test Node').closest('.node')?.querySelector('.statusRing')).toBeNull();
		});
	});

	describe('execution pin data', () => {
		it('should apply pinned styling instead of success styling when node output used execution pin data', () => {
			executionPinDataByNodeId.set(
				'node',
				computed(() => [{ json: { ok: true } }]),
			);

			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								execution: { status: 'success', running: false },
								runData: { outputMap: {}, iterations: 1, visible: true },
							},
						}),
					},
				},
			});

			const nodeElement = getByText('Test Node').closest('.node');
			expect(nodeElement).toHaveClass('pinned');
			expect(nodeElement).not.toHaveClass('success');
		});

		it('should apply pinned styling for workflow pin data without execution pin data', () => {
			pinnedDataByNodeName['Test Node'] = [{ json: { ok: true } }];

			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								execution: { status: 'success', running: false },
								runData: { outputMap: {}, iterations: 1, visible: true },
							},
						}),
					},
				},
			});

			expect(getByText('Test Node').closest('.node')).toHaveClass('pinned');
		});
	});

	describe('configurable', () => {
		it('should render configurable node correctly', () => {
			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { configurable: true },
								},
							},
						}),
					},
				},
			});

			expect(getByTestId('canvas-configurable-node')).toMatchSnapshot();
		});

		describe('inputs', () => {
			it.each([
				[
					'1 required',
					[{ type: NodeConnectionTypes.AiLanguageModel, index: 0, required: true }],
					'224px',
				],
				[
					'2 required, 1 optional',
					[
						{ type: NodeConnectionTypes.AiTool, index: 0 },
						{ type: NodeConnectionTypes.AiDocument, index: 0, required: true },
						{ type: NodeConnectionTypes.AiMemory, index: 0, required: true },
					],
					'224px',
				],
				[
					'2 required, 2 optional',
					[
						{ type: NodeConnectionTypes.AiTool, index: 0 },
						{ type: NodeConnectionTypes.AiLanguageModel, index: 0 },
						{ type: NodeConnectionTypes.AiDocument, index: 0, required: true },
						{ type: NodeConnectionTypes.AiMemory, index: 0, required: true },
					],
					'224px',
				],
				[
					'1 required, 4 optional',
					[
						{ type: NodeConnectionTypes.AiLanguageModel, index: 0, required: true },
						{ type: NodeConnectionTypes.AiTool, index: 0 },
						{ type: NodeConnectionTypes.AiDocument, index: 0 },
						{ type: NodeConnectionTypes.AiMemory, index: 0 },
						{ type: NodeConnectionTypes.AiMemory, index: 0 },
					],
					'272px',
				],
			])(
				'should adjust width css variable based on the number of non-main inputs (%s)',
				(_, nonMainInputs, expected) => {
					renderNodeInputsMap.set(
						'node',
						computed(() => [
							{ type: NodeConnectionTypes.Main, index: 0 },
							...(nonMainInputs as CanvasConnectionPort[]),
						]),
					);

					const { getByText } = renderComponent({
						global: {
							stubs,
							provide: {
								...createCanvasNodeProvide({
									data: {
										render: {
											type: CanvasNodeRenderType.Default,
											options: {
												configurable: true,
											},
										},
									},
								}),
							},
						},
					});

					const nodeElement = getByText('Test Node').closest('.node');
					expect(nodeElement).toHaveStyle({ '--canvas-node--width': expected });
				},
			);
		});
	});

	describe('configuration', () => {
		it('should render configuration node correctly', () => {
			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { configuration: true },
								},
							},
						}),
					},
				},
			});

			expect(getByTestId('canvas-configuration-node')).toMatchSnapshot();
		});

		it('should show the full name as the label title', () => {
			const label = 'Send a message in Slack to the support channel';
			const { getByText } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							label,
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { configuration: true },
								},
							},
						}),
					},
				},
			});

			expect(getByText(label)).toHaveAttribute('title', label);
		});

		it('should render configurable configuration node correctly', () => {
			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { configurable: true, configuration: true },
								},
							},
						}),
					},
				},
			});

			expect(getByTestId('canvas-configurable-node')).toMatchSnapshot();
		});

		it.each([
			[1, '240px'],
			[4, '240px'],
			[6, '336px'],
		])(
			'should give a node with %s non-main outputs at the top a width of %s',
			(outputCount, expectedWidth) => {
				renderNodeInputsMap.set(
					'node',
					computed(() => [
						{ type: NodeConnectionTypes.Main, index: 0 },
						{ type: NodeConnectionTypes.AiLanguageModel, index: 0 },
					]),
				);
				renderNodeOutputsMap.set(
					'node',
					computed(() =>
						Array.from({ length: outputCount }, (_, index) => ({
							type: NodeConnectionTypes.AiTool,
							index,
						})),
					),
				);

				const { getByText } = renderComponent({
					global: {
						stubs,
						provide: {
							...createCanvasNodeProvide({
								data: {
									render: {
										type: CanvasNodeRenderType.Default,
										options: { configurable: true, configuration: true },
									},
								},
							}),
						},
					},
				});

				expect(getByText('Test Node').closest('.node')).toHaveStyle({
					'--canvas-node--width': expectedWidth,
					'--canvas-node--height': '80px',
				});
			},
		);
	});

	describe('trigger', () => {
		it('should render trigger node correctly', () => {
			const { getByTestId } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { trigger: true },
								},
							},
						}),
					},
				},
			});

			expect(getByTestId('canvas-trigger-node')).toMatchSnapshot();
		});
	});

	it('should emit "activate" on double click', async () => {
		const { getByText, emitted } = renderComponent({
			global: {
				stubs,
				provide: {
					...createCanvasNodeProvide(),
				},
			},
		});

		await fireEvent.dblClick(getByText('Test Node'));

		expect(emitted()).toHaveProperty('activate');
	});

	describe('placeholder node', () => {
		it('should emit "replace:node" event when placeholder node is double-clicked', async () => {
			const nodeId = 'placeholder-node-id';
			const { getByText, emitted } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							id: nodeId,
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { placeholder: true },
								},
							},
						}),
					},
				},
			});

			await fireEvent.dblClick(getByText('Test Node'));

			expect(emitted()).toHaveProperty('replace:node');
			expect(emitted('replace:node')?.[0]).toEqual([nodeId]);
		});

		it('should emit "replace:node" instead of "activate" when placeholder node is double-clicked', async () => {
			const nodeId = 'placeholder-node-id-2';
			const { getByText, emitted } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							id: nodeId,
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { placeholder: true },
								},
							},
						}),
					},
				},
			});

			await fireEvent.dblClick(getByText('Test Node'));

			// Placeholder nodes should emit replace:node, not activate
			expect(emitted()).toHaveProperty('replace:node');
			expect(emitted()).not.toHaveProperty('activate');
			expect(emitted('replace:node')?.[0]).toEqual([nodeId]);
		});

		it('should not emit "replace:node" when non-placeholder node is clicked', async () => {
			const { getByText, emitted } = renderComponent({
				global: {
					stubs,
					provide: {
						...createCanvasNodeProvide({
							data: {
								render: {
									type: CanvasNodeRenderType.Default,
									options: { placeholder: false },
								},
							},
						}),
					},
				},
			});

			await fireEvent.click(getByText('Test Node'));

			expect(emitted()).not.toHaveProperty('replace:node');
		});
	});
});
