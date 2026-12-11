import { reactive, computed } from 'vue';
import { mock } from 'vitest-mock-extended';
import { createPinia, setActivePinia } from 'pinia';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import { waitFor, cleanup, fireEvent, within, screen } from '@testing-library/vue';

import RunDataJsonActions from './RunDataJsonActions.vue';
import { nonExistingJsonPath } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { IWorkflowDb } from '@/Interface';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';

import { createComponentRenderer } from '@/__tests__/render';
import { setupServer } from '@/__tests__/server';
import { defaultNodeDescriptions, mockNodes } from '@/__tests__/mocks';
import { useI18n } from '@n8n/i18n';
import { NodeConnectionTypes, createRunExecutionData } from 'n8n-workflow';

vi.mock('vue-router', () => {
	return {
		useRouter: () => ({}),
		useRoute: () => reactive({ meta: {} }),
		RouterLink: vi.fn(),
	};
});

const copy = vi.fn();
vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: () => ({
		copy,
	}),
}));

const i18n = useI18n();

async function createPiniaWithActiveNode() {
	const node = mockNodes[0];
	const workflow = mock<IWorkflowDb>({
		id: '1',
		name: 'Test Workflow',
		versionId: '1',
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		active: true,
		connections: {},
		nodes: [node],
	});

	const pinia = createPinia();
	setActivePinia(pinia);

	const workflowsStore = useWorkflowsStore();
	const nodeTypesStore = useNodeTypesStore();

	nodeTypesStore.setNodeTypes(defaultNodeDescriptions);
	workflowsStore.setWorkflowId(workflow.id);
	const ndvStore = useNDVStore(createWorkflowDocumentId(workflow.id));
	const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));
	workflowDocumentStore.addNode(node);
	workflowDocumentStore.initPristineNodeMetadata(node.name);
	useWorkflowExecutionStateStore(
		createWorkflowDocumentId(workflowsStore.workflowId),
	).setWorkflowExecutionData({
		id: '1',
		finished: true,
		mode: 'trigger',
		status: 'success',
		createdAt: new Date(),
		startedAt: new Date(),
		workflowData: workflow,
		data: createRunExecutionData({
			resultData: {
				runData: {
					[node.name]: [
						{
							startTime: Date.now(),
							executionIndex: 0,
							executionTime: 1,
							data: {
								main: [
									[
										{
											json: {
												id: 1,
												name: 'First run 1',
											},
										},
										{
											json: {
												id: 2,
												name: 'First run 2',
											},
										},
									],
								],
							},
							source: [null],
						},
						{
							startTime: Date.now(),
							executionIndex: 1,
							executionTime: 1,
							data: {
								main: [
									[
										{
											json: {
												id: 3,
												name: 'Second run 1',
											},
										},
									],
								],
							},
							source: [null],
						},
					],
				},
			},
		}),
	});

	ndvStore.setActiveNodeName(node.name, 'other');

	return {
		pinia,
		activeNode: ndvStore.activeNode,
	};
}

