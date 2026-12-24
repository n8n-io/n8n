import { defineComponent, nextTick, watch } from 'vue';
import type { PropType } from 'vue';
import { createPinia } from 'pinia';
import { screen, fireEvent, waitFor } from '@testing-library/vue';
import type { INodeTypeDescription } from 'n8n-workflow';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { useViewStacks } from '@/features/shared/nodeCreator/composables/useViewStacks';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { mockNodeTypeDescription } from '@/__tests__/mocks';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { mockActionCreateElement, mockSimplifiedNodeType } from '../../__tests__/utils';
import NodesListPanel from './NodesListPanel.vue';
import {
	AI_CATEGORY_AGENTS,
	AI_CATEGORY_LANGUAGE_MODELS,
	AI_CATEGORY_ROOT_NODES,
	AI_NODE_CREATOR_VIEW,
	AI_SUBCATEGORY,
	CORE_NODES_CATEGORY,
	DEBOUNCE_TIME,
	FLOWS_CONTROL_SUBCATEGORY,
	HELPERS_SUBCATEGORY,
	HITL_SUBCATEGORY,
	HUMAN_IN_THE_LOOP_CATEGORY,
	TRANSFORM_DATA_SUBCATEGORY,
	OTHER_TRIGGER_NODES_SUBCATEGORY,
	REGULAR_NODE_CREATOR_VIEW,
	SCHEDULE_TRIGGER_NODE_TYPE,
	CUSTOM_API_CALL_KEY,
	HTTP_REQUEST_NODE_TYPE,
	NODE_CREATOR_OPEN_SOURCES,
	TRIGGER_NODE_CREATOR_VIEW,
} from '@/app/constants';
import type { ActionTypeDescription, NodeFilterType, SimplifiedNodeType } from '@/Interface';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestNode } from '@/__tests__/mocks';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useUIStore } from '@/app/stores/ui.store';

const mockEmptyCanvasGroupsEnabled = vi.hoisted(() => ({ value: true }));

vi.mock('@/features/workflows/canvas/composables/useEmptyCanvasGroupsFlag', () => ({
	useEmptyCanvasGroupsFlag: () => mockEmptyCanvasGroupsEnabled,
}));

vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: () => ({ run: vi.fn().mockResolvedValue(undefined) }),
}));

vi.mock('vue-router', () => ({
	useRoute: vi.fn(() => ({ query: {}, params: {} })),
	useRouter: vi.fn(),
	RouterLink: vi.fn(),
}));

function getWrapperComponent(setup: () => void) {
	const wrapperComponent = defineComponent({
		components: {
			NodesListPanel,
		},
		props: {
			nodeTypes: {
				type: Array as PropType<INodeTypeDescription[]>,
				required: false,
			},
		},
		setup,
		template: '<NodesListPanel @nodeTypeSelected="e => $emit(\'nodeTypeSelected\', e)" />',
	});

	return createComponentRenderer(wrapperComponent, {
		global: {
			plugins: [createPinia()],
		},
	})();
}

