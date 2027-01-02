import {
	createTestNode,
	createTestNodeProperties,
	createTestWorkflow,
	mockNodeTypeDescription,
} from '@/__tests__/mocks';
import { useRoute } from 'vue-router';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useHistoryHelper } from '@/app/composables/useHistoryHelper';
import { useUIStore } from '@/app/stores/ui.store';
import type { AddedNodesAndConnections } from '@/Interface';
import { cleanup, waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import {
	EVALUATION_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	NodeConnectionTypes,
	isEmptyGroupAnchor,
} from 'n8n-workflow';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '../stores/workflowDocument.store';
import { createPinia, setActivePinia } from 'pinia';
import { useWorkflowsStore } from '../stores/workflows.store';
import { useWorkflowsListStore } from '../stores/workflowsList.store';
import { useWorkflowExecutionStateStore } from '../stores/workflowExecutionState.store';
import { useNodeTypesStore } from '../stores/nodeTypes.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { createComponentRenderer, renderComponent } from '@/__tests__/render';
import AboutModal from '@/app/components/AboutModal.vue';
import { useInstanceRegistryStore } from '@n8n/frontend-module-instance-registry';
import NodeView from './NodeView.vue';
import {
	AGENT_NODE_TYPE,
	GOOGLE_GMAIL_NODE_TYPE,
	NODE_CREATOR_OPEN_SOURCES,
	NO_OP_NODE_TYPE,
	SET_NODE_TYPE,
	SPLIT_IN_BATCHES_NODE_TYPE,
	STICKY_NODE_TYPE,
} from '../constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { WorkflowIdKey, WorkflowDocumentStoreKey } from '../constants/injectionKeys';
import { computed, defineComponent, nextTick, shallowRef } from 'vue';
import { nodeViewEventBus } from '@/app/event-bus';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project, ProjectSharingData } from '@/features/collaboration/projects/projects.types';
import { useHistoryStore } from '@/app/stores/history.store';
import {
	AddConnectionCommand,
	AddNodeCommand,
	AddNodeGroupCommand,
	BulkCommand,
	historyBus,
} from '@/app/models/history';
import type { RevertChangeNodeVersionPayload } from '@/app/models/history';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { useCanvasStore } from '@/app/stores/canvas.store';
import { useNpsSurveyStore } from '@/app/stores/npsSurvey.store';
import { useUIStore } from '@/app/stores/ui.store';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import { DEFAULT_NODE_SIZE, snapPositionToGrid } from '@/app/utils/nodeViewUtils';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import type { EngineCompatibilityReason } from '@n8n/frontend-module-engine-v2';
import { mockEngineV2Compatibility } from '@n8n/frontend-module-engine-v2/__tests__/mocks';
import { shouldIgnoreCanvasShortcut } from '@/features/workflows/canvas/canvas.utils';
import { usePostHog } from '@/app/stores/posthog.store';
import { lazyModalLoaders, type LazyModalKey } from '@/app/modals/lazyModals';
import {
	DUPLICATE_MODAL_KEY,
	NPS_SURVEY_MODAL_KEY,
	TIME,
	WORKFLOW_PUBLISH_MODAL_KEY,
	WORKFLOW_SETTINGS_MODAL_KEY,
	WORKFLOW_SHARE_MODAL_KEY,
} from '@/app/constants';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';

vi.mock('@n8n/rest-api-client/api/npsSurvey');

const mockMcpJsonNudgeGate = vi.hoisted(() => vi.fn());
// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
const mockGroupTelemetry = vi.hoisted(() => ({
	trackGrouped: vi.fn(),
	trackInitialEmptyGroupConnection: vi.fn(),
	trackUngrouped: vi.fn(),
	trackCollapsed: vi.fn(),
	trackExpanded: vi.fn(),
}));

// Spies replace the modal loaders, so a canvas prefetch loads no modal code.
vi.mock('@/app/modals/lazyModals', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/app/modals/lazyModals')>();
	const loaders = Object.fromEntries(
		Object.keys(actual.lazyModalLoaders).map((key) => [key, vi.fn(async () => ({}))]),
	);
	return { ...actual, lazyModalLoaders: loaders };
});

vi.mock('@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger', () => ({
	useMcpJsonNudgeTrigger: () => ({ gate: mockMcpJsonNudgeGate }),
}));

// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
vi.mock('@/features/workflows/canvas/composables/useCanvasNodeGroupTelemetry', () => ({
	useCanvasNodeGroupTelemetry: () => mockGroupTelemetry,
}));

const routerMock = vi.hoisted(() => ({
	push: vi.fn(),
	replace: vi.fn(),
	resolve: vi.fn().mockReturnValue({ href: '' }),
}));

const routeMock = vi.hoisted(() => ({
	name: undefined as string | undefined,
	params: {},
	query: {} as Record<string, string>,
	// The NDV subtree that the canvas slot renders reads `route.meta`, so the
	// mock has to carry it — a missing `meta` throws while Vue renders.
	meta: {} as Record<string, unknown>,
}));

// Experiment cleanup (158_build_manually_by_default)
const buildManuallyStore = vi.hoisted(() => ({ isComposerVariant: false }));
vi.mock('@/experiments/buildManuallyByDefault/stores/buildManuallyByDefault.store', () => ({
	useBuildManuallyByDefaultStore: () => buildManuallyStore,
}));
// EOF Experiment cleanup

vi.mock('vue-router', () => ({
	useRouter: () => routerMock,
	useRoute: () => routeMock,
	RouterLink: {
		template: '<a><slot /></a>',
	},
	onBeforeRouteLeave: vi.fn(),
}));

const mockRunEntireWorkflow = vi.hoisted(() => vi.fn());
const mockShowMessage = vi.hoisted(() => vi.fn());

// Only the entry point the canvas shortcut reaches is replaced; the rest of
// the composable stays real so the view still wires itself up.
vi.mock('@/app/composables/useRunWorkflow', async (importOriginal) => {
	const original = await importOriginal<typeof import('@/app/composables/useRunWorkflow')>();
	return {
		...original,
		useRunWorkflow: (...args: Parameters<typeof original.useRunWorkflow>) => ({
			...original.useRunWorkflow(...args),
			runEntireWorkflow: mockRunEntireWorkflow,
		}),
	};
});

vi.mock('@n8n/composables/useToast', async (importOriginal) => {
	const original = await importOriginal<typeof import('@n8n/composables/useToast')>();
	return {
		...original,
		useToast: () => ({ ...original.useToast(), showMessage: mockShowMessage }),
	};
});

// Route actions open the NDV. The real NDV needs `route.meta` and `<dialog>`
// APIs that this mock and jsdom lack; these tests only assert canvas state.
vi.mock('@/features/ndv/shared/views/NodeDetailsView.vue', () => ({
	__esModule: true,
	default: { name: 'NodeDetailsView', render: () => null },
}));