describe('RunDataJsonActions', () => {
	let server: ReturnType<typeof setupServer>;

	beforeEach(cleanup);

	beforeAll(() => {
		server = setupServer();
	});

	afterEach(() => {
		copy.mockReset();
		vi.clearAllMocks();
	});

	afterAll(() => {
		server.shutdown();
	});

	it('should copy unselected JSON output from latest run on click', async () => {
		const { pinia, activeNode } = await createPiniaWithActiveNode();
		const renderComponent = createComponentRenderer(RunDataJsonActions, {
			props: {
				node: activeNode ?? undefined,
				paneType: 'output',
				pushRef: 'ref',
				distanceFromActive: 0,
				selectedJsonPath: nonExistingJsonPath,
				jsonData: [
					{
						id: 3,
						name: 'Second run 1',
					},
				],
				outputIndex: 0,
				runIndex: 1,
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => '1'),
				},
				mocks: {
					$route: {
						name: VIEWS.WORKFLOW,
					},
				},
			},
		});

		const { getByTestId } = renderComponent({
			pinia,
		});

		await waitFor(() => expect(getByTestId('ndv-json-actions')).toBeInTheDocument());

		const button = within(getByTestId('ndv-json-actions')).getByRole('button');

		await fireEvent.click(button);

		expect(copy).toHaveBeenCalledWith(
			JSON.stringify(
				[
					{
						id: 3,
						name: 'Second run 1',
					},
				],
				null,
				2,
			),
		);
	});

	it.each([
		[NodeConnectionTypes.AiTool, 0, { id: 4, name: 'Tool output' }],
		[NodeConnectionTypes.AiMemory, 0, { id: 5, name: 'Memory output' }],
		[NodeConnectionTypes.AiLanguageModel, 0, { id: 6, name: 'Language model output' }],
		[NodeConnectionTypes.AiTool, 1, { id: 7, name: 'Tool branch 2 output' }],
	])(
		'should copy unselected JSON output from the active %s connection branch %i',
		async (connectionType, outputIndex, item) => {
			const { pinia, activeNode } = await createPiniaWithActiveNode();
			const connectionData = Array.from({ length: outputIndex + 1 }, (_, index) => [
				{ json: index === outputIndex ? item : { id: 0, name: 'Other branch' } },
			]);
			const execution = createRunExecutionData({
				resultData: {
					runData: {
						[activeNode!.name]: [
							{
								startTime: 0,
								executionIndex: 0,
								source: [],
								data: { [connectionType]: connectionData },
							},
						],
					},
				},
			});
			const renderComponent = createComponentRenderer(RunDataJsonActions, {
				props: {
					node: activeNode ?? undefined,
					paneType: 'output',
					pushRef: 'ref',
					distanceFromActive: 0,
					selectedJsonPath: nonExistingJsonPath,
					jsonData: [item],
					outputIndex,
					runIndex: 0,
					execution,
					connectionType,
				},
				global: {
					provide: {
						[WorkflowIdKey as unknown as string]: computed(() => '1'),
					},
					mocks: {
						$route: {
							name: VIEWS.WORKFLOW,
						},
					},
				},
			});
			const { getByTestId } = renderComponent({ pinia });
			await waitFor(() => expect(getByTestId('ndv-json-actions')).toBeInTheDocument());
			await fireEvent.click(within(getByTestId('ndv-json-actions')).getByRole('button'));
			expect(copy).toHaveBeenCalledWith(JSON.stringify([item], null, 2));
		},
	);

	it('should copy unselected JSON output from selected previous run on click', async () => {
		const { pinia, activeNode } = await createPiniaWithActiveNode();
		const renderComponent = createComponentRenderer(RunDataJsonActions, {
			props: {
				node: activeNode ?? undefined,
				paneType: 'output',
				pushRef: 'ref',
				distanceFromActive: 0,
				selectedJsonPath: nonExistingJsonPath,
				jsonData: [
					{
						id: 3,
						name: 'Second run 1',
					},
				],
				outputIndex: 0,
				runIndex: 0,
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => '1'),
				},
				mocks: {
					$route: {
						name: VIEWS.WORKFLOW,
					},
				},
			},
		});

		const { getByTestId } = renderComponent({
			pinia,
		});

		await waitFor(() => expect(getByTestId('ndv-json-actions')).toBeInTheDocument());

		const button = within(getByTestId('ndv-json-actions')).getByRole('button');

		await fireEvent.click(button);

		expect(copy).toHaveBeenCalledWith(
			JSON.stringify(
				[
					{
						id: 1,
						name: 'First run 1',
					},
					{
						id: 2,
						name: 'First run 2',
					},
				],
				null,
				2,
			),
		);
	});

	it("should copy selected JSON value on 'Copy Selection' click", async () => {
		const { pinia, activeNode } = await createPiniaWithActiveNode();
		const renderComponent = createComponentRenderer(RunDataJsonActions, {
			props: {
				node: activeNode ?? undefined,
				paneType: 'output',
				pushRef: 'ref',
				distanceFromActive: 0,
				selectedJsonPath: '[0].name',
				jsonData: [
					{
						id: 3,
						name: 'Second run 1',
					},
				],
				outputIndex: 0,
				runIndex: 1,
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => '1'),
				},
				mocks: {
					$route: {
						name: VIEWS.WORKFLOW,
					},
				},
			},
		});

		renderComponent({
			pinia,
		});

		await fireEvent.click(screen.getByTestId('ndv-json-copy-menu'));
		await waitFor(() =>
			expect(screen.getByText(i18n.baseText('runData.copyValue'))).toBeInTheDocument(),
		);

		const option = screen.getByText(i18n.baseText('runData.copyValue'));

		await fireEvent.click(option);

		expect(copy).toHaveBeenCalledWith('Second run 1');
	});

	it("should copy selected JSON value's item path on 'Copy Item Path' click", async () => {
		const { pinia, activeNode } = await createPiniaWithActiveNode();
		const renderComponent = createComponentRenderer(RunDataJsonActions, {
			props: {
				node: activeNode ?? undefined,
				paneType: 'output',
				pushRef: 'ref',
				distanceFromActive: 0,
				selectedJsonPath: '[0].name',
				jsonData: [
					{
						id: 3,
						name: 'Second run 1',
					},
				],
				outputIndex: 0,
				runIndex: 1,
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => '1'),
				},
				mocks: {
					$route: {
						name: VIEWS.WORKFLOW,
					},
				},
			},
		});

		renderComponent({
			pinia,
		});

		await fireEvent.click(screen.getByTestId('ndv-json-copy-menu'));
		await waitFor(() =>
			expect(screen.getByText(i18n.baseText('runData.copyItemPath'))).toBeInTheDocument(),
		);

		const option = screen.getByText(i18n.baseText('runData.copyItemPath'));

		await fireEvent.click(option);

		expect(copy).toHaveBeenCalledWith('{{ $item("0").$node["Manual Trigger"].json["name"] }}');
	});

	it("should copy selected JSON value's parameter path on 'Copy Parameter Path' click", async () => {
		const { pinia, activeNode } = await createPiniaWithActiveNode();
		const renderComponent = createComponentRenderer(RunDataJsonActions, {
			props: {
				node: activeNode ?? undefined,
				paneType: 'output',
				pushRef: 'ref',
				distanceFromActive: 0,
				selectedJsonPath: '[0].name',
				jsonData: [
					{
						id: 3,
						name: 'Second run 1',
					},
				],
				outputIndex: 0,
				runIndex: 1,
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => '1'),
				},
				mocks: {
					$route: {
						name: VIEWS.WORKFLOW,
					},
				},
			},
		});

		renderComponent({
			pinia,
		});

		await fireEvent.click(screen.getByTestId('ndv-json-copy-menu'));
		await waitFor(() =>
			expect(screen.getByText(i18n.baseText('runData.copyParameterPath'))).toBeInTheDocument(),
		);

		const option = screen.getByText(i18n.baseText('runData.copyParameterPath'));

		await fireEvent.click(option);

		expect(copy).toHaveBeenCalledWith('{{ $node["Manual Trigger"].json["name"] }}');
	});
});