describe('NodesListPanel', () => {
	beforeEach(() => {
		mockEmptyCanvasGroupsEnabled.value = true;
	});

	// Every panel mount schedules a keyboard-navigation refresh via setTimeout.
	// Drain it while the document still exists — a timer surviving the last test
	// fires after jsdom teardown and fails the run with an unhandled error.
	afterEach(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	describe('should render nodes', () => {
		it('should render trigger items', async () => {
			const mockedTriggerNodes = [...Array(2).keys()].map((n) =>
				mockSimplifiedNodeType({
					name: `Trigger Node ${n}`,
					displayName: `Trigger Node ${n}`,
					group: ['trigger'],
				}),
			);
			const mockedRegularNodes = [...Array(2).keys()].map((n) =>
				mockSimplifiedNodeType({
					name: `Regular Node ${n}`,
					displayName: `Regular Node ${n}`,
					group: ['input'],
				}),
			);

			const { container } = getWrapperComponent(() => {
				const { setMergeNodes } = useNodeCreatorStore();

				vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockReturnValue(false);
				setMergeNodes([...mockedTriggerNodes, ...mockedRegularNodes]);
				return {};
			});

			await nextTick();
			expect(screen.getByText('What triggers this workflow?')).toBeInTheDocument();
			expect(screen.queryByTestId('node-creator-search-bar')).toBeInTheDocument();
			screen.getByText('On app event').click();
			await nextTick();
			expect(screen.queryByTestId('node-creator-search-bar')).not.toBeInTheDocument();
			mockedTriggerNodes.forEach((n) => {
				expect(screen.queryByText(n.name)).toBeInTheDocument();
			});

			mockedRegularNodes.forEach((n) => {
				expect(screen.queryByText(n.name)).not.toBeInTheDocument();
			});

			expect(container.querySelector('.backButton')).toBeInTheDocument();

			await fireEvent.click(container.querySelector('.backButton')!);
			await nextTick();

			expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9);
		});

		it('should hide a listed trigger whose node type is not loaded', async () => {
			getWrapperComponent(() => {
				vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockImplementation(
					(type) => type === SCHEDULE_TRIGGER_NODE_TYPE,
				);
				return {};
			});
			await nextTick();

			expect(screen.queryByText('On a schedule')).not.toBeInTheDocument();
			expect(screen.getByText('Trigger manually')).toBeInTheDocument();
		});

		it('should render regular nodes', async () => {
			const mockedNodes = [...Array(8).keys()].map(
				(n) =>
					mockSimplifiedNodeType({
						name: `Node ${n}`,
						displayName: `Node ${n}`,
						group: ['input'],
					}) as INodeTypeDescription,
			);
			const categorizedNodes = [
				[CORE_NODES_CATEGORY, TRANSFORM_DATA_SUBCATEGORY],
				[CORE_NODES_CATEGORY, FLOWS_CONTROL_SUBCATEGORY],
				[CORE_NODES_CATEGORY, HELPERS_SUBCATEGORY],
				[HUMAN_IN_THE_LOOP_CATEGORY, HITL_SUBCATEGORY],
			].map(
				([category, subcategory]) =>
					mockSimplifiedNodeType({
						name: subcategory,
						displayName: subcategory,
						group: ['input'],
						codex: { categories: [category], subcategories: { [category]: [subcategory] } },
					}) as INodeTypeDescription,
			);

			const wrapperComponent = defineComponent({
				components: {
					NodesListPanel,
				},
				props: {
					nodeTypes: {
						type: Array as PropType<INodeTypeDescription[]>,
						required: true,
					},
					selectedView: {
						type: String as PropType<NodeFilterType>,
						default: REGULAR_NODE_CREATOR_VIEW,
						required: false,
					},
				},
				setup(props) {
					const { setMergeNodes, setSelectedView } = useNodeCreatorStore();
					vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockReturnValue(false);

					watch(
						() => props.nodeTypes,
						(nodeTypes: INodeTypeDescription[]) => {
							setMergeNodes([...nodeTypes]);
						},
						{ immediate: true },
					);
					watch(
						() => props.selectedView,
						(selectedView: NodeFilterType) => {
							setSelectedView(selectedView);
						},
						{ immediate: true },
					);
				},
				template: '<NodesListPanel @nodeTypeSelected="e => $emit(\'nodeTypeSelected\', e)" />',
			});

			const renderComponent = createComponentRenderer(wrapperComponent);

			renderComponent({
				pinia: createPinia(),
				props: {
					nodeTypes: [...mockedNodes, ...categorizedNodes],
					selectedView: REGULAR_NODE_CREATOR_VIEW,
				},
			});

			await nextTick();
			expect(screen.getByText('What happens next?')).toBeInTheDocument();
			expect(screen.queryAllByTestId('item-iterator-item').map((item) => item.textContent)).toEqual(
				[
					expect.stringContaining('Action in an app'),
					expect.stringContaining('Data transformation'),
					expect.stringContaining('Flow'),
					expect.stringContaining('Core'),
					expect.stringContaining('Human review'),
					expect.stringContaining('Add another trigger'),
					expect.stringContaining('Group'),
				],
			);

			screen.getByText('Action in an app').click();
			await nextTick();
			mockedNodes.forEach((n) => {
				expect(screen.queryByText(n.displayName)).toBeInTheDocument();
			});
		});
	});

	describe('should search nodes', () => {
		const mockedNodes = [...Array(8).keys()].map(
			(n) =>
				mockSimplifiedNodeType({
					name: `Node ${n}`,
					displayName: `Node ${n}`,
					group: ['trigger'],
				}) as INodeTypeDescription,
		);

		const wrapperComponent = defineComponent({
			components: {
				NodesListPanel,
			},
			props: {
				nodeTypes: {
					type: Array as PropType<INodeTypeDescription[]>,
					required: true,
				},
			},
			setup(props) {
				const { setMergeNodes } = useNodeCreatorStore();

				watch(
					() => props.nodeTypes,
					(nodeTypes: INodeTypeDescription[]) => {
						setMergeNodes([...nodeTypes]);
					},
					{ immediate: true },
				);
			},
			template: '<NodesListPanel @nodeTypeSelected="e => $emit(\'nodeTypeSelected\', e)" />',
		});

		const renderComponent = createComponentRenderer(wrapperComponent, {
			pinia: createPinia(),
			props: {
				nodeTypes: mockedNodes,
			},
		});

		it('should be visible in the root view', async () => {
			renderComponent();
			await nextTick();

			expect(screen.queryByTestId('node-creator-search-bar')).toBeInTheDocument();
		});

		it('should find Group when the workflow has nodes but no trigger', async () => {
			getWrapperComponent(() => {
				useWorkflowDocumentStore(createWorkflowDocumentId('')).setNodes([createTestNode()]);
			});
			await nextTick();

			await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
				target: { value: 'group' },
			});

			await waitFor(() => expect(screen.getByText('Group')).toBeInTheDocument());
		});

		it('should not be visible if subcategory contains less than 9 items', async () => {
			renderComponent();
			await nextTick();

			screen.getByText('On app event').click();
			await nextTick();
			expect(screen.queryByTestId('node-creator-search-bar')).not.toBeInTheDocument();
			expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(8);
		});
		it('should be visible if subcategory contains 9 or more items', async () => {
			const { rerender } = renderComponent();
			await nextTick();

			mockedNodes.push(
				mockSimplifiedNodeType({
					name: 'Ninth node',
					displayName: 'Ninth node',
					group: ['trigger'],
				}) as INodeTypeDescription,
			);

			await rerender({ nodeTypes: [...mockedNodes] });
			await nextTick();

			screen.getByText('On app event').click();
			await nextTick();

			expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9);
			expect(screen.queryByTestId('node-creator-search-bar')).toBeInTheDocument();
		});

		it('should correctly handle search', async () => {
			const { container } = renderComponent();
			await nextTick();

			screen.getByText('On app event').click();
			await nextTick();

			await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
				target: { value: 'Ninth' },
			});
			await waitFor(() => expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(1));

			await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
				target: { value: 'Non sense' },
			});
			await waitFor(() => expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(0));
			expect(screen.getByText('No results for "Non sense"')).toBeInTheDocument();

			await fireEvent.click(container.querySelector('svg[data-icon=circle-x]')!);
			await waitFor(() => expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9));
		});

		it('should trim search input before emitting update', async () => {
			renderComponent();
			await nextTick();

			expect(screen.queryByTestId('node-creator-search-bar')).toBeInTheDocument();
			await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
				target: { value: '    Node 1' },
			});

			await waitFor(() => expect(screen.queryByText('Node 1')).toBeInTheDocument());
			expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(1);

			expect(screen.getByTestId('node-creator-search-bar')).toHaveValue('Node 1');
		});
	});

	describe('Group command visibility', () => {
		function renderWithConnectionSource({ grouped }: { grouped: boolean }) {
			return getWrapperComponent(() => {
				const source = createTestNode({ id: 'source', name: 'Source' });
				const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(''));
				workflowDocumentStore.setNodes([source]);
				if (grouped) workflowDocumentStore.createGroup([source.id], 'Group 1');

				useUIStore().lastInteractedWithNodeId = source.id;
				const nodeCreatorStore = useNodeCreatorStore();
				nodeCreatorStore.openSource = NODE_CREATOR_OPEN_SOURCES.PLUS_ENDPOINT;
				nodeCreatorStore.setSelectedView(REGULAR_NODE_CREATOR_VIEW);
			});
		}

		it('hides Group when adding from a plus inside a group', async () => {
			renderWithConnectionSource({ grouped: true });
			await nextTick();

			expect(screen.queryByText('Group')).not.toBeInTheDocument();
			await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
				target: { value: 'group' },
			});
			await waitFor(() => expect(screen.queryByText('Group')).not.toBeInTheDocument());
		});

		it('shows Group when adding from a plus outside a group', async () => {
			renderWithConnectionSource({ grouped: false });
			await nextTick();

			expect(screen.getByText('Group')).toBeInTheDocument();
		});

		it('shows Group from the global node creator despite stale grouped-node state', async () => {
			getWrapperComponent(() => {
				const source = createTestNode({ id: 'source', name: 'Source' });
				const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(''));
				workflowDocumentStore.setNodes([source]);
				workflowDocumentStore.createGroup([source.id], 'Group 1');

				useUIStore().lastInteractedWithNodeId = source.id;
				const nodeCreatorStore = useNodeCreatorStore();
				nodeCreatorStore.openSource = NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON;
				nodeCreatorStore.setSelectedView(REGULAR_NODE_CREATOR_VIEW);
			});
			await nextTick();

			expect(screen.getByText('Group')).toBeInTheDocument();
		});

		it('keeps Group hidden while navigating in replacement mode', async () => {
			getWrapperComponent(() => {
				const source = createTestNode({ id: 'source', name: 'Source' });
				const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(''));
				workflowDocumentStore.setNodes([source]);

				const appNode = mockNodeTypeDescription({ name: 'appNode', displayName: 'App Node' });
				useNodeTypesStore().setNodeTypes([appNode]);
				const nodeCreatorStore = useNodeCreatorStore();
				nodeCreatorStore.setMergeNodes([appNode]);
				nodeCreatorStore.openingContext = 'replacement';
				nodeCreatorStore.setSelectedView(REGULAR_NODE_CREATOR_VIEW);
			});
			await nextTick();

			expect(screen.queryByText('Group')).not.toBeInTheDocument();

			await fireEvent.click(screen.getByText('Action in an app'));
			await nextTick();
			await fireEvent.click(document.querySelector('.backButton')!);
			await waitFor(() => expect(screen.getByTestId('node-creator-search-bar')).toBeVisible());
			expect(useNodeCreatorStore().openingContext).toBe('replacement');
			expect(screen.queryByText('Group')).not.toBeInTheDocument();
		});

		it('clears replacement context when the panel is closed', async () => {
			const { unmount } = getWrapperComponent(() => {
				const nodeCreatorStore = useNodeCreatorStore();
				nodeCreatorStore.openingContext = 'replacement';
				nodeCreatorStore.setSelectedView(REGULAR_NODE_CREATOR_VIEW);
			});
			await nextTick();

			const nodeCreatorStore = useNodeCreatorStore();
			expect(nodeCreatorStore.openingContext).toBe('replacement');

			unmount();
			expect(nodeCreatorStore.openingContext).toBeNull();
		});
	});

	// Reproduces ADO-5590 (GH #33955): typing in the node-creator search field
	// runs the fuzzy filter on every keystroke with no debounce, so rapid typing
	// re-filters and re-renders on each character. AgentsMode debounces its
	// search (see AgentsMode.vue), but the regular node search does not.
	describe('should debounce search', () => {
		const searchNodes = [
			...[...Array(8).keys()].map(
				(n) =>
					mockSimplifiedNodeType({
						name: `Trigger Node ${n}`,
						displayName: `Trigger Node ${n}`,
						group: ['trigger'],
					}) as INodeTypeDescription,
			),
			mockSimplifiedNodeType({
				name: 'Zephyr',
				displayName: 'Zephyr',
				group: ['trigger'],
			}) as INodeTypeDescription,
		];

		const wrapperComponent = defineComponent({
			components: {
				NodesListPanel,
			},
			props: {
				nodeTypes: {
					type: Array as PropType<INodeTypeDescription[]>,
					required: true,
				},
			},
			setup(props) {
				const { setMergeNodes } = useNodeCreatorStore();

				watch(
					() => props.nodeTypes,
					(nodeTypes: INodeTypeDescription[]) => {
						setMergeNodes([...nodeTypes]);
					},
					{ immediate: true },
				);
			},
			template: '<NodesListPanel @nodeTypeSelected="e => $emit(\'nodeTypeSelected\', e)" />',
		});

		it('should not filter results until the search debounce window elapses', async () => {
			vi.useFakeTimers();
			try {
				const renderComponent = createComponentRenderer(wrapperComponent, {
					pinia: createPinia(),
					props: {
						nodeTypes: searchNodes,
					},
				});
				renderComponent();
				await nextTick();

				screen.getByText('On app event').click();
				await nextTick();
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9);

				await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
					target: { value: 'Zephyr' },
				});
				await nextTick();

				// The keystroke should be debounced: filtering must not run yet, so the
				// full, unfiltered list is still shown immediately after typing.
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9);

				// Once the debounce window elapses, the search runs and filters.
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH + 1);
				await nextTick();

				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(1);
				expect(screen.queryByText('Zephyr')).toBeInTheDocument();
			} finally {
				vi.useRealTimers();
			}
		});

		it('should reset the list immediately when the search is cleared', async () => {
			vi.useFakeTimers();
			try {
				const renderComponent = createComponentRenderer(wrapperComponent, {
					pinia: createPinia(),
					props: {
						nodeTypes: searchNodes,
					},
				});
				renderComponent();
				await nextTick();

				screen.getByText('On app event').click();
				await nextTick();

				await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
					target: { value: 'Zephyr' },
				});
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH + 1);
				await nextTick();
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(1);

				// Clearing is not debounced: the full list is back without any
				// timer advance, and the pending-search window cannot restore the
				// stale term afterwards.
				await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
					target: { value: '' },
				});
				await nextTick();
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9);

				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH + 1);
				await nextTick();
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9);
			} finally {
				vi.useRealTimers();
			}
		});

		it('should select the active item with Enter after typing a trailing space', async () => {
			vi.useFakeTimers();
			try {
				const renderComponent = createComponentRenderer(wrapperComponent, {
					pinia: createPinia(),
					props: {
						nodeTypes: searchNodes,
					},
				});
				const { emitted } = renderComponent();
				await nextTick();

				screen.getByText('On app event').click();
				await nextTick();

				await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
					target: { value: 'Zephyr' },
				});
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH + 1);
				await nextTick();
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(1);

				await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
					target: { value: 'Zephyr ' },
				});
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH + 1);
				await nextTick();

				await fireEvent.keyDown(screen.getByTestId('node-creator-search-bar'), {
					key: 'Enter',
				});
				// Keyboard navigation refreshes its selectable items via setTimeout
				await vi.advanceTimersByTimeAsync(1);
				await nextTick();

				expect(emitted().nodeTypeSelected).toHaveLength(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it('should apply a pending search before keyboard navigation acts on the list', async () => {
			vi.useFakeTimers();
			try {
				const renderComponent = createComponentRenderer(wrapperComponent, {
					pinia: createPinia(),
					props: {
						nodeTypes: searchNodes,
					},
				});
				renderComponent();
				await nextTick();

				screen.getByText('On app event').click();
				await nextTick();

				await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
					target: { value: 'Zephyr' },
				});
				await nextTick();
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(9);

				// Pressing Enter within the debounce window flushes the search, so
				// selection happens against the filtered list, not the stale one.
				await fireEvent.keyDown(screen.getByTestId('node-creator-search-bar'), {
					key: 'Enter',
				});
				await nextTick();
				expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(1);
				expect(screen.queryByText('Zephyr')).toBeInTheDocument();
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('openingContext', () => {
		it('should have null openingContext by default', () => {
			getWrapperComponent(() => {
				const nodeCreatorStore = useNodeCreatorStore();
				const { setMergeNodes } = nodeCreatorStore;

				setMergeNodes([
					mockSimplifiedNodeType({
						name: 'Test Node',
						displayName: 'Test Node',
						group: ['input'],
					}),
				]);

				expect(nodeCreatorStore.openingContext).toBeNull();
				return {};
			});
		});

		it('should maintain openingContext when set to "replacement"', async () => {
			getWrapperComponent(() => {
				const nodeCreatorStore = useNodeCreatorStore();
				const { setMergeNodes } = nodeCreatorStore;

				setMergeNodes([
					mockSimplifiedNodeType({
						name: 'Test Node',
						displayName: 'Test Node',
						group: ['input'],
					}),
				]);

				// Simulate setting context when replacing a node
				nodeCreatorStore.openingContext = 'replacement';
				expect(nodeCreatorStore.openingContext).toBe('replacement');
				return {};
			});

			await nextTick();
		});

		it('should allow resetting openingContext back to null', async () => {
			getWrapperComponent(() => {
				const nodeCreatorStore = useNodeCreatorStore();
				const { setMergeNodes } = nodeCreatorStore;

				setMergeNodes([
					mockSimplifiedNodeType({
						name: 'Test Node',
						displayName: 'Test Node',
						group: ['input'],
					}),
				]);

				// Set context
				nodeCreatorStore.openingContext = 'replacement';
				expect(nodeCreatorStore.openingContext).toBe('replacement');

				// Reset context (simulating node creator close)
				nodeCreatorStore.openingContext = null;
				expect(nodeCreatorStore.openingContext).toBeNull();
				return {};
			});

			await nextTick();
		});

		it('should push pending initial view stack on top of default view when set', async () => {
			const evalNodeType = 'n8n-nodes-base.evaluation';
			const evalNodeDisplayName = 'Evaluation';
			const mockedNodes = [
				mockSimplifiedNodeType({
					name: evalNodeType,
					displayName: evalNodeDisplayName,
					group: ['input'],
				}) as INodeTypeDescription,
			];

			const pinia = createPinia();

			const wrapperComponent = defineComponent({
				components: { NodesListPanel },
				setup() {
					const nodeCreatorStore = useNodeCreatorStore();
					nodeCreatorStore.setMergeNodes(
						mockedNodes.map((n) => n as unknown as SimplifiedNodeType),
					);
					nodeCreatorStore.setActions({
						[evalNodeType]: [
							{ name: evalNodeType, displayName: 'Set Outputs', actionKey: 'setOutputs' },
						] as unknown as ActionTypeDescription[],
					});
					nodeCreatorStore.openNodeCreatorForActions('wf-id', evalNodeType);
				},
				template: '<NodesListPanel @nodeTypeSelected="e => $emit(\'nodeTypeSelected\', e)" />',
			});

			createComponentRenderer(wrapperComponent, {
				global: {
					plugins: [pinia],
					stubs: { ActionsRenderer: true },
				},
			})();
			await nextTick();

			const viewStacks = useViewStacks();
			expect(viewStacks.activeViewStack.mode).toBe('actions');
			expect(viewStacks.activeViewStack.title).toBe(evalNodeDisplayName);
		});

		it('should preserve openingContext during node search when in replacement mode', async () => {
			const mockedNodes = [...Array(10).keys()].map(
				(n) =>
					mockSimplifiedNodeType({
						name: `Node ${n}`,
						displayName: `Node ${n}`,
						group: ['input'],
					}) as INodeTypeDescription,
			);

			const wrapperComponent = defineComponent({
				components: {
					NodesListPanel,
				},
				props: {
					nodeTypes: {
						type: Array as PropType<INodeTypeDescription[]>,
						required: true,
					},
					selectedView: {
						type: String as PropType<NodeFilterType>,
						default: REGULAR_NODE_CREATOR_VIEW,
						required: false,
					},
				},
				setup(props) {
					const nodeCreatorStore = useNodeCreatorStore();
					const { setMergeNodes, setSelectedView } = nodeCreatorStore;

					// Set replacement context
					nodeCreatorStore.openingContext = 'replacement';

					watch(
						() => props.nodeTypes,
						(nodeTypes: INodeTypeDescription[]) => {
							setMergeNodes([...nodeTypes]);
						},
						{ immediate: true },
					);
					watch(
						() => props.selectedView,
						(selectedView: NodeFilterType) => {
							setSelectedView(selectedView);
						},
						{ immediate: true },
					);

					return { nodeCreatorStore };
				},
				template: '<NodesListPanel @nodeTypeSelected="e => $emit(\'nodeTypeSelected\', e)" />',
			});

			const renderComponent = createComponentRenderer(wrapperComponent);

			renderComponent({
				pinia: createPinia(),
				props: {
					nodeTypes: mockedNodes,
					selectedView: REGULAR_NODE_CREATOR_VIEW,
				},
			});

			await nextTick();

			const nodeCreatorStore = useNodeCreatorStore();
			expect(nodeCreatorStore.openingContext).toBe('replacement');

			// Perform search
			await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
				target: { value: 'Node 5' },
			});
			await nextTick();

			// Context should still be 'replacement' after search
			expect(nodeCreatorStore.openingContext).toBe('replacement');
		});
	});

	describe('custom API call hint', () => {
		it.each([
			[false, true],
			[true, false],
		])(
			'should set hint visibility when HTTP Request unavailable is %s (visible: %s)',
			async (httpUnavailable, hintVisible) => {
				getWrapperComponent(() => {
					vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockImplementation(
						(type) => httpUnavailable && type === HTTP_REQUEST_NODE_TYPE,
					);
					return {};
				});
				await nextTick();

				useViewStacks().pushViewStack({
					title: 'Slack',
					subcategory: 'Slack',
					mode: 'actions',
					hasSearch: true,
					items: [
						mockActionCreateElement('Slack'),
						mockActionCreateElement('Slack', { actionKey: CUSTOM_API_CALL_KEY }),
					],
				});
				await nextTick();

				expect(screen.queryByText(/custom Slack API call/) !== null).toBe(hintVisible);
			},
		);
	});

	describe('entries without nodes', () => {
		const otherTrigger = mockNodeTypeDescription({
			name: 'otherTrigger',
			displayName: 'Other Trigger',
			group: ['trigger'],
			codex: {
				categories: [CORE_NODES_CATEGORY],
				subcategories: { [CORE_NODES_CATEGORY]: [OTHER_TRIGGER_NODES_SUBCATEGORY] },
			},
		});
		const agent = mockNodeTypeDescription({
			name: 'agent',
			displayName: 'Agent',
			codex: { categories: [AI_SUBCATEGORY], subcategories: { AI: [AI_CATEGORY_AGENTS] } },
		});
		const languageModel = mockNodeTypeDescription({
			name: 'languageModel',
			displayName: 'Language Model',
			codex: { categories: [AI_SUBCATEGORY], subcategories: { AI: [AI_CATEGORY_LANGUAGE_MODELS] } },
		});
		const unlistedAiNode = mockNodeTypeDescription({
			name: 'unlistedAiNode',
			displayName: 'Unlisted AI Node',
			codex: { categories: [AI_SUBCATEGORY], subcategories: { AI: [AI_CATEGORY_ROOT_NODES] } },
		});

		function renderView(
			view: NodeFilterType,
			nodes: INodeTypeDescription[],
			restricted: Record<string, 'instance'> = {},
		) {
			getWrapperComponent(() => {
				const { setMergeNodes, setSelectedView } = useNodeCreatorStore();
				useNodeTypesStore().setNodeTypes(nodes);
				mockRestrictedNodeTypes(restricted);
				setMergeNodes(nodes);
				setSelectedView(view);
				return {};
			});
			return nextTick();
		}

		it('should not list a subcategory that contains no nodes', async () => {
			await renderView(TRIGGER_NODE_CREATOR_VIEW, []);

			expect(screen.queryByText('Other ways...')).not.toBeInTheDocument();
		});

		it('should list a subcategory that contains a node', async () => {
			await renderView(TRIGGER_NODE_CREATOR_VIEW, [otherTrigger]);

			expect(screen.getByText('Other ways...')).toBeInTheDocument();
		});

		it('should not list a view whose subcategories contain no nodes', async () => {
			await renderView(AI_NODE_CREATOR_VIEW, [agent]);

			expect(screen.getByText('Agent')).toBeInTheDocument();
			expect(screen.queryByText('Other AI Nodes')).not.toBeInTheDocument();
		});

		it('should not list a view inside a section that contains no nodes', async () => {
			await renderView(REGULAR_NODE_CREATOR_VIEW, [agent]);

			expect(screen.queryByText('Add another trigger')).not.toBeInTheDocument();
		});

		it('should list a view inside a section that contains a node', async () => {
			const trigger = mockSimplifiedNodeType({
				name: 'otherTrigger',
				group: ['trigger'],
				codex: {
					categories: [CORE_NODES_CATEGORY],
					subcategories: { [CORE_NODES_CATEGORY]: [OTHER_TRIGGER_NODES_SUBCATEGORY] },
				},
			}) as INodeTypeDescription;
			await renderView(REGULAR_NODE_CREATOR_VIEW, [agent, trigger]);

			expect(screen.getByText('Add another trigger')).toBeInTheDocument();
		});

		it('should list a view when one of its subcategories contains a node', async () => {
			await renderView(AI_NODE_CREATOR_VIEW, [agent, languageModel]);

			expect(screen.getByText('Other AI Nodes')).toBeInTheDocument();
		});

		it('should not count links as content', async () => {
			await renderView(REGULAR_NODE_CREATOR_VIEW, [unlistedAiNode]);

			expect(screen.getByText('What happens next?')).toBeInTheDocument();
			expect(screen.queryByText('AI')).not.toBeInTheDocument();
		});

		it('should not count restricted nodes as content', async () => {
			await renderView(TRIGGER_NODE_CREATOR_VIEW, [otherTrigger], { otherTrigger: 'instance' });

			expect(screen.queryByText('Other ways...')).not.toBeInTheDocument();
		});
	});

	describe('restricted node types', () => {
		const triggerNodes = [...Array(9).keys()].map(
			(n) =>
				mockSimplifiedNodeType({
					name: `Trigger Node ${n}`,
					displayName: `Trigger Node ${n}`,
					group: ['trigger'],
				}) as INodeTypeDescription,
		);

		function renderTriggerView() {
			const { container } = getWrapperComponent(() => {
				const { setMergeNodes } = useNodeCreatorStore();
				setMergeNodes([...triggerNodes]);
				return {};
			});
			return container;
		}

		it('hides a restricted type while browsing', async () => {
			renderTriggerView();
			mockRestrictedNodeTypes({ 'Trigger Node 3': 'instance' });
			await nextTick();

			screen.getByText('On app event').click();
			await nextTick();

			expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(8);
			expect(screen.queryByText('Trigger Node 3')).not.toBeInTheDocument();
		});

		it('hides a restricted type in a root view opened on top of a sub-node slot list', async () => {
			renderTriggerView();
			mockRestrictedNodeTypes({ 'Trigger Node 3': 'instance' });
			await nextTick();
			useViewStacks().pushViewStack({ title: 'Tools', mode: 'nodes', showRestrictedNodes: true });
			const { setSelectedView } = useNodeCreatorStore();
			setSelectedView(REGULAR_NODE_CREATOR_VIEW);
			await nextTick();
			setSelectedView(TRIGGER_NODE_CREATOR_VIEW);
			await nextTick();

			screen.getByText('On app event').click();
			await nextTick();

			expect(screen.queryAllByTestId('item-iterator-item')).toHaveLength(8);
			expect(screen.queryByText('Trigger Node 3')).not.toBeInTheDocument();
		});

		it('shows a restricted type last when searched for', async () => {
			vi.useFakeTimers();
			try {
				renderTriggerView();
				mockRestrictedNodeTypes({ 'Trigger Node 3': 'instance' });
				await nextTick();

				screen.getByText('On app event').click();
				await nextTick();

				await fireEvent.input(screen.getByTestId('node-creator-search-bar'), {
					target: { value: 'Trigger Node' },
				});
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH + 1);
				await nextTick();

				const items = screen.getAllByTestId('item-iterator-item');
				expect(items).toHaveLength(9);
				expect(items[items.length - 1]).toHaveTextContent('Trigger Node 3');
				expect(
					items[items.length - 1].querySelector('[data-test-id="node-creator-restricted-item"]'),
				).toBeInTheDocument();
				expect(screen.getAllByTestId('node-creator-restricted-item')).toHaveLength(1);
			} finally {
				vi.useRealTimers();
			}
		});
	});
});