describe('NodeView', () => {
	const renderAboutModal = createComponentRenderer(AboutModal);
	const loopReplacementBatch: AddedNodesAndConnections = {
		nodes: [
			{ type: SPLIT_IN_BATCHES_NODE_TYPE, name: 'Loop Over Items' },
			{
				type: NO_OP_NODE_TYPE,
				name: 'Replace Me',
				isAutoAdd: true,
				placeholder: true,
			},
		],
		connections: [
			{ from: { nodeIndex: 0, outputIndex: 1 }, to: { nodeIndex: 1 } },
			{ from: { nodeIndex: 1 }, to: { nodeIndex: 0 } },
		],
	};

	let workflowsStore: ReturnType<typeof useWorkflowsStore>;
	let workflowDocumentStore: ReturnType<typeof useWorkflowDocumentStore>;
	let ensureNodesAreVisible: ReturnType<typeof vi.fn>;
	let workflowExecutionState: ReturnType<typeof useWorkflowExecutionStateStore>;
	// Node ids the WorkflowCanvas stub emits with `copy:nodes` when its copy button is clicked.
	let copyNodeIds: string[] = [];

	beforeEach(() => {
		copyNodeIds = [];
		setActivePinia(createPinia());
		vi.clearAllMocks();
		vi.spyOn(usePostHog(), 'isFeatureEnabled').mockReturnValue(true);
		vi.stubGlobal('localStorage', {
			getItem: vi.fn().mockReturnValue(null),
		});
		routeMock.name = undefined;
		routeMock.params = {};
		routeMock.query = {};
		routeMock.meta = {};
		ensureNodesAreVisible = vi.fn();
		workflowsStore = useWorkflowsStore();
		workflowsStore.setWorkflowId('w0');
		workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId('w0'));
		workflowExecutionState = useWorkflowExecutionStateStore(createWorkflowDocumentId('w0'));
	});

	function renderNodeView() {
		const workflowDocStore = useWorkflowDocumentStore(
			createWorkflowDocumentId(workflowDocumentStore.workflowId),
		);

		return renderComponent(NodeView, {
			global: {
				provide: {
					[WorkflowIdKey as symbol]: computed(() => workflowDocumentStore.workflowId),
					[WorkflowDocumentStoreKey as symbol]: shallowRef(workflowDocStore),
				},
				stubs: {
					// Component stubs avoid loading async subtrees that can outlive the test environment.
					LazyNodeCreation: defineComponent({
						emits: ['addEmptyGroup', 'addNodes', 'toggleNodeCreator', 'close'],
						setup(_, { emit }) {
							return {
								addLoopReplacement: () => emit('addNodes', loopReplacementBatch),
							};
						},
						template: `<>
							<button
								data-test-id="node-creation-stub-add-empty-group"
								@click="$emit('addEmptyGroup', false)"
							/>
							<button
								data-test-id="node-creation-stub-add-empty-groups"
								@click="$emit('addEmptyGroup', false); $emit('addEmptyGroup', false)"
							/>
							<button
								data-test-id="node-creation-stub-add-loop-replacement"
								@click="addLoopReplacement"
							/>
							<button
								data-test-id="node-creation-stub-add-node"
								@click="$emit('addNodes', { nodes: [{ type: '${SET_NODE_TYPE}', name: 'Added' }], connections: [] }); $emit('toggleNodeCreator', { createNodeActive: false, hasAddedNodes: true }); $emit('close')"
							/>
							<div data-test-id="node-creation-stub-above-toolbar">
								<slot name="above-toolbar" />
							</div>
						</>`,
					}),
					LazySetupWorkflowCredentialsButton: { render: () => null },
					LazyEmptyCanvasComposer: {
						template: '<div data-test-id="empty-canvas-composer-stub" />',
					},
					FocusSidebar: defineComponent({
						props: { selectedNodes: { type: Array<{ id: string }>, default: () => [] } },
						template: `<div data-test-id="focus-sidebar-stub">{{ selectedNodes.map((node) => node.id).join(',') }}</div>`,
					}),
					WorkflowCanvas: defineComponent({
						emits: [
							'copy:nodes',
							'replace:node',
							'viewport:change',
							'run:workflow',
							'cursor:position',
							'create:sticky',
							'update:selected-nodes',
						],
						setup(_, { emit, expose }) {
							const canvasStore = useCanvasStore();
							expose({ ensureNodesAreVisible });
							return {
								copyNodeIds,
								replaceFirstNode: () => {
									const nodeId = workflowDocStore.allNodes[0]?.id;
									if (nodeId) emit('replace:node', nodeId);
								},
								selectFirstGroup: () => {
									const groupId = workflowDocStore.allGroups[0]?.id;
									if (groupId) canvasStore.setSelectedGroupId(groupId);
								},
							};
						},
						template: `<div>
							<button data-test-id="canvas-stub-copy" @click="$emit('copy:nodes', copyNodeIds)" />
							<button data-test-id="canvas-stub-paste" @click="$emit('paste:clipboard')" />
							<button data-test-id="canvas-stub-replace-first" @click="replaceFirstNode" />
							<button data-test-id="canvas-stub-select-first-group" @click="selectFirstGroup" />
							<button
								data-test-id="canvas-stub-select-nodes"
								@click="$emit('update:selected-nodes', [{ id: 'n0' }, { id: 'n1' }])"
							/>
							<button
								data-test-id="canvas-stub-set-viewport"
								@click="$emit('viewport:change', { x: 0, y: 0, zoom: 1 }, { width: 1000, height: 1000 })"
							/>
							<button
								data-test-id="canvas-stub-run-workflow"
								@click="$emit('run:workflow')"
							/>
							<button
								data-test-id="canvas-stub-add-sticky-at-click"
								@click="$emit('cursor:position', { x: 48, y: 48 }); $emit('create:sticky', { x: 320, y: 160 })"
							/>
							<slot />
						</div>`,
					}),
				},
			},
		});
	}

	it('gives the selection of its canvas to its own focus sidebar', async () => {
		routeMock.meta = { nodeView: true };
		useWorkflowsListStore().addWorkflow(
			createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
		);
		const { findByTestId } = renderNodeView();

		const focusSidebar = await findByTestId('focus-sidebar-stub');
		expect(focusSidebar).toHaveTextContent(/^$/);

		await userEvent.click(await findByTestId('canvas-stub-select-nodes'));

		await waitFor(() => expect(focusSidebar).toHaveTextContent('n0,n1'));
	});

	describe('Node group creation and output-plus behavior', () => {
		function addReplacementNodeTypes() {
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: NO_OP_NODE_TYPE,
					displayName: 'No Operation, do nothing',
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					properties: [
						{
							displayName: 'Empty Group Anchor',
							name: 'emptyGroupAnchor',
							type: 'hidden',
							default: false,
							validateType: undefined,
						},
					],
				}),
				mockNodeTypeDescription({
					name: SPLIT_IN_BATCHES_NODE_TYPE,
					displayName: 'Loop Over Items',
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main, NodeConnectionTypes.Main],
				}),
			]);
		}
		it('creates a marked NoOp and its group as one undoable action', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: NO_OP_NODE_TYPE,
					displayName: 'No Operation, do nothing',
					properties: [
						{
							displayName: 'Empty Group Anchor',
							name: 'emptyGroupAnchor',
							type: 'hidden',
							default: false,
							validateType: undefined,
						},
					],
				}),
			]);
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('node-creation-stub-add-empty-group'));

			await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(1));
			const anchor = workflowDocumentStore.allNodes[0];
			expect(anchor).toMatchObject({
				type: NO_OP_NODE_TYPE,
				name: 'No Operation, do nothing',
				parameters: { emptyGroupAnchor: true },
				placeholder: true,
			});
			expect(workflowDocumentStore.allGroups[0]).toMatchObject({
				name: 'Group 1',
				nodeIds: [anchor.id],
			});
			// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
			expect(mockGroupTelemetry.trackGrouped).toHaveBeenCalledWith(
				workflowDocumentStore.allGroups[0],
				'node-creator',
				'',
			);
			expect(mockGroupTelemetry.trackInitialEmptyGroupConnection).toHaveBeenCalledWith(
				workflowDocumentStore.allGroups[0],
			);

			const historyStore = useHistoryStore();
			expect(historyStore.undoStack).toHaveLength(1);
			const undoable = historyStore.undoStack[0];
			expect(undoable).toBeInstanceOf(BulkCommand);
			if (!(undoable instanceof BulkCommand)) throw new Error('Expected a bulk history action');
			expect(undoable.commands).toHaveLength(2);
			expect(undoable.commands[0]).toBeInstanceOf(AddNodeCommand);
			expect(undoable.commands[1]).toBeInstanceOf(AddNodeGroupCommand);
		});

		it('does not create an empty group when the feature is disabled', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: NO_OP_NODE_TYPE,
					displayName: 'No Operation, do nothing',
					properties: [
						{
							displayName: 'Empty Group Anchor',
							name: 'emptyGroupAnchor',
							type: 'hidden',
							default: false,
							validateType: undefined,
						},
					],
				}),
			]);
			vi.spyOn(usePostHog(), 'isFeatureEnabled').mockReturnValue(false);

			const { findByTestId } = renderNodeView();
			await userEvent.click(await findByTestId('node-creation-stub-add-empty-group'));
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(workflowDocumentStore.allGroups).toHaveLength(0);
			expect(workflowDocumentStore.allNodes).toHaveLength(0);
			expect(mockGroupTelemetry.trackGrouped).not.toHaveBeenCalled();
			expect(mockGroupTelemetry.trackInitialEmptyGroupConnection).not.toHaveBeenCalled();
		});

		it('ignores overlapping empty-group creation requests', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: NO_OP_NODE_TYPE,
					displayName: 'No Operation, do nothing',
					properties: [
						{
							displayName: 'Empty Group Anchor',
							name: 'emptyGroupAnchor',
							type: 'hidden',
							default: false,
							validateType: undefined,
						},
					],
				}),
			]);
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('node-creation-stub-add-empty-groups'));

			await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(1));
			expect(workflowDocumentStore.allNodes).toHaveLength(1);
			expect(useHistoryStore().undoStack).toHaveLength(1);
		});

		it('centers the first empty group and collision-adjusts later groups', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: NO_OP_NODE_TYPE,
					displayName: 'No Operation, do nothing',
					properties: [],
				}),
			]);
			const { findByTestId } = renderNodeView();
			await userEvent.click(await findByTestId('canvas-stub-set-viewport'));
			const addEmptyGroup = await findByTestId('node-creation-stub-add-empty-group');

			await userEvent.click(addEmptyGroup);
			await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(1));
			const firstPosition = workflowDocumentStore.allNodes[0].position;
			expect(firstPosition).toEqual(
				snapPositionToGrid([500 - DEFAULT_NODE_SIZE[0] / 2, 500 - DEFAULT_NODE_SIZE[1] / 2]),
			);

			await userEvent.click(addEmptyGroup);
			await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(2));

			expect(workflowDocumentStore.allNodes[1].position).not.toEqual(firstPosition);
		});

		it('connects a new empty group to the selected empty group', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: NO_OP_NODE_TYPE,
					displayName: 'No Operation, do nothing',
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					properties: [
						{
							displayName: 'Empty Group Anchor',
							name: 'emptyGroupAnchor',
							type: 'hidden',
							default: false,
							validateType: undefined,
						},
					],
				}),
			]);
			const { findByTestId } = renderNodeView();
			await userEvent.click(await findByTestId('canvas-stub-set-viewport'));
			const addEmptyGroup = await findByTestId('node-creation-stub-add-empty-group');

			await userEvent.click(addEmptyGroup);
			await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(1));
			const firstAnchor = workflowDocumentStore.allNodes[0];
			expect(isEmptyGroupAnchor(firstAnchor)).toBe(true);
			expect(workflowDocumentStore.allGroups[0].nodeIds).toEqual([firstAnchor.id]);
			await userEvent.click(await findByTestId('canvas-stub-select-first-group'));

			await userEvent.click(addEmptyGroup);
			await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(2));
			const secondGroup = workflowDocumentStore.allGroups[1];
			const secondAnchor = workflowDocumentStore.allNodes[1];

			expect(secondGroup.nodeIds).toEqual([secondAnchor.id]);
			expect(secondAnchor.position[0]).toBeGreaterThan(firstAnchor.position[0]);
			expect(workflowDocumentStore.connectionsBySourceNode).toMatchObject({
				[firstAnchor.name]: {
					[NodeConnectionTypes.Main]: [
						[{ node: secondAnchor.name, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
			});

			const historyStore = useHistoryStore();
			expect(historyStore.undoStack).toHaveLength(2);
			const secondGroupAction = historyStore.undoStack[1];
			expect(secondGroupAction).toBeInstanceOf(BulkCommand);
			if (!(secondGroupAction instanceof BulkCommand)) {
				throw new Error('Expected a bulk history action');
			}
			expect(secondGroupAction.commands).toEqual([
				expect.any(AddNodeCommand),
				expect.any(AddConnectionCommand),
				expect.any(AddNodeGroupCommand),
			]);
		});

		it("keeps a node added through a regular group's output plus outside the group", async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: SET_NODE_TYPE,
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
				}),
			]);
			const { findByTestId } = renderNodeView();
			const source = createTestNode({
				id: 'source',
				name: 'Source',
				type: SET_NODE_TYPE,
				position: [0, 0],
			});
			workflowDocumentStore.addNode(source);
			const group = workflowDocumentStore.createGroup([source.id], 'Group 1');

			useNodeCreatorStore().openNodeCreatorForConnectingNode({
				workflowId: workflowDocumentStore.workflowId,
				connection: {
					source: source.id,
					sourceHandle: `outputs/${NodeConnectionTypes.Main}/0`,
				},
				eventSource: NODE_CREATOR_OPEN_SOURCES.PLUS_ENDPOINT,
			});
			await userEvent.click(await findByTestId('node-creation-stub-add-node'));

			await waitFor(() => expect(workflowDocumentStore.allNodes).toHaveLength(2));
			const addedNode = workflowDocumentStore.allNodes.find(({ id }) => id !== source.id);
			expect(addedNode).toBeDefined();
			expect(workflowDocumentStore.getGroupById(group.id)?.nodeIds).toEqual([source.id]);
			expect(workflowDocumentStore.connectionsBySourceNode).toMatchObject({
				[source.name]: {
					[NodeConnectionTypes.Main]: [
						[{ node: addedNode?.name, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
			});
		});

		it("keeps a node inserted from a regular group's outgoing edge outside the group", async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: SET_NODE_TYPE,
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
				}),
			]);
			const { findByTestId } = renderNodeView();
			const source = createTestNode({
				id: 'source',
				name: 'Source',
				type: SET_NODE_TYPE,
				position: [0, 0],
			});
			const target = createTestNode({
				id: 'target',
				name: 'Target',
				type: SET_NODE_TYPE,
				position: [500, 0],
			});
			workflowDocumentStore.setNodes([source, target]);
			workflowDocumentStore.setConnections({
				[source.name]: {
					[NodeConnectionTypes.Main]: [
						[{ node: target.name, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
			});
			workflowDocumentStore.setNodeGroups([
				{ id: 'loaded-group', name: 'Loaded group', nodeIds: [source.id] },
			]);

			useNodeCreatorStore().openNodeCreatorForConnectingNode({
				workflowId: workflowDocumentStore.workflowId,
				connection: {
					source: source.id,
					sourceHandle: `outputs/${NodeConnectionTypes.Main}/0`,
					target: target.id,
					targetHandle: `inputs/${NodeConnectionTypes.Main}/0`,
				},
				eventSource: NODE_CREATOR_OPEN_SOURCES.NODE_CONNECTION_ACTION,
			});
			await userEvent.click(await findByTestId('node-creation-stub-add-node'));

			await waitFor(() => expect(workflowDocumentStore.getNodeByName('Added')).toBeDefined());
			const addedNode = workflowDocumentStore.getNodeByName('Added');
			expect(addedNode).toBeDefined();
			expect(workflowDocumentStore.getGroupById('loaded-group')?.nodeIds).toEqual([source.id]);
			expect(workflowDocumentStore.connectionsBySourceNode).toMatchObject({
				[source.name]: {
					[NodeConnectionTypes.Main]: [
						[{ node: addedNode?.name, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
				[addedNode?.name ?? '']: {
					[NodeConnectionTypes.Main]: [
						[{ node: target.name, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
			});
		});

		it.each([
			['plus endpoint', NODE_CREATOR_OPEN_SOURCES.PLUS_ENDPOINT],
			['connection action', NODE_CREATOR_OPEN_SOURCES.NODE_CONNECTION_ACTION],
			['connection drop', NODE_CREATOR_OPEN_SOURCES.NODE_CONNECTION_DROP],
		] as const)(
			'replaces the empty-group anchor from %s and restores it with undo',
			async (_, eventSource) => {
				routeMock.meta = { nodeView: true };
				useWorkflowsListStore().addWorkflow(
					createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
				);
				useNodeTypesStore().setNodeTypes([
					mockNodeTypeDescription({
						name: NO_OP_NODE_TYPE,
						displayName: 'No Operation, do nothing',
						inputs: [NodeConnectionTypes.Main],
						outputs: [NodeConnectionTypes.Main],
						properties: [
							{
								displayName: 'Empty Group Anchor',
								name: 'emptyGroupAnchor',
								type: 'hidden',
								default: false,
								validateType: undefined,
							},
						],
					}),
					mockNodeTypeDescription({
						name: SET_NODE_TYPE,
						inputs: [NodeConnectionTypes.Main],
						outputs: [NodeConnectionTypes.Main],
					}),
				]);
				const { findByTestId } = renderNodeView();

				await userEvent.click(await findByTestId('node-creation-stub-add-empty-group'));
				await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(1));
				const group = workflowDocumentStore.allGroups[0];
				const anchor = workflowDocumentStore.allNodes[0];

				useNodeCreatorStore().openNodeCreatorForConnectingNode({
					workflowId: workflowDocumentStore.workflowId,
					connection: {
						source: anchor.id,
						sourceHandle: `outputs/${NodeConnectionTypes.Main}/0`,
					},
					eventSource,
				});
				await userEvent.click(await findByTestId('node-creation-stub-add-node'));

				await waitFor(() => expect(workflowDocumentStore.allNodes[0]?.id).not.toBe(anchor.id));
				expect(workflowDocumentStore.allNodes).toHaveLength(1);
				const addedNode = workflowDocumentStore.allNodes[0];
				expect(addedNode.id).not.toBe(anchor.id);
				expect(isEmptyGroupAnchor(addedNode)).toBe(false);
				expect(workflowDocumentStore.getGroupById(group.id)?.nodeIds).toEqual([addedNode.id]);

				const historyStore = useHistoryStore();
				expect(historyStore.undoStack).toHaveLength(2);
				const transition = historyStore.undoStack[1];
				expect(transition).toBeInstanceOf(BulkCommand);
				if (!(transition instanceof BulkCommand)) throw new Error('Expected a bulk history action');

				const redoCommands = [];
				for (let index = transition.commands.length - 1; index >= 0; index--) {
					const command = transition.commands[index];
					await command.revert();
					redoCommands.push(command.getReverseCommand(Date.now()));
				}

				await waitFor(() => expect(workflowDocumentStore.allNodes).toEqual([anchor]));
				expect(workflowDocumentStore.getGroupById(group.id)?.nodeIds).toEqual([anchor.id]);

				for (let index = redoCommands.length - 1; index >= 0; index--) {
					await redoCommands[index].revert();
				}

				await waitFor(() => expect(workflowDocumentStore.allNodes).toEqual([addedNode]));
				expect(workflowDocumentStore.getGroupById(group.id)?.nodeIds).toEqual([addedNode.id]);
			},
		);

		it('replaces the empty-group anchor with the selected batch and restores it on undo', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			addReplacementNodeTypes();
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('node-creation-stub-add-empty-group'));
			await waitFor(() => expect(workflowDocumentStore.allGroups).toHaveLength(1));
			const anchorId = workflowDocumentStore.allNodes[0].id;

			await userEvent.click(await findByTestId('canvas-stub-replace-first'));
			await userEvent.click(await findByTestId('node-creation-stub-add-loop-replacement'));

			await waitFor(() => expect(workflowDocumentStore.allNodes).toHaveLength(2));
			expect(workflowDocumentStore.getNodeById(anchorId)).toBeUndefined();
			expect(workflowDocumentStore.allGroups[0].nodeIds).toEqual(
				workflowDocumentStore.allNodes.map((node) => node.id),
			);
			expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual([
				'Loop Over Items',
				'Replace Me',
			]);

			const historyStore = useHistoryStore();
			expect(historyStore.undoStack).toHaveLength(2);
			const replacementUndo = historyStore.popUndoableToUndo();
			expect(replacementUndo).toBeInstanceOf(BulkCommand);
			if (!(replacementUndo instanceof BulkCommand)) {
				throw new Error('Expected a bulk history action');
			}

			historyStore.bulkInProgress = true;
			for (let index = replacementUndo.commands.length - 1; index >= 0; index--) {
				await replacementUndo.commands[index].revert();
			}
			await nextTick();
			historyStore.bulkInProgress = false;

			await waitFor(() => expect(workflowDocumentStore.allNodes).toHaveLength(1));
			expect(workflowDocumentStore.allNodes[0].id).toBe(anchorId);
			expect(workflowDocumentStore.allGroups[0].nodeIds).toEqual([anchorId]);
		});

		it('keeps internal replacement-batch connections when replacing a node in a regular group', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			addReplacementNodeTypes();
			const source = createTestNode({
				id: 'source',
				name: 'Source',
				type: SPLIT_IN_BATCHES_NODE_TYPE,
				position: [0, 0],
			});
			const target = createTestNode({
				id: 'target',
				name: 'Target',
				type: SPLIT_IN_BATCHES_NODE_TYPE,
				position: [300, 0],
			});
			const next = createTestNode({
				id: 'next',
				name: 'Next',
				type: SPLIT_IN_BATCHES_NODE_TYPE,
				position: [600, 0],
			});
			workflowDocumentStore.setNodes([source, target, next]);
			workflowDocumentStore.setConnections({
				Source: {
					main: [[{ node: 'Target', type: 'main', index: 0 }]],
				},
				Target: {
					main: [[{ node: 'Next', type: 'main', index: 0 }]],
				},
			});
			const group = workflowDocumentStore.createGroup([source.id, target.id, next.id], 'Group 1');
			const operationOrder: string[] = [];
			const addConnectionToDocument =
				workflowDocumentStore.addConnection.bind(workflowDocumentStore);
			const addConnection = vi.spyOn(workflowDocumentStore, 'addConnection');
			addConnection.mockImplementation((args) => {
				const [from, to] = args.connection;
				operationOrder.push(`${from?.node}->${to?.node}`);
				return addConnectionToDocument(args);
			});
			const replaceNodeInGroupInDocument =
				workflowDocumentStore.replaceNodeInGroup.bind(workflowDocumentStore);
			const replaceNodeInGroup = vi.spyOn(workflowDocumentStore, 'replaceNodeInGroup');
			replaceNodeInGroup.mockImplementation((groupId, previousNodeId, newNodeId) => {
				operationOrder.push('replace-node-in-group');
				return replaceNodeInGroupInDocument(groupId, previousNodeId, newNodeId);
			});
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-replace-first'));
			await userEvent.click(await findByTestId('node-creation-stub-add-loop-replacement'));

			await waitFor(() => expect(workflowDocumentStore.allNodes).toHaveLength(4));
			const loop = workflowDocumentStore.allNodes.find((node) => node.name === 'Loop Over Items');
			const helper = workflowDocumentStore.allNodes.find((node) => node.name === 'Replace Me');
			expect(loop).toBeDefined();
			expect(helper).toBeDefined();
			const groupNodeIds = workflowDocumentStore.getGroupById(group.id)?.nodeIds ?? [];
			expect(groupNodeIds).toHaveLength(4);
			expect(new Set(groupNodeIds)).toEqual(new Set([loop?.id, helper?.id, target.id, next.id]));
			const internalConnectionIndex = operationOrder.findIndex(
				(entry) => entry.includes('Loop Over Items') && entry.includes('Replace Me'),
			);
			expect(internalConnectionIndex, JSON.stringify(operationOrder)).toBeLessThan(
				operationOrder.indexOf('replace-node-in-group'),
			);
			expect(workflowDocumentStore.connectionsBySourceNode).toMatchObject({
				'Loop Over Items': {
					main: expect.arrayContaining([
						[{ node: 'Target', type: 'main', index: 0 }],
						[{ node: 'Replace Me', type: 'main', index: 0 }],
					]),
				},
				'Replace Me': {
					main: expect.arrayContaining([[{ node: 'Loop Over Items', type: 'main', index: 0 }]]),
				},
			});
		});
	});

	it('keeps edits to an Agent when undoing and redoing its addition after a Manual Trigger', async () => {
		const trigger = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'Manual Trigger' });
		useNodeTypesStore().setNodeTypes([
			mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE }),
			mockNodeTypeDescription({
				name: AGENT_NODE_TYPE,
				version: 3.1,
				properties: [
					createTestNodeProperties({
						name: 'promptType',
						default: 'auto',
						validateType: undefined,
					}),
					createTestNodeProperties({ name: 'text', validateType: undefined }),
					createTestNodeProperties({
						name: 'hasOutputParser',
						type: 'boolean',
						default: false,
						validateType: undefined,
					}),
				],
			}),
		]);
		workflowDocumentStore.setNodes([trigger]);
		renderNodeView();
		let history!: ReturnType<typeof useHistoryHelper>;
		let canvas!: ReturnType<typeof useCanvasOperations>;
		renderComponent(
			defineComponent({
				setup() {
					history = useHistoryHelper(useRoute(), shallowRef(workflowDocumentStore.documentId));
					canvas = useCanvasOperations();
					return () => null;
				},
			}),
		);

		useUIStore().lastInteractedWithNodeId = trigger.id;
		await canvas.addNodesAndConnections([{ type: AGENT_NODE_TYPE, name: 'Agent' }], [], {});
		expect(workflowDocumentStore.getNodeByName('Agent')?.parameters.promptType).toBe('define');
		const edits = { promptType: 'define', text: 'Summarize the input', hasOutputParser: true };
		workflowDocumentStore.setNodeParameters({ name: 'Agent', value: edits });

		await history.undo();
		expect(workflowDocumentStore.allNodes).toEqual([trigger]);
		await history.redo();
		expect(workflowDocumentStore.getParentNodes('Agent')).toEqual([trigger.name]);
		expect(workflowDocumentStore.getNodeByName('Agent')?.parameters).toEqual(edits);
	});

	describe('Trigger node selection', () => {
		const n0 = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'n0' });
		const n1 = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'n1' });
		const n2 = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'n2' });

		beforeEach(() => {
			workflowDocumentStore.setNodes([n0, n1]);

			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.setNodeTypes([
				mockNodeTypeDescription({
					name: MANUAL_TRIGGER_NODE_TYPE,
					group: ['trigger'],
				}),
			]);
		});

		it('should select newly added trigger node automatically', async () => {
			renderNodeView();
			await waitFor(() => expect(workflowExecutionState.selectedTriggerNodeName).toBe('n0'));
			workflowDocumentStore.addNode(n2);
			await waitFor(() => expect(workflowExecutionState.selectedTriggerNodeName).toBe('n2'));
		});

		it('should re-select a trigger when selected trigger gets disabled or removed', async () => {
			renderNodeView();
			await waitFor(() => expect(workflowExecutionState.selectedTriggerNodeName).toBe('n0'));
			useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowDocumentStore.workflowId),
			).removeNode(n0);
			await waitFor(() => expect(workflowExecutionState.selectedTriggerNodeName).toBe('n1'));
			useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowDocumentStore.workflowId),
			).setNodeValue({
				name: 'n1',
				key: 'disabled',
				value: true,
			});
			await waitFor(() => expect(workflowExecutionState.selectedTriggerNodeName).toBe(undefined));
		});
	});

	describe('Evaluation trigger route action', () => {
		beforeEach(() => {
			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.setNodeTypes([
				mockNodeTypeDescription({
					name: EVALUATION_TRIGGER_NODE_TYPE,
					group: ['trigger'],
				}),
			]);
		});

		it('should add the evaluation trigger node and show it on the canvas', async () => {
			routeMock.query = { action: 'addEvaluationTrigger' };

			renderNodeView();

			await waitFor(() => {
				const evaluationTrigger = workflowDocumentStore.allNodes.find(
					(node) => node.type === EVALUATION_TRIGGER_NODE_TYPE,
				);

				expect(evaluationTrigger).toBeDefined();
				expect(ensureNodesAreVisible).toHaveBeenCalledWith([evaluationTrigger?.id]);
			});

			expect(routerMock.replace).toHaveBeenCalledWith({
				query: { action: undefined },
			});
		});

		it('should open the existing evaluation trigger instead of adding another one', async () => {
			const existingEvaluationTrigger = createTestNode({
				type: EVALUATION_TRIGGER_NODE_TYPE,
				name: 'Evaluation',
			});
			workflowDocumentStore.setNodes([existingEvaluationTrigger]);
			routeMock.query = { action: 'addEvaluationTrigger' };

			renderNodeView();

			await waitFor(() => {
				expect(ensureNodesAreVisible).toHaveBeenCalledWith([existingEvaluationTrigger.id]);
			});

			expect(
				workflowDocumentStore.allNodes.filter((node) => node.type === EVALUATION_TRIGGER_NODE_TYPE),
			).toHaveLength(1);
		});
	});

	describe('Protected instance', () => {
		beforeEach(() => {
			workflowDocumentStore.setNodes([
				createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'n0' }),
			]);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: MANUAL_TRIGGER_NODE_TYPE,
					group: ['trigger'],
				}),
			]);
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({
					id: 'w0',
					scopes: ['workflow:execute', 'workflow:read'],
				}),
			);
		});

		it('hides the execute workflow button when the instance is read-only', async () => {
			useSourceControlStore().preferences.branchReadOnly = true;

			const { queryByTestId, findByText } = renderNodeView();

			await findByText(
				"This workflow can't be edited or run manually because it's on a protected instance",
			);
			expect(queryByTestId('execute-workflow-button')).not.toBeInTheDocument();
		});

		it('shows the execute workflow button when the instance is writable', async () => {
			useSourceControlStore().preferences.branchReadOnly = false;

			const { findByTestId } = renderNodeView();

			expect(await findByTestId('execute-workflow-button')).toBeInTheDocument();
		});

		it('hides the execute workflow button in an executable preview when the instance is read-only', async () => {
			routeMock.name = VIEWS.DEMO;
			routeMock.query = { canExecute: 'true' };
			useSourceControlStore().preferences.branchReadOnly = true;

			const { queryByTestId, findByText } = renderNodeView();

			await findByText(
				"This workflow can't be edited or run manually because it's on a protected instance",
			);
			expect(queryByTestId('execute-workflow-button')).not.toBeInTheDocument();
		});

		it('shows the execute workflow button in an executable preview when the instance is writable', async () => {
			routeMock.name = VIEWS.DEMO;
			routeMock.query = { canExecute: 'true' };
			useSourceControlStore().preferences.branchReadOnly = false;

			const { findByTestId } = renderNodeView();

			expect(await findByTestId('execute-workflow-button')).toBeInTheDocument();
		});
	});

	it('hides the execute workflow button when the only trigger is disabled', async () => {
		const trigger = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'n0' });
		workflowDocumentStore.setNodes([trigger]);
		useNodeTypesStore().setNodeTypes([
			mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE, group: ['trigger'] }),
		]);
		useWorkflowsListStore().addWorkflow(
			createTestWorkflow({ id: 'w0', scopes: ['workflow:execute', 'workflow:read'] }),
		);
		const { findByTestId, queryByTestId } = renderNodeView();
		expect(await findByTestId('execute-workflow-button')).toBeInTheDocument();

		workflowDocumentStore.setNodes([{ ...trigger, disabled: true }]);

		await waitFor(() => expect(queryByTestId('execute-workflow-button')).not.toBeInTheDocument());
	});

	describe('Replace node from outside the canvas', () => {
		const trigger = createTestNode({ id: 'trigger-1', type: MANUAL_TRIGGER_NODE_TYPE, name: 'n0' });

		beforeEach(() => {
			workflowDocumentStore.setNodes([trigger]);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE, group: ['trigger'] }),
			]);
		});

		it('opens the replace flow on an editable canvas', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			const { findByTestId } = renderNodeView();
			await findByTestId('canvas-stub-replace-first');

			nodeViewEventBus.emit('replaceNode', trigger.id);

			await waitFor(() => expect(useNodeCreatorStore().openingContext).toBe('replacement'));
			expect(useNodeCreatorStore().isReplacingFromSetupPanel).toBe(true);
		});

		it('ignores the request on a read-only canvas', async () => {
			routeMock.name = VIEWS.DEMO;
			const { findByTestId } = renderNodeView();
			await findByTestId('canvas-stub-replace-first');

			nodeViewEventBus.emit('replaceNode', trigger.id);

			expect(useNodeCreatorStore().openingContext).toBeNull();
		});
	});

	describe('Revert of a node version change', () => {
		const payload = (): RevertChangeNodeVersionPayload => ({
			nodeId: 'set-1',
			restoreTo: { name: 'Set', typeVersion: 1, parameters: { mode: 'manual' } },
			fromVersion: 2,
			connections: [],
			onBeforeRevert: vi.fn(),
			onStale: vi.fn(),
		});

		beforeEach(() => {
			workflowDocumentStore.setNodes([
				createTestNode({
					id: 'set-1',
					type: SET_NODE_TYPE,
					name: 'Set',
					typeVersion: 2,
					parameters: { mode: 'raw' },
				}),
			]);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({ name: SET_NODE_TYPE, version: [1, 2] }),
			]);
		});

		it('reverts the node inside the emit on an editable canvas', async () => {
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			const { findByTestId } = renderNodeView();
			await findByTestId('canvas-stub-replace-first');
			expect(workflowDocumentStore.getNodeById('set-1')?.typeVersion).toBe(2);
			const revert = payload();
			// The store mutates the node in place, so keep what the handler receives.
			const onBeforeRevert = vi.fn((live: RevertChangeNodeVersionPayload['restoreTo']) => ({
				typeVersion: live.typeVersion,
				parameters: { ...live.parameters },
			}));

			historyBus.emit('revertChangeNodeVersion', { ...revert, onBeforeRevert });

			expect(onBeforeRevert).toHaveBeenCalledTimes(1);
			expect(onBeforeRevert).toHaveReturnedWith({ typeVersion: 2, parameters: { mode: 'raw' } });
			expect(workflowDocumentStore.getNodeById('set-1')).toMatchObject({
				typeVersion: 1,
				parameters: { mode: 'manual' },
			});
		});

		it.each([
			['canvas', () => (routeMock.name = VIEWS.DEMO)],
			['route', () => (routeMock.meta = { nodeView: true, readOnlyCanvas: true })],
		])('ignores the revert on a read-only %s', async (_, makeReadOnly) => {
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			makeReadOnly();
			const { findByTestId } = renderNodeView();
			await findByTestId('canvas-stub-replace-first');
			const revert = payload();

			historyBus.emit('revertChangeNodeVersion', revert);

			expect(revert.onBeforeRevert).not.toHaveBeenCalled();
			// A read-only canvas keeps the entry: the revert can still run once editing is back.
			expect(revert.onStale).not.toHaveBeenCalled();
			expect(workflowDocumentStore.getNodeById('set-1')).toMatchObject({
				typeVersion: 2,
				parameters: { mode: 'raw' },
			});
		});
	});

	// Experiment cleanup (158_build_manually_by_default)
	describe('Empty canvas composer', () => {
		function setInstanceAi({ setupCompleted }: { setupCompleted: boolean }) {
			const settingsStore = useSettingsStore();
			settingsStore.settings.activeModules = ['instance-ai'];
			settingsStore.moduleSettings = {
				'instance-ai': {
					enabled: true,
					setupCompleted,
					mcpConnectionsAvailable: true,
					browserUseEnabled: true,
					proxyEnabled: false,
					cloudManaged: false,
					sandboxEnabled: true,
					workflowBuilderAvailable: true,
					sandboxUnavailableReason: null,
					runDebugEnabled: false,
					workflowSuggestionsEnabled: false,
					assistantAgentEnabled: false,
				},
			};
			useRBACStore().setGlobalScopes(['instanceAi:message']);
		}

		beforeEach(() => {
			buildManuallyStore.isComposerVariant = true;
			setInstanceAi({ setupCompleted: true });
			// An editable workflow, so only the case under test makes the canvas read-only.
			routeMock.name = VIEWS.NEW_WORKFLOW;
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
		});

		afterEach(() => {
			buildManuallyStore.isComposerVariant = false;
		});

		it('shows the composer in the canvas-composer arm', async () => {
			const { findByTestId } = renderNodeView();

			expect(await findByTestId('empty-canvas-composer-stub')).toBeInTheDocument();
		});

		it('does not show the composer in the other arms', async () => {
			buildManuallyStore.isComposerVariant = false;

			const { findByTestId, queryByTestId } = renderNodeView();

			await findByTestId('canvas-stub-copy');
			expect(queryByTestId('empty-canvas-composer-stub')).not.toBeInTheDocument();
		});

		it('does not show the composer before the Assistant setup is finished', async () => {
			setInstanceAi({ setupCompleted: false });
			// An admin can open the Assistant before setup, but a prompt cannot start a thread yet.
			useRBACStore().setGlobalScopes(['instanceAi:message', 'instanceAi:manage']);

			const { findByTestId, queryByTestId } = renderNodeView();

			await findByTestId('canvas-stub-copy');
			expect(queryByTestId('empty-canvas-composer-stub')).not.toBeInTheDocument();
		});

		it('does not show the composer on a template import, which fills the canvas after it renders', async () => {
			routeMock.name = VIEWS.TEMPLATE_IMPORT;

			const { findByTestId, queryByTestId } = renderNodeView();

			await findByTestId('canvas-stub-copy');
			expect(queryByTestId('empty-canvas-composer-stub')).not.toBeInTheDocument();
		});

		it('does not show the composer on a read-only canvas', async () => {
			routeMock.name = VIEWS.DEMO;

			const { findByTestId, queryByTestId } = renderNodeView();

			await findByTestId('canvas-stub-copy');
			expect(queryByTestId('empty-canvas-composer-stub')).not.toBeInTheDocument();
		});
	});
	// EOF Experiment cleanup

	describe('Canvas-only mode', () => {
		it('shows the n8n logo on the canvas when canvas-only mode is enabled', async () => {
			useSettingsStore().settings.canvasOnly = true;

			const { findByTestId } = renderNodeView();

			expect(await findByTestId('n8n-logo')).toBeInTheDocument();
		});

		it('does not show the n8n logo on the canvas when canvas-only mode is disabled', async () => {
			useSettingsStore().settings.canvasOnly = false;

			const { findByTestId, queryByTestId } = renderNodeView();

			await findByTestId('canvas-stub-copy');
			expect(queryByTestId('n8n-logo')).not.toBeInTheDocument();
		});

		it('does not show the n8n logo in a workflow preview', async () => {
			routeMock.name = VIEWS.DEMO;
			useSettingsStore().settings.canvasOnly = true;

			const { findByTestId, queryByTestId } = renderNodeView();

			await findByTestId('canvas-stub-copy');
			expect(queryByTestId('n8n-logo')).not.toBeInTheDocument();
		});
	});

	it.each([
		['Linux', '{Control>}{Alt>}o{/Alt}{/Control}'],
		['Macintosh', '{Meta>}{Alt>}o{/Alt}{/Meta}'],
	])('opens the About dialog with the canvas shortcut on %s and closes it', async (os, keys) => {
		vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(os);
		vi.spyOn(useInstanceRegistryStore(), 'fetchClusterInfo').mockResolvedValue();
		renderNodeView();
		const { findByRole, queryByRole } = renderAboutModal();
		const about = { name: 'About n8n' };
		expect(queryByRole('dialog', about)).not.toBeInTheDocument();

		await userEvent.keyboard(keys);
		const dialog = await findByRole('dialog', about);
		expect(dialog).toBeVisible();

		await userEvent.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
		await waitFor(() => expect(queryByRole('dialog', about)).not.toBeInTheDocument());
	});

	describe('NPS survey', () => {
		beforeEach(() => {
			vi.useFakeTimers();
			useSettingsStore().settings.telemetry = { enabled: true };
			useNpsSurveyStore().setupNpsSurveyOnLogin('1', {
				userActivated: true,
				userActivatedAt: Date.now() - 4 * TIME.DAY,
			});
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it.each([
			{ save: 'first save', isFirstSave: true, nodes: [createTestNode()] },
			{ save: 'save of an empty canvas', isFirstSave: false, nodes: [] },
		])('does not interrupt the $save', async ({ isFirstSave, nodes }) => {
			workflowDocumentStore.setNodes(nodes);
			renderNodeView();
			canvasEventBus.emit('saved:workflow', { isFirstSave });
			await vi.advanceTimersByTimeAsync(15_000);

			expect(useUIStore().activeModals).not.toContain(NPS_SURVEY_MODAL_KEY);
		});

		it('waits for the user to stop editing after a later save', async () => {
			workflowDocumentStore.addNode(createTestNode());
			renderNodeView();
			canvasEventBus.emit('saved:workflow', { isFirstSave: false });
			await vi.advanceTimersByTimeAsync(6_000);
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
			await vi.advanceTimersByTimeAsync(6_000);
			expect(useUIStore().activeModals).not.toContain(NPS_SURVEY_MODAL_KEY);

			await vi.advanceTimersByTimeAsync(4_000);
			expect(useUIStore().activeModals).toContain(NPS_SURVEY_MODAL_KEY);
		});
	});

	describe('Modal prefetch', () => {
		const CANVAS_MODALS: LazyModalKey[] = [
			WORKFLOW_PUBLISH_MODAL_KEY,
			CREDENTIAL_EDIT_MODAL_KEY,
			WORKFLOW_SETTINGS_MODAL_KEY,
			WORKFLOW_SHARE_MODAL_KEY,
			DUPLICATE_MODAL_KEY,
		];
		let idleCallbacks: IdleRequestCallback[];

		/** Renders the canvas, then runs idle callbacks until no prefetch is pending. */
		async function renderAndRunIdle() {
			const view = renderNodeView();
			await view.findByTestId('canvas-stub-copy');
			for (let callback = idleCallbacks.shift(); callback; callback = idleCallbacks.shift()) {
				callback({ didTimeout: false, timeRemaining: () => 50 });
				await flushPromises();
			}
			return view;
		}

		function loadedModals() {
			return Object.entries(lazyModalLoaders)
				.filter(([, load]) => vi.mocked(load).mock.calls.length > 0)
				.map(([key]) => key);
		}

		beforeEach(() => {
			idleCallbacks = [];
			vi.stubGlobal(
				'requestIdleCallback',
				vi.fn((callback: IdleRequestCallback) => idleCallbacks.push(callback)),
			);
			vi.stubGlobal('cancelIdleCallback', vi.fn());
		});

		afterEach(() => {
			cleanup();
			vi.unstubAllGlobals();
		});

		it('prefetches the canvas modals in order, and no other modal', async () => {
			await renderAndRunIdle();

			expect(loadedModals()).toEqual(expect.arrayContaining(CANVAS_MODALS));
			expect(loadedModals()).toHaveLength(CANVAS_MODALS.length);
			const firstCalls = CANVAS_MODALS.map(
				(key) => vi.mocked(lazyModalLoaders[key]).mock.invocationCallOrder[0],
			);
			expect(firstCalls).toEqual([...firstCalls].sort((a, b) => a - b));
		});

		it('prefetches no modal in a workflow preview', async () => {
			routeMock.name = VIEWS.DEMO;

			await renderAndRunIdle();

			expect(loadedModals()).toEqual([]);
		});
	});

	describe('Type availability policies', () => {
		let fetchForProject: ReturnType<typeof vi.fn>;

		beforeEach(() => {
			fetchForProject = vi
				.spyOn(useTypeAvailabilityPoliciesStore(), 'fetchForProject')
				.mockResolvedValue(undefined);
		});

		it('loads the policies of the resolved project on mount', async () => {
			useProjectsStore().personalProject = { id: 'personal', name: 'Personal' } as Project;

			renderNodeView();

			await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('personal'));
		});

		it('loads the policies again when the resolved project changes', async () => {
			useProjectsStore().personalProject = { id: 'personal', name: 'Personal' } as Project;
			renderNodeView();
			await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('personal'));

			useProjectsStore().setCurrentProject({ id: 'team', name: 'Team' } as Project);

			await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('team'));
		});

		it('does not load policies without a project', async () => {
			renderNodeView();

			await waitFor(() => expect(fetchForProject).not.toHaveBeenCalled());
		});

		it('reads the policies of a saved workflow through the workflow', async () => {
			useWorkflowsListStore().addWorkflow(createTestWorkflow({ id: 'w0' }));
			workflowDocumentStore.setHomeProject({ id: 'team', name: 'Team' } as ProjectSharingData);

			renderNodeView();

			await waitFor(() =>
				expect(fetchForProject).toHaveBeenCalledWith('team', { workflowId: 'w0' }),
			);
		});

		it('reads the policies of a new workflow through its project', async () => {
			workflowDocumentStore.setHomeProject({ id: 'team', name: 'Team' } as ProjectSharingData);

			renderNodeView();

			await waitFor(() => expect(fetchForProject).toHaveBeenCalledWith('team'));
			expect(fetchForProject).not.toHaveBeenCalledWith('team', expect.anything());
		});
	});

	describe('Engine v2 compatibility', () => {
		const BUTTON = 'engine-v2-compatibility-button';

		/** Opens the list of reasons from the button, and returns its text. */
		async function reasonsText(findByTestId: (id: string) => Promise<HTMLElement>) {
			await userEvent.click(await findByTestId(BUTTON));
			return (await findByTestId('engine-v2-compatibility-dialog')).textContent;
		}

		const incompatible = createTestNode({ type: SET_NODE_TYPE, name: 'Incompatible' });
		const blockingReason: EngineCompatibilityReason = {
			code: 'END_USER_CREDENTIALS',
			kind: 'temporary',
			severity: 'blocking',
			message: 'Engine v2 does not support end-user credentials yet.',
		};

		// A reason for every node of the incompatible type, so the button follows the canvas.
		const mockReasonsForIncompatibleNodes = () =>
			mockEngineV2Compatibility({
				reasons: (workflow) =>
					workflow.nodes
						.filter((node) => node.type === SET_NODE_TYPE)
						.map((node) => ({ ...blockingReason, nodeId: node.id, nodeName: node.name })),
			});

		const setEngineV2Gate = ({ moduleActive = true, engineType = 'v2' as 'v1' | 'v2' } = {}) => {
			useSettingsStore().settings.activeModules = moduleActive ? ['engine-v2'] : [];
			workflowDocumentStore.mergeSettings({ engineType });
		};

		beforeEach(() => {
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE, group: ['trigger'] }),
				mockNodeTypeDescription({ name: SET_NODE_TYPE }),
			]);
		});

		it('shows the button above the toolbar on an editable canvas, and lists the reasons', async () => {
			setEngineV2Gate();
			mockEngineV2Compatibility({ reasons: [blockingReason] });
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);

			const { findByTestId } = renderNodeView();

			const aboveToolbar = await findByTestId('node-creation-stub-above-toolbar');
			expect(aboveToolbar).toContainElement(await findByTestId(BUTTON));
			expect(await reasonsText(findByTestId)).toContain(
				"End-user credentials aren't supported yet.",
			);
		});

		// Enter on the focused button must open the findings, not the panel of the selected node.
		it('keeps the button out of the canvas shortcuts', async () => {
			setEngineV2Gate();
			mockEngineV2Compatibility({ reasons: [blockingReason] });

			const { findByTestId } = renderNodeView();

			expect(shouldIgnoreCanvasShortcut(await findByTestId(BUTTON))).toBe(true);
		});

		it('shows the button on its own on a read-only canvas', async () => {
			setEngineV2Gate();
			mockEngineV2Compatibility({ reasons: [blockingReason] });
			useSourceControlStore().preferences.branchReadOnly = true;

			const { findByTestId, queryByTestId } = renderNodeView();

			expect(await findByTestId(BUTTON)).toBeInTheDocument();
			expect(queryByTestId('node-creation-stub-above-toolbar')).not.toBeInTheDocument();
		});

		it.each([
			['the engine-v2 module is off', { moduleActive: false }],
			['the workflow runs on engine v1', { engineType: 'v1' as const }],
		])('shows nothing when %s', async (_case, gate) => {
			setEngineV2Gate(gate);
			const { checkWorkflow } = mockEngineV2Compatibility({ reasons: [blockingReason] });

			const { findByTestId, queryByTestId } = renderNodeView();

			await findByTestId('canvas-stub-copy');
			expect(queryByTestId(BUTTON)).not.toBeInTheDocument();
			expect(checkWorkflow).not.toHaveBeenCalled();
		});

		it('hides the button when no reason is left', async () => {
			setEngineV2Gate();
			mockReasonsForIncompatibleNodes();
			workflowDocumentStore.setNodes([incompatible]);

			const { findByTestId, queryByTestId } = renderNodeView();
			expect(await findByTestId(BUTTON)).toBeInTheDocument();

			workflowDocumentStore.removeNodeById(incompatible.id);

			await waitFor(() => expect(queryByTestId(BUTTON)).not.toBeInTheDocument());
		});

		it('shows the reasons after an import', async () => {
			setEngineV2Gate();
			mockReasonsForIncompatibleNodes();

			const { findByTestId, queryByTestId } = renderNodeView();
			await findByTestId('canvas-stub-copy');
			expect(queryByTestId(BUTTON)).not.toBeInTheDocument();

			nodeViewEventBus.emit('importWorkflowData', {
				data: { nodes: [incompatible], connections: {} },
			});

			expect(await reasonsText(findByTestId)).toContain('Incompatible');
		});

		it('shows the reasons after a paste', async () => {
			setEngineV2Gate();
			mockReasonsForIncompatibleNodes();
			// Paste only runs on the workflow tab of a writable canvas.
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			mockMcpJsonNudgeGate.mockReset().mockImplementation(async (_surface, action) => {
				await action();
			});

			const { findByTestId, queryByTestId } = renderNodeView();
			await findByTestId('canvas-stub-copy');
			expect(queryByTestId(BUTTON)).not.toBeInTheDocument();

			const event = new Event('paste');
			Object.assign(event, {
				clipboardData: {
					getData: () => JSON.stringify({ nodes: [incompatible], connections: {} }),
				},
			});
			document.dispatchEvent(event);

			expect(await reasonsText(findByTestId)).toContain('Incompatible');
		});
	});

	describe('Import / Export', () => {
		const imported = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'Imported' });

		const workflowData = { nodes: [imported], connections: {} };

		beforeEach(() => {
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE, group: ['trigger'] }),
			]);
			// fetchWorkflowDataFromUrl needs a project and the URL fetch stubbed.
			useProjectsStore().personalProject = { id: 'personal', name: 'Personal' } as Project;
		});

		// The AI builder's version restore emits the same event, so the nudge must not sit
		// here. The file-import gate lives at the emitter in ActionsDropdownMenu instead.
		it('lands imported nodes without gating the importWorkflowData event behind the MCP nudge', async () => {
			renderNodeView();

			nodeViewEventBus.emit('importWorkflowData', { data: workflowData });

			await waitFor(() =>
				expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual(['Imported']),
			);
			expect(mockMcpJsonNudgeGate).not.toHaveBeenCalled();
		});
	});

	describe('Copy / Paste', () => {
		const existing = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'Existing' });
		const pasted = createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'Pasted' });
		const pastedJson = JSON.stringify({ nodes: [pasted], connections: {} });

		let deferred: (() => void | Promise<void>) | undefined;
		// jsdom has no clipboard API. With `navigator.clipboard` present but no write
		// permission, vueuse falls back to a textarea + execCommand('copy'), which we capture.
		let copiedText: string[] = [];

		function pasteText(text: string) {
			const event = new Event('paste');
			Object.assign(event, { clipboardData: { getData: () => text } });
			document.dispatchEvent(event);
		}

		beforeEach(() => {
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE, group: ['trigger'] }),
			]);
			// Paste only runs on the workflow tab of a writable canvas.
			routeMock.meta = { nodeView: true };
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
			);
			workflowDocumentStore.setNodes([existing]);
			copyNodeIds = [existing.id];

			deferred = undefined;
			mockMcpJsonNudgeGate.mockReset().mockImplementation(async (_surface, action) => {
				deferred = action;
			});

			copiedText = [];
			Object.defineProperty(window.navigator, 'clipboard', { value: {}, configurable: true });
			document.execCommand = vi.fn(() => {
				const textarea = document.body.lastElementChild;
				if (textarea instanceof HTMLTextAreaElement) copiedText.push(textarea.value);
				return true;
			});
		});

		afterEach(() => {
			Reflect.deleteProperty(window.navigator, 'clipboard');
		});

		it('holds a copy behind the copy nudge and writes to the clipboard when it continues', async () => {
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-copy'));

			await waitFor(() =>
				expect(mockMcpJsonNudgeGate).toHaveBeenCalledWith('copy', expect.any(Function)),
			);
			expect(copiedText).toEqual([]);

			await deferred?.();

			expect(copiedText).toHaveLength(1);
			expect(copiedText[0]).toContain('"name": "Existing"');
		});

		it('copies a restricted node and confirms the copy', async () => {
			vi.spyOn(useTypeAvailabilityPoliciesStore(), 'getNodeTypeAvailability').mockReturnValue({
				name: MANUAL_TRIGGER_NODE_TYPE,
				available: false,
			});
			mockShowMessage.mockClear();
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-copy'));

			await waitFor(() =>
				expect(mockMcpJsonNudgeGate).toHaveBeenCalledWith('copy', expect.any(Function)),
			);
			await deferred?.();

			expect(copiedText).toHaveLength(1);
			expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
			expect(mockShowMessage).not.toHaveBeenCalledWith(
				expect.objectContaining({ type: 'warning' }),
			);
		});

		it('drops a deferred copy once NodeView has unmounted', async () => {
			const { findByTestId, unmount } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-copy'));

			await waitFor(() =>
				expect(mockMcpJsonNudgeGate).toHaveBeenCalledWith('copy', expect.any(Function)),
			);
			unmount();

			await deferred?.();

			expect(copiedText).toEqual([]);
		});

		it('holds a paste behind the paste nudge and lands the nodes when it continues', async () => {
			renderNodeView();

			pasteText(pastedJson);

			await waitFor(() =>
				expect(mockMcpJsonNudgeGate).toHaveBeenCalledWith('paste', expect.any(Function)),
			);
			expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual(['Existing']);

			await deferred?.();

			await waitFor(() =>
				expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual([
					'Existing',
					'Pasted',
				]),
			);
		});

		describe('pasting an unnamed node', () => {
			const connections = {
				Start: { main: [[{ node: 'Gmail', type: NodeConnectionTypes.Main, index: 0 }]] },
				Gmail: { main: [[{ node: 'Gmail1', type: NodeConnectionTypes.Main, index: 0 }]] },
			};

			beforeEach(async () => {
				workflowDocumentStore.setNodes([]);
				useNodeTypesStore().setNodeTypes([
					mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE, group: ['trigger'] }),
					mockNodeTypeDescription({ name: GOOGLE_GMAIL_NODE_TYPE, displayName: 'Gmail' }),
				]);
				const nodes = [
					createTestNode({ type: GOOGLE_GMAIL_NODE_TYPE, name: '' }),
					createTestNode({ type: MANUAL_TRIGGER_NODE_TYPE, name: 'Start' }),
					createTestNode({ type: GOOGLE_GMAIL_NODE_TYPE, name: 'Gmail' }),
				];
				renderNodeView();
				pasteText(JSON.stringify({ nodes, connections }));
				await waitFor(() => expect(deferred).toBeDefined());
				await deferred?.();
			});

			it('assigns a unique name and keeps the connection between named nodes', () => {
				expect(workflowDocumentStore.allNodes.map((node) => node.name).sort()).toEqual([
					'Gmail',
					'Gmail1',
					'Start',
				]);
				expect(workflowDocumentStore.connectionsBySourceNode.Start).toEqual(connections.Start);
			});

			// DEVP-337: Import filters connections before it assigns Gmail1. Remove .fails after the fix.
			it.fails('keeps the connection to the generated name', () => {
				expect(workflowDocumentStore.connectionsBySourceNode).toEqual(connections);
			});
		});

		it('pastes a restricted node and warns that it is restricted', async () => {
			vi.spyOn(useTypeAvailabilityPoliciesStore(), 'getNodeTypeAvailability').mockImplementation(
				(name) => ({ name, available: name !== MANUAL_TRIGGER_NODE_TYPE, scope: 'instance' }),
			);
			mockShowMessage.mockClear();
			renderNodeView();

			pasteText(pastedJson);
			await waitFor(() =>
				expect(mockMcpJsonNudgeGate).toHaveBeenCalledWith('paste', expect.any(Function)),
			);
			await deferred?.();

			await waitFor(() =>
				expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual([
					'Existing',
					'Pasted',
				]),
			);
			expect(mockShowMessage).toHaveBeenCalledWith(
				expect.objectContaining({ customClass: 'content-toast restricted-import-toast' }),
				false,
			);
		});

		it('does not open the paste nudge for clipboard text that is not workflow JSON', async () => {
			renderNodeView();

			pasteText('just some text');

			// Give the async paste handler a tick to settle before asserting nothing happened.
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(mockMcpJsonNudgeGate).not.toHaveBeenCalled();
			expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual(['Existing']);
		});

		it('pastes workflow JSON from the clipboard through the context menu', async () => {
			Object.defineProperty(window.navigator, 'clipboard', {
				value: { readText: vi.fn().mockResolvedValue(pastedJson) },
				configurable: true,
			});
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-paste'));

			await waitFor(() =>
				expect(mockMcpJsonNudgeGate).toHaveBeenCalledWith('paste', expect.any(Function)),
			);
			await deferred?.();

			await waitFor(() =>
				expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual([
					'Existing',
					'Pasted',
				]),
			);
		});

		it('explains a context menu paste when the clipboard cannot be read', async () => {
			Object.defineProperty(window.navigator, 'clipboard', {
				value: { readText: vi.fn().mockRejectedValue(new Error('NotAllowedError')) },
				configurable: true,
			});
			mockShowMessage.mockClear();
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-paste'));

			await waitFor(() =>
				expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' })),
			);
			expect(mockMcpJsonNudgeGate).not.toHaveBeenCalled();
		});

		it('explains a context menu paste when the clipboard has no workflow data', async () => {
			Object.defineProperty(window.navigator, 'clipboard', {
				value: { readText: vi.fn().mockResolvedValue('just some text') },
				configurable: true,
			});
			mockShowMessage.mockClear();
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-paste'));

			await waitFor(() =>
				expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'info' })),
			);
			expect(mockMcpJsonNudgeGate).not.toHaveBeenCalled();
		});

		it('ignores a context menu clipboard read that ends after NodeView has unmounted', async () => {
			let resolveRead: (text: string) => void = () => {};
			Object.defineProperty(window.navigator, 'clipboard', {
				value: {
					readText: vi.fn(
						async () => await new Promise<string>((resolve) => (resolveRead = resolve)),
					),
				},
				configurable: true,
			});
			mockShowMessage.mockClear();
			const { findByTestId, unmount } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-paste'));
			unmount();
			resolveRead('just some text');
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(mockShowMessage).not.toHaveBeenCalled();
			expect(mockMcpJsonNudgeGate).not.toHaveBeenCalled();
		});

		it('drops a deferred paste once NodeView has unmounted', async () => {
			const { unmount } = renderNodeView();

			pasteText(pastedJson);

			await waitFor(() =>
				expect(mockMcpJsonNudgeGate).toHaveBeenCalledWith('paste', expect.any(Function)),
			);
			unmount();

			await deferred?.();

			expect(workflowDocumentStore.allNodes.map((node) => node.name)).toEqual(['Existing']);
		});
	});

	describe('Execute gating on an unusable credential', () => {
		const trigger = createTestNode({
			type: MANUAL_TRIGGER_NODE_TYPE,
			name: 'trigger',
			credentials: { gmailOAuth2: { id: 'c1', name: "Alice's Gmail" } },
		});

		const unusableCredential = {
			id: 'c1',
			name: "Alice's Gmail",
			credentialType: 'gmailOAuth2',
			currentUserCanUse: false,
			homeProject: {
				id: 'p1',
				name: 'Alice Chen <alice@acme.io>',
				type: 'personal' as const,
				icon: null,
				createdAt: '',
				updatedAt: '',
			},
		};

		beforeEach(() => {
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({ name: MANUAL_TRIGGER_NODE_TYPE, group: ['trigger'] }),
			]);
			workflowDocumentStore.setNodes([trigger]);
		});

		// The shortcut bypasses the button, so it has to ask the same question.
		it('stops the run shortcut and says which credential and whose', async () => {
			workflowDocumentStore.setUsedCredentials([unusableCredential]);
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-run-workflow'));

			expect(mockRunEntireWorkflow).not.toHaveBeenCalled();
			expect(mockShowMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					title: expect.stringContaining("Alice's Gmail"),
					type: 'warning',
				}),
			);
			expect(mockShowMessage.mock.calls[0][0].title).toContain('Alice Chen');
		});

		it('runs from the shortcut when every credential is usable', async () => {
			workflowDocumentStore.setUsedCredentials([
				{ ...unusableCredential, currentUserCanUse: true },
			]);
			const { findByTestId } = renderNodeView();

			await userEvent.click(await findByTestId('canvas-stub-run-workflow'));

			expect(mockRunEntireWorkflow).toHaveBeenCalledWith('main');
		});
	});

	it('places a sticky note at the right-click instead of the previous click', async () => {
		routeMock.meta = { nodeView: true };
		useWorkflowsListStore().addWorkflow(
			createTestWorkflow({ id: 'w0', scopes: ['workflow:read', 'workflow:update'] }),
		);
		useNodeTypesStore().setNodeTypes([
			mockNodeTypeDescription({
				name: STICKY_NODE_TYPE,
				displayName: 'Sticky Note',
			}),
		]);
		const { findByTestId } = renderNodeView();

		await userEvent.click(await findByTestId('canvas-stub-add-sticky-at-click'));

		await waitFor(() => expect(workflowDocumentStore.allNodes).toHaveLength(1));
		expect(workflowDocumentStore.allNodes[0]).toMatchObject({
			type: STICKY_NODE_TYPE,
			position: [320, 160],
		});
	});
});
