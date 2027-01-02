import { reactive, computed, defineComponent, h } from 'vue';
import {
	runDataDisplayModeRegistry,
	type RunDataDisplayModeContribution,
	type RunDataDisplayModeProps,
} from '@n8n/frontend-module-sdk';
import { HtmlDisplayModeModule } from '@n8n/frontend-module-html-display-mode';
import {
	createMockNodeTypes,
	createTestNode,
	createTestWorkflow,
	createTestWorkflowObject,
	createTestWorkflowExecutionResponse,
	createMockEnterpriseSettings,
	defaultNodeDescriptions,
	defaultNodeTypes,
	mockLoadedNodeType,
} from '@/__tests__/mocks';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore, SETTINGS_STORE_DEFAULT_STATE } from '@/__tests__/utils';
import RunData from './RunData.vue';
import { STORES } from '@n8n/stores';
import {
	EnterpriseEditionFeature,
	MODAL_CONFIRM,
	OPEN_AI_CHAT_MODEL_NODE_TYPE,
	SET_NODE_TYPE,
	TRIMMED_RUN_DATA_FILL_DELAY,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useAiSimulatedExecutionsStore } from '@/app/stores/aiSimulatedExecutions.store';
import type { INodeUi, IRunDataDisplayMode } from '@/Interface';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import type { NodePanelType } from '@/features/ndv/shared/ndv.types';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import {
	createRunExecutionData,
	HTML_NODE_TYPE,
	jsonParse,
	TRIMMED_TASK_DATA_CONNECTIONS_KEY,
	type ExecutionStatus,
	type INodeExecutionData,
	type IConnectedNode,
	type IRunData,
	type IRunExecutionData,
	type ITaskData,
	type ITaskMetadata,
	type NodeHint,
	NodeOperationError,
} from 'n8n-workflow';
import { setActivePinia } from 'pinia';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useSchemaPreviewStore } from '@/features/ndv/runData/schemaPreview.store';
import { getNDVStoreId, useNDVStore } from '@/features/ndv/shared/ndv.store';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';

const MOCK_EXECUTION_URL = 'execution.url/123';
const route = vi.hoisted(() => ({
	name: '',
	meta: { readOnlyCanvas: false },
	params: {},
}));

const { trackOpeningRelatedExecution, resolveRelatedExecutionUrl, runWorkflow, confirmMock } =
	vi.hoisted(() => ({
		trackOpeningRelatedExecution: vi.fn(),
		resolveRelatedExecutionUrl: vi.fn(),
		runWorkflow: vi.fn(),
		confirmMock: vi.fn(),
	}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: confirmMock }),
}));

vi.mock('vue-router', () => {
	return {
		useRouter: () => ({
			resolve: vi.fn(() => ({
				href: '',
			})),
		}),
		useRoute: () => reactive(route),
		RouterLink: vi.fn(),
	};
});

vi.mock('@/features/execution/executions/composables/useExecutionHelpers', () => ({
	useExecutionHelpers: () => ({
		trackOpeningRelatedExecution,
		resolveRelatedExecutionUrl,
	}),
}));

vi.mock('@/app/composables/useWorkflowHelpers', async (importOriginal) => {
	const actual: object = await importOriginal();
	return { ...actual, resolveParameter: vi.fn(() => 123) };
});

vi.mock('@/app/composables/useRunWorkflow', () => ({
	useRunWorkflow: () => ({
		runWorkflow,
	}),
}));

describe('RunData', () => {
	let workflowsStore: MockedStore<typeof useWorkflowsStore>;
	let workflowDocumentStore: MockedStore<() => ReturnType<typeof useWorkflowDocumentStore>>;
	let nodeTypesStore: MockedStore<typeof useNodeTypesStore>;
	let schemaPreviewStore: MockedStore<typeof useSchemaPreviewStore>;
	let ndvStore: MockedStore<typeof useNDVStore>;

	beforeAll(() => {
		resolveRelatedExecutionUrl.mockReturnValue('execution.url/123');
	});

	beforeEach(() => {
		route.name = VIEWS.WORKFLOW;
		route.meta.readOnlyCanvas = false;
	});

	afterEach(async () => {
		// The table view loads through defineAsyncComponent. Wait for that import
		// so its image is not fetched after the test environment is torn down.
		await flushPromises();
		await vi.dynamicImportSettled();
	});

	describe('disabled pin tooltip', () => {
		function allowCopyToEditor() {
			mockedStore(useSettingsStore).isEnterpriseFeatureEnabled = createMockEnterpriseSettings({
				[EnterpriseEditionFeature.DebugInEditor]: true,
			});
			useWorkflowsListStore().addWorkflow(
				createTestWorkflow({ id: 'test-workflow', scopes: ['workflow:update'] }),
			);
		}

		beforeEach(() => {
			route.name = VIEWS.EXECUTION_PREVIEW;
			route.meta.readOnlyCanvas = true;
		});

		it.each([
			['success', 'Copy to editor'],
			['error', 'Debug in editor'],
		] as const)('shows the execution tooltip for %s with "%s" guidance', async (status, action) => {
			const { getByTestId } = render({
				displayMode: 'json',
				executionStatus: status,
				stubPinButton: false,
			});
			allowCopyToEditor();

			await userEvent.hover(getByTestId('ndv-pin-data'));
			await waitFor(() =>
				expect(getByTestId('ndv-pin-data')).toHaveAccessibleDescription(
					`This execution is read-only. Use ‘${action}’ to copy its data to the editor, where you can pin it.`,
				),
			);
			expect(getByTestId('ndv-pin-data')).toHaveAttribute('aria-disabled', 'true');
		});

		it.each([
			{
				name: 'the Debug in editor feature is unavailable',
				setup: () => {
					mockedStore(useSettingsStore).isEnterpriseFeatureEnabled = createMockEnterpriseSettings();
				},
			},
			{
				name: 'the user cannot edit the workflow',
				setup: () => {
					useWorkflowsListStore().updateWorkflowInCache('test-workflow', { scopes: [] });
				},
			},
		])('shows the execution read-only tooltip when $name', async ({ setup }) => {
			const { getByTestId } = render({ displayMode: 'json', stubPinButton: false });
			allowCopyToEditor();
			setup();

			await userEvent.hover(getByTestId('ndv-pin-data'));
			await waitFor(() =>
				expect(getByTestId('ndv-pin-data')).toHaveAccessibleDescription(
					"This execution is read-only. You can't pin or unpin data here.",
				),
			);
		});

		it.each(['success', 'error'] as const)(
			'shows the read-only tooltip when the workflow was archived after execution (%s)',
			async (status) => {
				const { getByTestId } = render({
					displayMode: 'json',
					executionStatus: status,
					stubPinButton: false,
				});
				allowCopyToEditor();
				workflowDocumentStore.setIsArchived(false);
				useWorkflowsListStore().updateWorkflowInCache('test-workflow', { isArchived: true });

				await userEvent.hover(getByTestId('ndv-pin-data'));
				await waitFor(() =>
					expect(getByTestId('ndv-pin-data')).toHaveAccessibleDescription(
						"This execution is read-only. You can't pin or unpin data here.",
					),
				);
			},
		);

		it.each([
			{
				canReveal: false,
				tooltip: "This execution is read-only. You can't pin or unpin data here.",
			},
			{
				canReveal: true,
				tooltip:
					'This execution is read-only. Use ‘Copy to editor’ to copy its data to the editor, where you can pin it.',
			},
		])(
			'shows the execution tooltip for redacted data with canReveal=$canReveal',
			async ({ canReveal, tooltip }) => {
				const { getByTestId } = render({
					displayMode: 'json',
					stubPinButton: false,
					executionStatus: 'success',
					// Pinned data keeps the pin button visible when execution data is redacted.
					pinnedData: [{ json: { message: 'Pinned output' } }],
					redactionInfo: { isRedacted: true, canReveal, reason: 'manual' },
				});
				allowCopyToEditor();

				await userEvent.hover(getByTestId('ndv-pin-data'));
				await waitFor(() =>
					expect(getByTestId('ndv-pin-data')).toHaveAccessibleDescription(tooltip),
				);
			},
		);

		it.each(['route', 'archived', 'environment', 'collaboration'])(
			'shows the read-only tooltip outside executions: %s',
			async (reason) => {
				route.name = VIEWS.WORKFLOW;
				route.meta.readOnlyCanvas = reason === 'route';
				const { getByTestId } = render({ displayMode: 'json', stubPinButton: false });
				if (reason === 'archived') {
					useWorkflowsListStore().addWorkflow(
						createTestWorkflow({ id: 'test-workflow', isArchived: false }),
					);
					workflowDocumentStore.setIsArchived(true);
				}
				if (reason === 'environment') useSourceControlStore().preferences.branchReadOnly = true;
				if (reason === 'collaboration') mockedStore(useCollaborationStore).shouldBeReadOnly = true;

				await userEvent.hover(getByTestId('ndv-pin-data'));
				await waitFor(() =>
					expect(getByTestId('ndv-pin-data')).toHaveAccessibleDescription(
						"You can't change pinned data in this view.",
					),
				);
				expect(getByTestId('ndv-pin-data')).toHaveAttribute('aria-disabled', 'true');
			},
		);
	});

	it('pins data in the unarchived editor document when the cached workflow is archived', async () => {
		const { getByTestId } = render({ displayMode: 'json', stubPinButton: false });
		useWorkflowsListStore().addWorkflow(
			createTestWorkflow({ id: 'test-workflow', isArchived: true }),
		);

		await userEvent.click(getByTestId('ndv-pin-data'));

		await waitFor(() =>
			expect(workflowDocumentStore.pinnedDataByNodeName['Test Node']).toEqual([{ json: {} }]),
		);
	});

	it("should render pin button in output panel disabled when there's binary data", () => {
		const { getByTestId } = render({
			defaultRunItems: [
				{
					json: {},
					binary: {
						data: {
							fileName: 'test.xyz',
							mimeType: 'application/octet-stream',
							data: '',
						},
					},
				},
			],
			displayMode: 'binary',
		});

		expect(getByTestId('ndv-pin-data')).toBeInTheDocument();
		expect(getByTestId('ndv-pin-data')).toHaveAttribute('disabled');
	});

	it('renders edit and pin buttons as matching icon-only buttons', () => {
		const { getByTestId } = render({ displayMode: 'table', stubPinButton: false });
		const editButton = getByTestId('ndv-edit-pinned-data');
		const pinButton = getByTestId('ndv-pin-data');

		for (const button of [editButton, pinButton]) {
			expect(button).toHaveAttribute('data-icon-only', 'true');
			expect(button.querySelector('svg')).toHaveAttribute('height', '12px');
			expect(button.querySelector('svg')).toHaveAttribute('width', '12px');
		}
	});

	it("should not render pin button in input panel when there's binary data", () => {
		const { queryByTestId } = render({
			defaultRunItems: [
				{
					json: {},
					binary: {
						data: {
							fileName: 'test.xyz',
							mimeType: 'application/octet-stream',
							data: '',
						},
					},
				},
			],
			displayMode: 'binary',
			paneType: 'input',
		});

		expect(queryByTestId('ndv-pin-data')).not.toBeInTheDocument();
	});

	it('should render data correctly even when "item.json" has another "json" key', async () => {
		const runItems = [
			{
				json: {
					id: 1,
					name: 'Test 1',
					json: {
						data: 'Json data 1',
					},
				},
			},
			{
				json: {
					id: 2,
					name: 'Test 2',
					json: {
						data: 'Json data 2',
					},
				},
			},
		];
		const { getAllByTestId, getByTestId } = render({
			defaultRunItems: runItems,
			displayMode: 'schema',
		});

		await userEvent.click(getByTestId('ndv-pin-data'));
		await waitFor(() => {
			expect(workflowDocumentStore.pinnedDataByNodeName['Test Node']).toEqual(runItems);
			expect(
				getAllByTestId('run-data-schema-item').map((item) => jsonParse(item.textContent ?? '')),
			).toEqual(runItems.map((item) => item.json));
		});
	});

	describe('registered display modes', () => {
		const FakeMapView = defineComponent(
			(props: RunDataDisplayModeProps) => () =>
				h(
					'div',
					{ 'data-test-id': 'fake-map-view' },
					JSON.stringify({
						names: props.data.map((item) => item.json.name),
						node: props.node.name,
						pane: props.pane,
						runIndex: props.runIndex,
						outputIndex: props.outputIndex,
						search: props.search,
						compact: props.compact,
					}),
				),
			{ props: ['data', 'node', 'pane', 'runIndex', 'outputIndex', 'search', 'compact'] },
		);

		const map = (
			overrides: Partial<RunDataDisplayModeContribution> = {},
		): RunDataDisplayModeContribution => ({
			id: 'map',
			label: () => 'Map',
			icon: 'globe',
			component: FakeMapView,
			canRender: () => true,
			...overrides,
		});

		const items = Array.from({ length: 30 }, (_, index) => ({ json: { name: `Item ${index}` } }));
		const allNames = items.map((item) => item.json.name);

		const viewProps = (element: HTMLElement) =>
			jsonParse<Record<string, unknown>>(element.textContent ?? '');

		beforeEach(() => {
			runDataDisplayModeRegistry.clear();
		});

		afterEach(() => {
			runDataDisplayModeRegistry.clear();
		});

		it('renders the selected mode with the run data props, and keeps pinning', async () => {
			runDataDisplayModeRegistry.register(map());

			const { findByTestId, queryByTestId } = render({
				defaultRunItems: items,
				displayMode: 'map',
			});

			expect(viewProps(await findByTestId('fake-map-view'))).toEqual({
				names: allNames,
				node: 'Test Node',
				pane: 'output',
				runIndex: 0,
				outputIndex: 0,
				search: '',
				compact: false,
			});
			expect(await findByTestId('ndv-pin-data')).toBeInTheDocument();
			expect(queryByTestId('ndv-data-pagination')).not.toBeInTheDocument();
			expect(queryByTestId('ndv-search')).not.toBeInTheDocument();
		});

		it('offers the mode in the select only when canRender is true', async () => {
			runDataDisplayModeRegistry.register(map());
			runDataDisplayModeRegistry.register(map({ id: 'chart', canRender: () => false }));

			const { findByTestId, queryByTestId } = render({
				defaultRunItems: items,
				displayMode: 'table',
			});

			expect(await findByTestId('radio-button-map')).toBeInTheDocument();
			expect(queryByTestId('radio-button-chart')).not.toBeInTheDocument();
		});

		it('renders the pane default, and the panel and the select save nothing, when the mode cannot render the data', async () => {
			runDataDisplayModeRegistry.register(map({ canRender: () => false }));

			const { emitted, findByTestId, queryByTestId } = render({
				defaultRunItems: items,
				displayMode: 'map',
				paneType: 'input',
			});

			expect(await findByTestId('run-data-schema-node')).toBeInTheDocument();
			expect(queryByTestId('fake-map-view')).not.toBeInTheDocument();
			expect(emitted('displayModeChange')).toBeUndefined();
		});

		it('passes the search text and the filtered items to a mode that supports search', async () => {
			runDataDisplayModeRegistry.register(map({ supports: { search: true } }));

			const { findByTestId } = render({ defaultRunItems: items, displayMode: 'map' });

			await userEvent.type(await findByTestId('ndv-search'), 'Item 2');

			await waitFor(async () =>
				expect(viewProps(await findByTestId('fake-map-view'))).toMatchObject({
					search: 'Item 2',
					names: allNames.filter((name) => name.includes('Item 2')),
				}),
			);
		});

		it('ignores search text from another mode in a mode without search support', async () => {
			runDataDisplayModeRegistry.register(map());

			const { emitted, findByTestId, queryByTestId, rerender } = render({
				defaultRunItems: items,
				displayMode: 'table',
			});
			await userEvent.type(await findByTestId('ndv-search'), 'no such item');
			// The search input is debounced. Wait until RunData has the text before switching.
			await waitFor(() => expect(emitted('search')).toContainEqual(['no such item']));

			await rerender({ displayMode: 'map' });

			expect(queryByTestId('ndv-search')).not.toBeInTheDocument();
			expect(viewProps(await findByTestId('fake-map-view'))).toMatchObject({
				search: '',
				names: allNames,
			});
		});

		it('shows a mode that sets autoSelect in the output pane without saving it', async () => {
			runDataDisplayModeRegistry.register(map({ autoSelect: true }));

			const { emitted, findByTestId } = render({ defaultRunItems: items, displayMode: 'table' });

			expect(await findByTestId('fake-map-view')).toBeInTheDocument();
			expect(ndvStore.output.shownDisplayMode).toBe('map');
			expect(emitted('displayModeChange')).toBeUndefined();
		});

		it('saves and shows the mode that the user picks on a node with an automatic mode', async () => {
			runDataDisplayModeRegistry.register(map({ autoSelect: true }));

			const { emitted, findByTestId, queryByTestId } = render({
				defaultRunItems: items,
				displayMode: 'table',
			});
			await findByTestId('fake-map-view');

			await userEvent.click(await findByTestId('radio-button-table'));

			expect(emitted('displayModeChange')).toEqual([['table']]);
			await waitFor(() => expect(queryByTestId('fake-map-view')).not.toBeInTheDocument());
			expect(ndvStore.output.shownDisplayMode).toBe('table');
		});

		it('shows the automatic mode again when another node opens', async () => {
			runDataDisplayModeRegistry.register(map({ autoSelect: true }));
			const otherNode = { ...nodes[0], id: '2' };

			const { findByTestId, queryByTestId, rerender } = render({
				defaultRunItems: items,
				displayMode: 'table',
			});
			await userEvent.click(await findByTestId('radio-button-table'));
			await waitFor(() => expect(queryByTestId('fake-map-view')).not.toBeInTheDocument());

			await rerender({ node: otherNode });

			expect(await findByTestId('fake-map-view')).toBeInTheDocument();
		});

		it('shows a new automatic mode after the user picked a mode on this node', async () => {
			const { findByTestId, rerender } = render({ defaultRunItems: items, displayMode: 'table' });
			await userEvent.click(await findByTestId('radio-button-json'));
			await rerender({ displayMode: 'json' });

			runDataDisplayModeRegistry.register(map({ autoSelect: true }));

			expect(await findByTestId('fake-map-view')).toBeInTheDocument();
		});

		it('offers, auto-selects and renders the HTML module for an HTML node', async () => {
			HtmlDisplayModeModule.runDataDisplayModes?.forEach((mode) =>
				runDataDisplayModeRegistry.register(mode),
			);
			const htmlNode = createTestNode({
				name: 'Test Node',
				type: HTML_NODE_TYPE,
				parameters: { operation: 'generateHtmlTemplate' },
			}) as INodeUi;
			const htmlItems = Array.from({ length: 26 }, (_, index) => ({
				json: { html: `<h1>Item ${index}</h1>` },
			}));

			const { emitted, findByTestId, container, queryByTestId } = render({
				defaultRunItems: htmlItems,
				workflowNodes: [{ ...htmlNode }],
				node: htmlNode,
				displayMode: 'table',
			});

			expect(await findByTestId('radio-button-html')).toHaveTextContent('HTML');
			expect(emitted('displayModeChange')).toBeUndefined();

			await waitFor(() =>
				expect(container.querySelector('iframe.__html-display')).toHaveAttribute(
					'srcdoc',
					'<h1>Item 0</h1>',
				),
			);
			expect(queryByTestId('ndv-data-pagination')).not.toBeInTheDocument();
			expect(queryByTestId('ndv-search')).toBeInTheDocument();
		});
	});

	describe('AI-simulated output', () => {
		const simulatedItems = [{ json: { id: 'msg_1' } }];

		beforeEach(() => {
			confirmMock.mockReset();
		});

		it('labels output as simulated when the displayed execution marked the node', async () => {
			const { getByTestId, queryByTestId } = render({
				defaultRunItems: simulatedItems,
				displayMode: 'table',
			});

			expect(queryByTestId('ndv-ai-simulated-data-callout')).not.toBeInTheDocument();

			// The Instance AI preview registers provenance for the displayed execution.
			useAiSimulatedExecutionsStore().markSimulatedNodes('test-exec-id', ['Test Node']);

			await waitFor(() => expect(getByTestId('ndv-ai-simulated-data-callout')).toBeInTheDocument());
		});

		it('does not label supplied historical executions, whose id is unknown', async () => {
			// Standalone hosts (agents log viewers) pass a different execution as a
			// prop; keying provenance off the active execution would mislabel it.
			const { queryByTestId } = render({
				displayMode: 'table',
				workflowExecutionProp: createRunExecutionData({
					resultData: {
						runData: {
							'Test Node': [
								{
									startTime: Date.now(),
									executionIndex: 0,
									executionTime: 1,
									data: { main: [simulatedItems] },
									source: [null],
								},
							],
						},
					},
				}),
			});

			useAiSimulatedExecutionsStore().markSimulatedNodes('test-exec-id', ['Test Node']);

			await waitFor(() =>
				expect(queryByTestId('ndv-ai-simulated-data-callout')).not.toBeInTheDocument(),
			);
		});

		it('does not label output of nodes the execution did not mark', async () => {
			const { queryByTestId } = render({
				defaultRunItems: simulatedItems,
				displayMode: 'table',
			});

			useAiSimulatedExecutionsStore().markSimulatedNodes('test-exec-id', ['Other Node']);

			await waitFor(() =>
				expect(queryByTestId('ndv-ai-simulated-data-callout')).not.toBeInTheDocument(),
			);
		});

		it('does not pin simulated output when the confirmation is declined', async () => {
			confirmMock.mockResolvedValueOnce('cancel');
			const { getByTestId } = render({
				defaultRunItems: simulatedItems,
				displayMode: 'table',
			});
			useAiSimulatedExecutionsStore().markSimulatedNodes('test-exec-id', ['Test Node']);
			await waitFor(() => expect(getByTestId('ndv-ai-simulated-data-callout')).toBeInTheDocument());

			await userEvent.click(getByTestId('ndv-pin-data'));

			expect(confirmMock).toHaveBeenCalledTimes(1);
			expect(workflowDocumentStore.pinnedDataByNodeName['Test Node']).toBeUndefined();
		});

		it('pins simulated output after explicit confirmation', async () => {
			confirmMock.mockResolvedValueOnce(MODAL_CONFIRM);
			const { getByTestId } = render({
				defaultRunItems: simulatedItems,
				displayMode: 'table',
			});
			useAiSimulatedExecutionsStore().markSimulatedNodes('test-exec-id', ['Test Node']);
			await waitFor(() => expect(getByTestId('ndv-ai-simulated-data-callout')).toBeInTheDocument());

			await userEvent.click(getByTestId('ndv-pin-data'));

			expect(confirmMock).toHaveBeenCalledTimes(1);
			await waitFor(() =>
				expect(workflowDocumentStore.pinnedDataByNodeName['Test Node']).toEqual(simulatedItems),
			);
		});

		it('pins non-simulated output without asking for confirmation', async () => {
			const { getByTestId } = render({
				defaultRunItems: simulatedItems,
				displayMode: 'table',
			});

			await userEvent.click(getByTestId('ndv-pin-data'));

			expect(confirmMock).not.toHaveBeenCalled();
			await waitFor(() =>
				expect(workflowDocumentStore.pinnedDataByNodeName['Test Node']).toEqual(simulatedItems),
			);
		});
	});

	it('should render only download buttons for PDFs', async () => {
		const { getByTestId, queryByTestId } = render({
			defaultRunItems: [
				{
					json: {},
					binary: {
						data: {
							fileName: 'test.pdf',
							fileType: 'pdf',
							mimeType: 'application/pdf',
							data: '',
						},
					},
				},
			],
			displayMode: 'binary',
		});

		await waitFor(() => {
			expect(queryByTestId('ndv-view-binary-data')).not.toBeInTheDocument();
			expect(getByTestId('ndv-download-binary-data')).toBeInTheDocument();
			expect(getByTestId('ndv-binary-data_0')).toBeInTheDocument();
		});
	});

	it('should render view and download buttons for JPEGs', async () => {
		const { getByTestId } = render({
			defaultRunItems: [
				{
					json: {},
					binary: {
						data: {
							fileName: 'test.jpg',
							fileType: 'image',
							mimeType: 'image/jpeg',
							data: '',
						},
					},
				},
			],
			displayMode: 'binary',
		});

		await waitFor(() => {
			expect(getByTestId('ndv-view-binary-data')).toBeInTheDocument();
			expect(getByTestId('ndv-download-binary-data')).toBeInTheDocument();
			expect(getByTestId('ndv-binary-data_0')).toBeInTheDocument();
		});
	});

	it('should not render a view button for unknown content-type', async () => {
		const { getByTestId, queryByTestId } = render({
			defaultRunItems: [
				{
					json: {},
					binary: {
						data: {
							fileName: 'test.xyz',
							mimeType: 'application/octet-stream',
							data: '',
						},
					},
				},
			],
			displayMode: 'binary',
		});

		await waitFor(() => {
			expect(queryByTestId('ndv-view-binary-data')).not.toBeInTheDocument();
			expect(getByTestId('ndv-download-binary-data')).toBeInTheDocument();
			expect(getByTestId('ndv-binary-data_0')).toBeInTheDocument();
		});
	});

	it('should not render pin data button when there is no output data', async () => {
		const { queryByTestId } = render({ defaultRunItems: [], displayMode: 'table' });
		expect(queryByTestId('ndv-pin-data')).not.toBeInTheDocument();
	});

	it('should not disable pin data button when data is pinned [ADO-3143]', async () => {
		const { getByTestId } = render({
			defaultRunItems: [],
			displayMode: 'table',
			pinnedData: [{ json: { name: 'Test' } }],
		});
		const pinDataButton = getByTestId('ndv-pin-data');
		expect(pinDataButton).not.toBeDisabled();
	});

	it('keeps the unpin link when the pin button is disabled', () => {
		const { getByTestId } = render({
			defaultRunItems: [],
			displayMode: 'table',
			pinnedData: [{ json: { name: 'Test' } }],
			paneType: 'output',
			disablePin: true,
		});

		expect(getByTestId('ndv-unpin-data')).toBeInTheDocument();
	});

	it('should render callout when data is pinned in output panel', async () => {
		const { getByTestId } = render({
			defaultRunItems: [],
			displayMode: 'table',
			pinnedData: [{ json: { name: 'Test' } }],
			paneType: 'output',
		});
		const pinnedDataCallout = getByTestId('ndv-pinned-data-callout');
		expect(pinnedDataCallout).toBeInTheDocument();
	});

	it('should not render callout when data is pinned in input panel', async () => {
		const { queryByTestId } = render({
			defaultRunItems: [],
			displayMode: 'table',
			pinnedData: [{ json: { name: 'Test' } }],
			paneType: 'input',
		});
		const pinnedDataCallout = queryByTestId('ndv-pinned-data-callout');
		expect(pinnedDataCallout).not.toBeInTheDocument();
	});

	it('should enable pin data button when data is not pinned', async () => {
		const { getByTestId } = render({
			defaultRunItems: [{ json: { name: 'Test' } }],
			displayMode: 'table',
		});
		const pinDataButton = getByTestId('ndv-pin-data');
		expect(pinDataButton).toBeEnabled();
	});

	it('should not render pagination on binary tab', async () => {
		const { queryByTestId } = render({
			defaultRunItems: Array.from({ length: 11 }).map((_, i) => ({
				json: {
					data: {
						id: i,
						name: `Test ${i}`,
					},
				},
				binary: {
					data: {
						a: 'b',
						data: '',
						mimeType: '',
					},
				},
			})),
			displayMode: 'binary',
		});
		expect(queryByTestId('ndv-data-pagination')).not.toBeInTheDocument();
	});

	it('should render pagination with binary data on non-binary tab', async () => {
		const { getByTestId, findByTestId } = render({
			defaultRunItems: Array.from({ length: 26 }).map((_, i) => ({
				json: {
					data: {
						id: i,
						name: `Test ${i}`,
					},
				},
				binary: {
					data: {
						a: 'b',
						data: '',
						mimeType: '',
					},
				},
			})),
			displayMode: 'json',
		});
		await userEvent.click(await findByTestId('radio-button-json'));
		expect(getByTestId('ndv-data-pagination')).toBeInTheDocument();
	});

	it('goes back to the last page when a new run has fewer pages', async () => {
		const items = (length: number) =>
			Array.from({ length }, (_, id) => ({ json: { id: `item-${id}` } }));
		const { getByTestId, findByText } = render({
			defaultRunItems: items(100),
			displayMode: 'json',
		});

		await userEvent.click(within(getByTestId('ndv-data-pagination')).getByText('4'));
		expect(await findByText('"item-75"')).toBeInTheDocument();

		const executionStateStore = useWorkflowExecutionStateStore(
			createWorkflowDocumentId(workflowsStore.workflowId),
		);
		executionStateStore.setWorkflowExecutionData(
			createTestWorkflowExecutionResponse({
				status: 'success',
				data: createRunExecutionData({
					resultData: {
						runData: {
							'Test Node': [
								{
									startTime: 0,
									executionIndex: 0,
									executionTime: 1,
									data: { main: [items(50)] },
									source: [null],
								},
							],
						},
					},
				}),
			}),
		);

		expect(await findByText('"item-25"')).toBeInTheDocument();
		expect(
			within(getByTestId('ndv-data-pagination')).getAllByTestId('pagination-item'),
		).toHaveLength(2);
	});

	describe('automatic built-in display modes', () => {
		const binaryItem = {
			json: {},
			binary: { data: { fileName: 'test.txt', mimeType: 'text/plain', data: '' } },
		};

		it('shows binary data without saving the binary mode', async () => {
			const { emitted, findByTestId } = render({
				defaultRunItems: [binaryItem],
				displayMode: 'table',
			});

			expect(await findByTestId('ndv-binary-data_0')).toBeInTheDocument();
			expect(ndvStore.output.shownDisplayMode).toBe('binary');
			expect(emitted('displayModeChange')).toBeUndefined();
		});

		it('shows the pane default when the saved binary mode has no binary data', async () => {
			const { emitted, findByTestId } = render({
				defaultRunItems: [{ json: { id: 1 } }],
				displayMode: 'binary',
			});

			expect(await findByTestId('radio-button-table')).toHaveAttribute('data-state', 'checked');
			expect(ndvStore.output.shownDisplayMode).toBe('table');
			expect(emitted('displayModeChange')).toBeUndefined();
		});

		it('shows the pane default when the saved rendered mode has no AI content', async () => {
			const { emitted, findByTestId } = render({
				defaultRunItems: [{ json: { id: 1 } }],
				displayMode: 'ai',
			});

			expect(await findByTestId('radio-button-table')).toHaveAttribute('data-state', 'checked');
			expect(ndvStore.output.shownDisplayMode).toBe('table');
			expect(emitted('displayModeChange')).toBeUndefined();
		});

		it('shows AI content without saving the rendered mode', async () => {
			const modelNode = {
				...nodes[0],
				type: OPEN_AI_CHAT_MODEL_NODE_TYPE,
				typeVersion: 1,
			} as INodeUi;

			const { emitted, findByTestId } = render({
				runs: [
					{
						startTime: Date.now(),
						executionIndex: 0,
						executionTime: 1,
						source: [null],
						data: { ai_languageModel: [[{ json: { response: { messages: ['Hello'] } } }]] },
					},
				],
				workflowNodes: [{ ...modelNode }],
				node: modelNode,
				displayMode: 'table',
			});

			expect(await findByTestId('radio-button-ai')).toHaveAttribute('data-state', 'checked');
			expect(ndvStore.output.shownDisplayMode).toBe('ai');
			expect(emitted('displayModeChange')).toBeUndefined();
		});
	});

	it('should render sub-execution link in header', async () => {
		const metadata: ITaskMetadata = {
			subExecution: {
				workflowId: 'xyz',
				executionId: '123',
			},
			subExecutionsCount: 1,
		};
		const { getByTestId } = render({
			defaultRunItems: [
				{
					json: {},
				},
			],
			displayMode: 'table',
			paneType: 'output',
			metadata,
		});

		expect(getByTestId('related-execution-link')).toBeInTheDocument();
		expect(getByTestId('related-execution-link')).toHaveTextContent('View sub-execution');
		expect(resolveRelatedExecutionUrl).toHaveBeenCalledWith(metadata);
		expect(getByTestId('related-execution-link')).toHaveAttribute('href', MOCK_EXECUTION_URL);

		expect(getByTestId('ndv-items-count')).toHaveTextContent('1 item, 1 sub-execution');

		getByTestId('related-execution-link').click();
		expect(trackOpeningRelatedExecution).toHaveBeenCalledWith(metadata, 'table');
	});

	it('should render parent-execution link in header', async () => {
		const metadata: ITaskMetadata = {
			parentExecution: {
				workflowId: 'xyz',
				executionId: '123',
			},
		};
		const { getByTestId } = render({
			defaultRunItems: [
				{
					json: {},
				},
			],
			displayMode: 'table',
			paneType: 'output',
			metadata,
		});

		expect(getByTestId('related-execution-link')).toBeInTheDocument();
		expect(getByTestId('related-execution-link')).toHaveTextContent('View parent execution');
		expect(resolveRelatedExecutionUrl).toHaveBeenCalledWith(metadata);
		expect(getByTestId('related-execution-link')).toHaveAttribute('href', MOCK_EXECUTION_URL);

		expect(getByTestId('ndv-items-count')).toHaveTextContent('1 item');

		getByTestId('related-execution-link').click();
		expect(trackOpeningRelatedExecution).toHaveBeenCalledWith(metadata, 'table');
	});

	it('should render sub-execution link in header with multiple items', async () => {
		const metadata: ITaskMetadata = {
			subExecution: {
				workflowId: 'xyz',
				executionId: '123',
			},
			subExecutionsCount: 3,
		};
		const { getByTestId } = render({
			defaultRunItems: [
				{
					json: {},
				},
				{
					json: {},
				},
			],
			displayMode: 'json',
			paneType: 'output',
			metadata,
		});

		expect(getByTestId('related-execution-link')).toBeInTheDocument();
		expect(getByTestId('related-execution-link')).toHaveTextContent('View sub-execution 123');
		expect(resolveRelatedExecutionUrl).toHaveBeenCalledWith(metadata);
		expect(getByTestId('related-execution-link')).toHaveAttribute('href', MOCK_EXECUTION_URL);

		expect(getByTestId('ndv-items-count')).toHaveTextContent('2 items, 3 sub-executions');

		getByTestId('related-execution-link').click();
		expect(trackOpeningRelatedExecution).toHaveBeenCalledWith(metadata, 'json');
	});

	it('should render sub-execution link in header with multiple runs', async () => {
		const metadata: ITaskMetadata = {
			subExecution: {
				workflowId: 'xyz',
				executionId: '123',
			},
			subExecutionsCount: 3,
		};
		const { getByTestId, queryByTestId } = render({
			runs: [
				{
					startTime: Date.now(),
					executionIndex: 0,
					executionTime: 1,
					data: {
						main: [[{ json: {} }]],
					},
					source: [null],
					metadata,
				},
				{
					startTime: Date.now(),
					executionIndex: 1,
					executionTime: 1,
					data: {
						main: [[{ json: {} }]],
					},
					source: [null],
					metadata,
				},
			],
			displayMode: 'json',
			paneType: 'output',
			metadata,
		});

		expect(getByTestId('related-execution-link')).toBeInTheDocument();
		expect(getByTestId('related-execution-link')).toHaveTextContent('View sub-execution 123');

		expect(queryByTestId('ndv-items-count')).not.toBeInTheDocument();
		expect(getByTestId('run-selector')).toBeInTheDocument();

		getByTestId('related-execution-link').click();
		expect(trackOpeningRelatedExecution).toHaveBeenCalledWith(metadata, 'json');
	});

	it('should render sub-execution link in header with sub-node error', async () => {
		const metadata = {
			subExecution: {
				workflowId: 'xyz',
				executionId: '123',
			},
			subExecutionsCount: 1,
		};

		const { getByTestId } = render({
			defaultRunItems: [
				{
					json: {},
				},
			],
			displayMode: 'table',
			paneType: 'output',
			runs: [
				{
					hints: [],
					startTime: 1737643696893,
					executionIndex: 0,
					executionTime: 2,
					source: [
						{
							previousNode: 'When clicking ‘Execute workflow’',
						},
					],
					executionStatus: 'error',
					error: {
						level: 'error',
						errorResponse: {
							...metadata.subExecution,
						},
					} as never,
				},
			],
		});

		expect(getByTestId('related-execution-link')).toBeInTheDocument();
		expect(getByTestId('related-execution-link')).toHaveTextContent('View sub-execution');
		expect(resolveRelatedExecutionUrl).toHaveBeenCalledWith(metadata);
		expect(getByTestId('related-execution-link')).toHaveAttribute('href', MOCK_EXECUTION_URL);

		expect(getByTestId('ndv-items-count')).toHaveTextContent(
			'1 item, 1 sub-execution View sub-execution',
		);

		getByTestId('related-execution-link').click();
		expect(trackOpeningRelatedExecution).toHaveBeenCalledWith(metadata, 'table');
	});

	it('should render input selector when input node has error', async () => {
		const testNodes = [
			{
				id: '1',
				name: 'When clicking ‘Execute workflow’',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [80, -180],
				disabled: false,
				parameters: { notice: '' },
			},
			{
				id: '2',
				name: 'Edit Fields',
				type: 'n8n-nodes-base.set',
				parameters: {
					mode: 'manual',
					duplicateItem: false,
					assignments: {
						_custom: { type: 'reactive', stateTypeName: 'Reactive', value: {} },
					},
					includeOtherFields: false,
					options: {},
				},
				typeVersion: 3.4,
				position: [500, -180],
			},
			{
				id: '3',
				name: 'Test Node',
				type: 'n8n-nodes-base.code',
				parameters: {
					mode: 'runOnceForAllItems',
					language: 'javaScript',
					jsCode: "throw Error('yo')",
					notice: '',
				},
				typeVersion: 2,
				position: [300, -180],
				issues: {
					_custom: {
						type: 'reactive',
						stateTypeName: 'Reactive',
						value: { execution: true },
					},
				},
			},
		] as INodeUi[];

		const { getByTestId } = render({
			workflowNodes: testNodes,
			runs: [
				{
					hints: [],
					startTime: 1737643696893,
					executionTime: 2,
					source: [
						{
							previousNode: 'When clicking ‘Execute workflow’',
						},
					],
					executionStatus: 'error',
					// @ts-expect-error allow missing properties in test
					error: {
						level: 'error',
						tags: {
							packageName: 'nodes-base',
						},
						description: null,
						lineNumber: 1,
						node: {
							type: 'n8n-nodes-base.code',
							typeVersion: 2,
							position: [300, -180],
							id: 'e41f12e0-d178-4294-8748-da5a6a531be6',
							name: 'Test Node',
							parameters: {
								mode: 'runOnceForAllItems',
								language: 'javaScript',
								jsCode: "throw Error('yo')",
								notice: '',
							},
						},
						message: 'yo [line 1]',
						stack: 'Error: yo\n n8n/packages/core/src/execution-engine/workflow-execute.ts:2066:11',
					},
				},
			],
			defaultRunItems: [
				{
					hints: [],
					startTime: 1737641598215,
					executionTime: 3,
					// @ts-expect-error allow missing properties in test
					source: [{ previousNode: 'Execute Workflow Trigger' }],
					executionStatus: 'error',
					// @ts-expect-error allow missing properties in test
					error: {
						level: 'error',
						tags: { packageName: 'nodes-base' },
						description: null,
						lineNumber: 1,
						node: {
							id: 'e41f12e0-d178-4294-8748-da5a6a531be6',
							name: 'Test Node',
							type: 'n8n-nodes-base.code',
							typeVersion: 2,
							position: [300, -180],
							parameters: {
								mode: 'runOnceForAllItems',
								language: 'javaScript',
								jsCode: "throw Error('yo')",
								notice: '',
							},
						},
						message: 'yo [line 1]',
						stack: 'Error: yo\n n8n/packages/core/src/execution-engine/workflow-execute.ts:2066:11',
					},
				},
			],
		});
		expect(getByTestId('ndv-items-count')).toBeInTheDocument();
	});

	describe('enterEditMode with previous execution data', () => {
		beforeEach(() => {
			// Reset mocks before each test
			vi.clearAllMocks();
		});

		it('should use previous execution data when no input data exists', async () => {
			const lastSuccessfulExecution = {
				id: '456',
				finished: true,
				mode: 'manual' as const,
				startedAt: new Date(),
				data: {
					resultData: {
						runData: {
							'Test Node': [
								{
									startTime: Date.now(),
									executionIndex: 0,
									executionTime: 1,
									data: {
										main: [[{ json: { previousData: 'test value' } }]],
									},
									source: [null],
								},
							],
						},
					},
				},
			};

			const { getByTitle } = render({
				defaultRunItems: [],
				displayMode: 'table',
				lastSuccessfulExecution,
				paneType: 'output',
			});

			// Find the edit button by its title
			const editButton = getByTitle('Edit Output');
			expect(editButton).toBeInTheDocument();

			// Click the edit button to trigger enterEditMode
			await userEvent.click(editButton);

			await waitFor(() => {
				// Verify that the ndvStore was called with edit mode enabled
				expect(ndvStore.setOutputPanelEditModeEnabled).toHaveBeenCalledWith(true);
				expect(ndvStore.setOutputPanelEditModeValue).toHaveBeenCalled();

				// Get the actual data that was set
				const mockCalls = (ndvStore.setOutputPanelEditModeValue as ReturnType<typeof vi.fn>).mock
					.calls;
				expect(mockCalls.length).toBeGreaterThan(0);
				const setValueCall = mockCalls[0][0];
				// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, n8n-local-rules/no-uncaught-json-parse
				const parsedData = JSON.parse(setValueCall);

				// Verify it contains the previous execution data
				expect(parsedData).toEqual([{ previousData: 'test value' }]);
			});
		});

		it('should not use previous execution data when input data exists', async () => {
			const lastSuccessfulExecution = {
				id: '456',
				finished: true,
				mode: 'manual' as const,
				startedAt: new Date(),
				data: {
					resultData: {
						runData: {
							'Test Node': [
								{
									startTime: Date.now(),
									executionIndex: 0,
									executionTime: 1,
									data: {
										main: [[{ json: { previousData: 'should not be used' } }]],
									},
									source: [null],
								},
							],
						},
					},
				},
			};

			const { getByTitle } = render({
				defaultRunItems: [{ json: { currentData: 'should be used' } }],
				displayMode: 'table',
				lastSuccessfulExecution,
				paneType: 'output',
			});

			// Find the edit button by its title
			const editButton = getByTitle('Edit Output');

			// Click the edit button
			await userEvent.click(editButton);

			await waitFor(() => {
				// Verify that the current data is used, not the previous execution data
				const mockCalls = (ndvStore.setOutputPanelEditModeValue as ReturnType<typeof vi.fn>).mock
					.calls;
				expect(mockCalls.length).toBeGreaterThan(0);
				const setValueCall = mockCalls[0][0];
				// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, n8n-local-rules/no-uncaught-json-parse
				const parsedData = JSON.parse(setValueCall);

				// Should use current data, not previous
				expect(parsedData).toEqual([{ currentData: 'should be used' }]);
				expect(parsedData).not.toEqual([{ previousData: 'should not be used' }]);
			});
		});

		it('does not open the edit mode when the panel closes during the wait', async () => {
			const { getByTitle, unmount } = render({
				defaultRunItems: [],
				displayMode: 'table',
				paneType: 'output',
			});
			const { promise, resolve } = Promise.withResolvers<void>();
			workflowsStore.waitForLastSuccessfulExecution.mockReturnValue(promise);

			await userEvent.click(getByTitle('Edit Output'));
			unmount();
			resolve();
			await flushPromises();

			expect(ndvStore.setOutputPanelEditModeEnabled).not.toHaveBeenCalled();
		});

		it('opens the edit mode once when the user clicks again during the wait', async () => {
			const { getByTitle } = render({
				defaultRunItems: [],
				displayMode: 'table',
				paneType: 'output',
			});
			const first = Promise.withResolvers<void>();
			workflowsStore.waitForLastSuccessfulExecution
				.mockReturnValueOnce(first.promise)
				.mockResolvedValueOnce(undefined);

			await userEvent.click(getByTitle('Edit Output'));
			await userEvent.click(getByTitle('Edit Output'));
			await flushPromises();
			expect(ndvStore.setOutputPanelEditModeValue).toHaveBeenCalledTimes(1);

			first.resolve();
			await flushPromises();
			expect(ndvStore.setOutputPanelEditModeValue).toHaveBeenCalledTimes(1);
		});

		it('should use DUMMY_PIN_DATA when no input data and no previous execution', async () => {
			const { getByTitle } = render({
				defaultRunItems: [],
				displayMode: 'table',
				paneType: 'output',
			});

			// Find the edit button by its title
			const editButton = getByTitle('Edit Output');

			// Click the edit button
			await userEvent.click(editButton);

			await waitFor(() => {
				// Verify that DUMMY_PIN_DATA is used
				expect(ndvStore.setOutputPanelEditModeEnabled).toHaveBeenCalledWith(true);
				expect(ndvStore.setOutputPanelEditModeValue).toHaveBeenCalled();

				const mockCalls = (ndvStore.setOutputPanelEditModeValue as ReturnType<typeof vi.fn>).mock
					.calls;
				expect(mockCalls.length).toBeGreaterThan(0);
				const setValueCall = mockCalls[0][0];
				// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, n8n-local-rules/no-uncaught-json-parse
				const parsedData = JSON.parse(setValueCall);

				// Should contain DUMMY_PIN_DATA structure (array with sample object)
				expect(Array.isArray(parsedData)).toBe(true);
				expect(parsedData.length).toBeGreaterThan(0);
			});
		});
	});

	describe('schema view with lastSuccessfulExecution', () => {
		beforeEach(() => {
			// Reset mocks before each test
			vi.clearAllMocks();
		});

		it('should pass preview-execution prop with lastSuccessfulExecution to schema component', async () => {
			const lastSuccessfulExecution = {
				id: '456',
				finished: true,
				mode: 'manual' as const,
				startedAt: new Date(),
				data: {
					resultData: {
						runData: {
							'Test Node': [
								{
									startTime: Date.now(),
									executionIndex: 0,
									executionTime: 1,
									data: {
										main: [[{ json: { schemaData: 'from previous execution' } }]],
									},
									source: [null],
								},
							],
						},
					},
				},
			};

			const { getByTestId } = render({
				displayMode: 'schema',
				runs: [],
				lastSuccessfulExecution,
				paneType: 'input',
			});

			// Wait for the schema component to be rendered
			await waitFor(() => {
				// Find the schema component by its data-test-id
				const schemaComponent = getByTestId('run-data-schema-node');
				expect(schemaComponent).toBeInTheDocument();

				// The stub component receives the preview-execution prop and binds it as an attribute
				// Verify it's present (the value would be '[object Object]' in the DOM)
				expect(schemaComponent.getAttribute('preview-execution')).toBeTruthy();
			});
		});

		it('should pass preview-execution prop when both current data and lastSuccessfulExecution exist', async () => {
			const lastSuccessfulExecution = {
				id: '456',
				finished: true,
				mode: 'manual' as const,
				startedAt: new Date(),
				data: {
					resultData: {
						runData: {
							'Test Node': [
								{
									startTime: Date.now(),
									executionIndex: 0,
									executionTime: 1,
									data: {
										main: [[{ json: { previewData: 'value from last execution' } }]],
									},
									source: [null],
								},
							],
						},
					},
				},
			};

			const { getByTestId } = render({
				defaultRunItems: [{ json: { currentData: 'current execution data' } }],
				displayMode: 'schema',
				lastSuccessfulExecution,
				paneType: 'input',
			});

			// Wait for the schema component to be rendered
			await waitFor(() => {
				const schemaComponent = getByTestId('run-data-schema-node');
				expect(schemaComponent).toBeInTheDocument();

				// Verify the preview-execution prop is passed even when current data exists
				expect(schemaComponent.getAttribute('preview-execution')).toBeTruthy();
			});
		});

		it('should not pass preview-execution prop when lastSuccessfulExecution is not provided', async () => {
			const { getByTestId } = render({
				defaultRunItems: [{ json: { currentData: 'data from current run' } }],
				displayMode: 'schema',
				paneType: 'input',
			});

			// Wait for the schema component to be rendered
			await waitFor(() => {
				const schemaComponent = getByTestId('run-data-schema-node');
				expect(schemaComponent).toBeInTheDocument();

				// When there's no lastSuccessfulExecution, the prop should not be set or be null/undefined
				// The attribute will either not exist or be an empty/null value
				const previewExecution = schemaComponent.getAttribute('preview-execution');
				expect(
					previewExecution === null || previewExecution === '' || previewExecution === 'null',
				).toBe(true);
			});
		});
	});

	describe('computed properties for branch handling', () => {
		it('no run selector when no run data exists', () => {
			const { container } = render({
				displayMode: 'json',
				runs: [],
			});

			// Component instance checks would need to be done differently in Vue 3
			// For now, we verify the behavior through the UI
			expect(container.querySelector('.run-selector')).not.toBeInTheDocument();
		});

		it('Show run selector when branch switch is shown (with all runs)', async () => {
			// Create multiple runs with data in different outputs
			const multipleRuns = [
				{
					startTime: Date.now(),
					executionIndex: 0,
					executionTime: 1,
					data: {
						main: [
							[{ json: { value: 1 } }], // output 0
							[{ json: { value: 2 } }], // output 1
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
							[{ json: { value: 3 } }], // output 0
							[], // output 1 empty
						],
					},
					source: [null],
				},
				{
					startTime: Date.now(),
					executionIndex: 2,
					executionTime: 1,
					data: {
						main: [
							[], // output 0 empty
							[{ json: { value: 4 } }], // output 1
						],
					},
					source: [null],
				},
			];

			const { getByTestId, findAllByTestId } = render({
				displayMode: 'json',
				runs: multipleRuns,
			});

			// When there are multiple branches and outputs, the run selector should be visible
			const runSelector = getByTestId('run-selector');
			expect(runSelector).toBeInTheDocument();

			const runSelectorOptionsCount = await findAllByTestId('run-selection-option');
			expect(runSelectorOptionsCount.length).toBe(3);
		});

		it('Show run selector when there is no branch selector (only runs for branch with data)', async () => {
			// Create multiple runs with data in different outputs
			const multipleRuns = [
				{
					startTime: Date.now(),
					executionIndex: 0,
					executionTime: 1,
					data: {
						main: [
							[{ json: { value: 1 } }], // output 0
							[{ json: { value: 2 } }], // output 1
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
							[{ json: { value: 3 } }], // output 0
							[], // output 1 empty
						],
					},
					source: [null],
				},
				{
					startTime: Date.now(),
					executionIndex: 2,
					executionTime: 1,
					data: {
						main: [
							[], // output 0 empty
							[{ json: { value: 4 } }], // output 1
						],
					},
					source: [null],
				},
			];

			const { getByTestId, findAllByTestId } = render({
				displayMode: 'json',
				runs: multipleRuns,
				overrideOutputs: [1],
			});

			// Should show run selector since there are multiple runs
			const runSelector = getByTestId('run-selector');
			expect(runSelector).toBeInTheDocument();

			const runSelectorOptionsCount = await findAllByTestId('run-selection-option');
			expect(runSelectorOptionsCount.length).toBe(2);
		});
	});

	describe('hasRunError behavior', () => {
		it('should not show error view in input panel even when workflow run has error', async () => {
			// This test verifies that hasRunError is false for input panels.
			// Without the !isPaneTypeInput check, the input panel would incorrectly
			// show the NodeErrorView instead of normal data/schema.
			const { queryByTestId, getByTestId } = render({
				displayMode: 'schema',
				paneType: 'input',
				runs: [
					{
						startTime: Date.now(),
						executionIndex: 0,
						executionTime: 1,
						data: {
							main: [[{ json: { test: 'data' } }]],
						},
						source: [null],
						error: {
							level: 'error',
							message: 'Test error message',
							node: {
								name: 'Test Node',
								type: 'n8n-nodes-base.set',
								typeVersion: 3,
								position: [0, 0],
							},
						} as never,
					},
				],
			});

			// The error view should NOT be shown in input panel
			// If hasRunError incorrectly returns true for input panels,
			// NodeErrorView would be rendered instead of the schema
			expect(queryByTestId('node-error-view')).not.toBeInTheDocument();

			// Schema view should be shown instead
			await waitFor(() => {
				expect(getByTestId('run-data-schema-node')).toBeInTheDocument();
			});
		});

		it('should show error view in output panel when workflow run has error', async () => {
			// This test verifies that hasRunError is true for output panels with errors.
			const { getByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				runs: [
					{
						startTime: Date.now(),
						executionIndex: 0,
						executionTime: 1,
						data: {
							main: [[{ json: { test: 'data' } }]],
						},
						source: [null],
						error: {
							level: 'error',
							message: 'Test error message',
							node: {
								name: 'Test Node',
								type: 'n8n-nodes-base.set',
								typeVersion: 3,
								position: [0, 0],
							},
						} as never,
					},
				],
			});

			// The error view SHOULD be shown in output panel
			await waitFor(() => {
				expect(getByTestId('node-error-view')).toBeInTheDocument();
			});
		});
	});

	describe('run data ownership', () => {
		const erroringRun: ITaskData = {
			startTime: Date.now(),
			executionIndex: 0,
			executionTime: 1,
			data: { main: [[{ json: { test: 'data' } }]] },
			source: [null],
			error: {
				level: 'error',
				message: 'Test error message',
				node: {
					name: 'Test Node',
					type: SET_NODE_TYPE,
					typeVersion: 3,
					position: [0, 0],
					id: 'executed-node',
					parameters: {},
				},
				timestamp: Date.now(),
				functionality: 'regular',
				description: null,
				context: {},
				cause: undefined,
				messages: [],
				name: 'NodeOperationError',
			} as unknown as ITaskData['error'],
		};

		it('shows the error for the node that recorded it', async () => {
			const { getByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				nodeId: 'executed-node',
				executionNodes: [createTestNode({ id: 'executed-node', name: 'Test Node' }) as INodeUi],
				runs: [erroringRun],
			});

			await waitFor(() => {
				expect(getByTestId('node-error-view')).toBeInTheDocument();
			});
		});

		it('does not show the error on a different node that reuses the name', async () => {
			const { queryByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				// Same name as the executed node, but a node the execution never ran.
				nodeId: 'added-after-the-run',
				executionNodes: [createTestNode({ id: 'executed-node', name: 'Test Node' }) as INodeUi],
				runs: [erroringRun],
			});

			await waitFor(() => {
				expect(queryByTestId('node-error-view')).not.toBeInTheDocument();
			});
		});

		it('falls back to the name when the execution recorded no nodes', async () => {
			const { getByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				nodeId: 'any-id',
				// No `executionNodes`: nothing to resolve an id against.
				runs: [erroringRun],
			});

			await waitFor(() => {
				expect(getByTestId('node-error-view')).toBeInTheDocument();
			});
		});

		it('falls back to the name for a supplied historical execution', async () => {
			const { getByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				nodeId: 'added-after-the-run',
				executionNodes: [createTestNode({ id: 'executed-node', name: 'Test Node' }) as INodeUi],
				workflowExecutionProp: createRunExecutionData({
					resultData: { runData: { 'Test Node': [erroringRun] } },
				}),
			});

			await waitFor(() => {
				expect(getByTestId('node-error-view')).toBeInTheDocument();
			});
		});

		const binaryItems: INodeExecutionData[] = [
			{
				json: {},
				binary: {
					data: {
						fileName: 'test.pdf',
						fileType: 'pdf',
						mimeType: 'application/pdf',
						data: '',
					},
				},
			},
		];

		it('shows the binary data for the node that recorded it', async () => {
			const { getByTestId } = render({
				displayMode: 'binary',
				paneType: 'output',
				nodeId: 'executed-node',
				executionNodes: [createTestNode({ id: 'executed-node', name: 'Test Node' }) as INodeUi],
				defaultRunItems: binaryItems,
			});

			await waitFor(() => {
				expect(getByTestId('ndv-binary-data_0')).toBeInTheDocument();
			});
		});

		it('does not show the binary data on a different node that reuses the name', async () => {
			const { queryByTestId } = render({
				displayMode: 'binary',
				paneType: 'output',
				nodeId: 'added-after-the-run',
				executionNodes: [createTestNode({ id: 'executed-node', name: 'Test Node' }) as INodeUi],
				defaultRunItems: binaryItems,
			});

			await waitFor(() => {
				expect(queryByTestId('ndv-binary-data_0')).not.toBeInTheDocument();
			});
		});
	});

	describe('schema view with mixed execution states', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should show schema view when some upstream nodes are executed', async () => {
			// Setup: Create a scenario where one upstream node has executed, another hasn't
			const lastSuccessfulExecution = {
				id: '456',
				finished: true,
				mode: 'manual' as const,
				startedAt: new Date(),
				data: {
					resultData: {
						runData: {
							'Executed Node': [
								{
									startTime: Date.now(),
									executionIndex: 0,
									executionTime: 1,
									data: {
										main: [[{ json: { test: 'executed data' } }]],
									},
									source: [null],
									executionStatus: 'success' as const,
								},
							],
						},
					},
				},
			};

			const { getByTestId } = render({
				displayMode: 'schema',
				runs: [], // Current node hasn't run
				lastSuccessfulExecution,
				paneType: 'input',
			});

			await waitFor(() => {
				const schemaComponent = getByTestId('run-data-schema-node');
				expect(schemaComponent).toBeInTheDocument();
			});
		});

		it('should show empty state when all upstream nodes are unexecuted', async () => {
			const { container } = render({
				displayMode: 'schema',
				runs: [],
				paneType: 'input',
			});

			expect(
				container.querySelector('[data-test-id="run-data-schema-node"]'),
			).not.toBeInTheDocument();
		});

		it('should show schema view with lastSuccessfulExecution when current node not executed but upstream has data', async () => {
			const lastSuccessfulExecution = {
				id: '123',
				finished: true,
				mode: 'manual' as const,
				startedAt: new Date(),
				data: {
					resultData: {
						runData: {
							'Upstream Node': [
								{
									startTime: Date.now(),
									executionIndex: 0,
									executionTime: 1,
									data: {
										main: [[{ json: { value: 'from previous run' } }]],
									},
									source: [null],
									executionStatus: 'success' as const,
								},
							],
						},
					},
				},
			};

			const { getByTestId } = render({
				displayMode: 'schema',
				runs: [],
				lastSuccessfulExecution,
				paneType: 'input',
			});

			await waitFor(() => {
				const schemaComponent = getByTestId('run-data-schema-node');
				expect(schemaComponent).toBeInTheDocument();
				expect(schemaComponent.getAttribute('preview-execution')).toBeTruthy();
			});
		});
	});

	describe('redacted execution state', () => {
		it('should render data-redacted slot when execution is redacted and node has run', () => {
			const { queryByTestId } = render({
				defaultRunItems: [{ json: {} }],
				displayMode: 'table',
				redactionInfo: { isRedacted: true, reason: 'workflow_redaction_policy', canReveal: true },
			});

			expect(queryByTestId('data-redacted-slot')).toBeInTheDocument();
		});

		it('should NOT render data-redacted slot when execution is not redacted', () => {
			const { queryByTestId } = render({
				defaultRunItems: [{ json: { name: 'Test' } }],
				displayMode: 'table',
			});

			expect(queryByTestId('data-redacted-slot')).not.toBeInTheDocument();
		});

		it('should show pinned data instead of redacted state when data is pinned', () => {
			const { queryByTestId } = render({
				defaultRunItems: [{ json: {} }],
				displayMode: 'table',
				pinnedData: [{ json: { name: 'Pinned' } }],
				redactionInfo: { isRedacted: true, reason: 'workflow_redaction_policy', canReveal: true },
			});

			// Pinned data takes priority — redacted slot should NOT render
			expect(queryByTestId('data-redacted-slot')).not.toBeInTheDocument();
		});

		it('should render data-redacted slot with dynamic_credentials reason', () => {
			const { queryByTestId } = render({
				defaultRunItems: [{ json: {} }],
				displayMode: 'table',
				redactionInfo: { isRedacted: true, reason: 'dynamic_credentials', canReveal: false },
			});

			expect(queryByTestId('data-redacted-slot')).toBeInTheDocument();
		});

		it('should hide edit button when execution is redacted', () => {
			const { queryByTestId } = render({
				defaultRunItems: [{ json: {} }],
				displayMode: 'table',
				redactionInfo: { isRedacted: true, reason: 'workflow_redaction_policy', canReveal: true },
			});

			expect(queryByTestId('ndv-edit-pinned-data')).not.toBeInTheDocument();
		});

		it('should show error view instead of redacted state when node has run error', () => {
			const { queryByTestId, getByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				runs: [
					{
						startTime: Date.now(),
						executionIndex: 0,
						executionTime: 1,
						data: {
							main: [[{ json: {} }]],
						},
						source: [null],
						error: {
							level: 'error',
							message: 'Test error',
							node: {
								name: 'Test Node',
								type: 'n8n-nodes-base.set',
								typeVersion: 3,
								position: [0, 0],
							},
						} as never,
					},
				],
				redactionInfo: { isRedacted: true, reason: 'workflow_redaction_policy', canReveal: true },
			});

			// Error takes priority over redacted state
			expect(queryByTestId('data-redacted-slot')).not.toBeInTheDocument();
			expect(getByTestId('node-error-view')).toBeInTheDocument();
		});

		it('should show redacted error state when redactedError is present but error is absent', () => {
			const { queryByTestId, getByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				runs: [
					{
						startTime: Date.now(),
						executionIndex: 0,
						executionTime: 1,
						data: {
							main: [[{ json: {} }]],
						},
						source: [null],
						redactedError: { type: 'NodeApiError', httpCode: '500' },
					},
				],
				redactionInfo: { isRedacted: true, reason: 'workflow_redaction_policy', canReveal: true },
			});

			// Redacted error shows error state, not generic redacted state
			expect(queryByTestId('data-redacted-slot')).not.toBeInTheDocument();
			expect(queryByTestId('node-error-view')).not.toBeInTheDocument();
			expect(getByTestId('ndv-redacted-error')).toBeInTheDocument();
		});
	});

	describe('trimmed execution data placeholder', () => {
		const trimmedItems = [
			{
				json: { [TRIMMED_TASK_DATA_CONNECTIONS_KEY]: true },
				pairedItem: { item: 0 },
			},
		];
		const trimmedRun = {
			startTime: Date.now(),
			executionIndex: 0,
			executionTime: 1,
			data: { main: [trimmedItems] },
			source: [null],
		} as unknown as ITaskData;

		it('shows the loading spinner for trimmed data while the workflow execution is still running', () => {
			const { getByTestId } = render({
				displayMode: 'json',
				runs: [trimmedRun],
				executionStatus: 'running',
			});

			expect(getByTestId('ndv-trimmed-loading')).toBeInTheDocument();
		});

		it('shows the recovery state with an unpin button for trimmed pinned data after the workflow execution finished', () => {
			const { getByTestId, queryByTestId } = render({
				displayMode: 'json',
				runs: [trimmedRun],
				pinnedData: [
					{
						json: { [TRIMMED_TASK_DATA_CONNECTIONS_KEY]: true },
						pairedItem: { item: 0 },
					},
				],
				executionStatus: 'success',
			});

			expect(queryByTestId('ndv-trimmed-loading')).not.toBeInTheDocument();
			expect(getByTestId('ndv-trimmed-corrupted')).toBeInTheDocument();
			expect(getByTestId('ndv-trimmed-corrupted-unpin')).toBeInTheDocument();
		});

		it('shows the recovery state without an unpin button for trimmed data that is not pinned', () => {
			const { getByTestId, queryByTestId } = render({
				displayMode: 'json',
				runs: [trimmedRun],
				executionStatus: 'success',
			});

			expect(queryByTestId('ndv-trimmed-loading')).not.toBeInTheDocument();
			expect(getByTestId('ndv-trimmed-corrupted')).toBeInTheDocument();
			expect(queryByTestId('ndv-trimmed-corrupted-unpin')).not.toBeInTheDocument();
		});

		it('shows the data of the shown run while another node is trimmed', () => {
			const { getByTestId, queryByTestId } = render({
				displayMode: 'json',
				defaultRunItems: [{ json: { value: 'live' } }],
				otherNodeRuns: [trimmedRun],
				executionStatus: 'running',
			});

			expect(queryByTestId('ndv-trimmed-loading')).not.toBeInTheDocument();
			expect(queryByTestId('ndv-trimmed-corrupted')).not.toBeInTheDocument();
			expect(getByTestId('ndv-items-count')).toHaveTextContent('1 item');
		});

		it('shows the loading state in the schema view while a displayed parent node is trimmed', () => {
			const { getByTestId } = render({
				displayMode: 'schema',
				paneType: 'input',
				defaultRunItems: [{ json: { value: 'live' } }],
				otherNodeRuns: [trimmedRun],
				executionStatus: 'running',
				inputNodes: [
					{ name: 'Test Node', indicies: [], depth: 1 },
					{ name: 'Other Node', indicies: [], depth: 2 },
				],
			});

			expect(getByTestId('ndv-trimmed-loading')).toBeInTheDocument();
		});

		it('shows the schema in the input panel when an older run of a parent is trimmed and its latest run has data', async () => {
			const { queryByTestId, findByTestId } = render({
				displayMode: 'schema',
				paneType: 'input',
				defaultRunItems: [{ json: { value: 'live' } }],
				otherNodeRuns: [trimmedRun, { ...trimmedRun, data: { main: [[{ json: { value: 1 } }]] } }],
				executionStatus: 'running',
				inputNodes: [
					{ name: 'Test Node', indicies: [], depth: 1 },
					{ name: 'Other Node', indicies: [], depth: 2 },
				],
			});

			expect(queryByTestId('ndv-trimmed-loading')).not.toBeInTheDocument();
			expect(await findByTestId('run-data-schema-node')).toBeInTheDocument();
		});

		it('shows the loading state in the input panel when the latest run of a parent is trimmed', () => {
			const { getByTestId } = render({
				displayMode: 'schema',
				paneType: 'input',
				defaultRunItems: [{ json: { value: 'live' } }],
				otherNodeRuns: [{ ...trimmedRun, data: { main: [[{ json: { value: 1 } }]] } }, trimmedRun],
				executionStatus: 'running',
				inputNodes: [
					{ name: 'Test Node', indicies: [], depth: 1 },
					{ name: 'Other Node', indicies: [], depth: 2 },
				],
			});

			expect(getByTestId('ndv-trimmed-loading')).toBeInTheDocument();
		});

		it('judges a parent with two outputs on the run its connected output shows', () => {
			// The latest run is trimmed on output 0 and has no items on output 1, so
			// the schema shows the older run for output 1.
			const latestRun = {
				...trimmedRun,
				data: { main: [trimmedItems, []] },
			};
			const olderRun = {
				...trimmedRun,
				data: { main: [[{ json: { value: 0 } }], [{ json: { value: 1 } }]] },
			};
			const renderWithIndexes = (indicies: number[]) =>
				render({
					displayMode: 'schema',
					paneType: 'input',
					defaultRunItems: [{ json: { value: 'live' } }],
					otherNodeRuns: [olderRun, latestRun],
					executionStatus: 'running',
					inputNodes: [
						{ name: 'Test Node', indicies: [], depth: 1 },
						{ name: 'Other Node', indicies, depth: 2 },
					],
				});

			const connectedToOutput1 = renderWithIndexes([1]);
			expect(connectedToOutput1.queryByTestId('ndv-trimmed-loading')).not.toBeInTheDocument();
			connectedToOutput1.unmount();

			const connectedToOutput0 = renderWithIndexes([0]);
			expect(connectedToOutput0.getByTestId('ndv-trimmed-loading')).toBeInTheDocument();
		});

		describe('fill from the execution', () => {
			const V2_ID = '019a3b2c-4d5e-7f60-8a1b-2c3d4e5f6a7b';
			const fetchedItems = [{ json: { value: 'fetched' } }, { json: { value: 'fetched 2' } }];
			const fetchedRun = {
				startTime: Date.now(),
				executionIndex: 0,
				executionTime: 1,
				data: { main: [fetchedItems] },
				source: [null],
			} as unknown as ITaskData;
			const otherNode = createTestNode({
				id: '2',
				name: 'Other Node',
				type: SET_NODE_TYPE,
				position: [0, 0],
				parameters: {},
			});

			beforeEach(() => {
				vi.useFakeTimers();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('fetches once after the delay and shows the items when mounted on a trimmed engine v2 run', async () => {
				const { getAllByTestId, queryByTestId, getByTestId } = render({
					displayMode: 'schema',
					runs: [trimmedRun],
					executionStatus: 'running',
					activeExecutionId: V2_ID,
					fetchedRunData: { 'Test Node': [fetchedRun] },
				});

				expect(getByTestId('ndv-trimmed-loading')).toBeInTheDocument();
				await vi.advanceTimersByTimeAsync(TRIMMED_RUN_DATA_FILL_DELAY / 2);
				expect(workflowsStore.fetchExecutionDataById).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(TRIMMED_RUN_DATA_FILL_DELAY / 2);
				await flushPromises();
				expect(workflowsStore.fetchExecutionDataById).toHaveBeenCalledTimes(1);
				expect(workflowsStore.fetchExecutionDataById).toHaveBeenCalledWith(V2_ID);

				expect(queryByTestId('ndv-trimmed-loading')).not.toBeInTheDocument();
				expect(getByTestId('ndv-items-count')).toHaveTextContent('2 items');
				expect(
					getAllByTestId('run-data-schema-item').map((item) => jsonParse(item.textContent ?? '')),
				).toEqual(fetchedItems.map((item) => item.json));
			});

			it('restarts the delay and fetches once after a switch from one trimmed node to another', async () => {
				const rendered = render({
					displayMode: 'schema',
					runs: [trimmedRun],
					executionStatus: 'running',
					activeExecutionId: V2_ID,
					otherNodeRuns: [trimmedRun],
					fetchedRunData: { 'Test Node': [fetchedRun], 'Other Node': [fetchedRun] },
				});

				await vi.advanceTimersByTimeAsync(TRIMMED_RUN_DATA_FILL_DELAY / 2);
				await rendered.rerender({ node: otherNode });
				expect(rendered.getByTestId('ndv-trimmed-loading')).toBeInTheDocument();

				// The delay of the first node would end here.
				await vi.advanceTimersByTimeAsync(TRIMMED_RUN_DATA_FILL_DELAY / 2);
				expect(workflowsStore.fetchExecutionDataById).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(TRIMMED_RUN_DATA_FILL_DELAY / 2);
				await flushPromises();
				expect(workflowsStore.fetchExecutionDataById).toHaveBeenCalledTimes(1);
				expect(rendered.queryByTestId('ndv-trimmed-loading')).not.toBeInTheDocument();
			});

			it('does not fetch for a numeric execution ID', async () => {
				const { getByTestId } = render({
					displayMode: 'json',
					runs: [trimmedRun],
					executionStatus: 'running',
					activeExecutionId: '123',
					fetchedRunData: { 'Test Node': [fetchedRun] },
				});

				await vi.advanceTimersByTimeAsync(TRIMMED_RUN_DATA_FILL_DELAY * 2);
				await flushPromises();

				expect(workflowsStore.fetchExecutionDataById).not.toHaveBeenCalled();
				expect(getByTestId('ndv-trimmed-loading')).toBeInTheDocument();
			});
		});
	});

	describe('node hints', () => {
		it('should tell next to the error why the Gateway credits backup did not help', () => {
			const { getByText, getByTestId } = render({
				displayMode: 'table',
				paneType: 'output',
				runs: [
					{
						startTime: 0,
						executionIndex: 0,
						executionTime: 1,
						source: [null],
						executionStatus: 'error',
						error: new NodeOperationError(nodes[0], 'Authorization failed'),
						metadata: {
							gatewayCreditsFallback: {
								nodes: [],
								ownFailure: 'noCredits',
							},
						},
					},
				],
			});

			expect(
				getByText(/Gateway credits backup not used. You don't have enough Gateway credits left/),
			).toBeInTheDocument();
			expect(getByTestId('node-error-view')).toBeInTheDocument();
		});

		it("should render a location:'ndv' hint only in the output pane", () => {
			const hints: NodeHint[] = [{ message: 'NDV hint', location: 'ndv' }];

			const inputPane = render({
				displayMode: 'table',
				nodeTypeHints: hints,
				paneType: 'input',
			});

			expect(inputPane.queryByText('NDV hint')).not.toBeInTheDocument();
			inputPane.unmount();

			const outputPane = render({
				displayMode: 'table',
				nodeTypeHints: hints,
				paneType: 'output',
			});

			expect(outputPane.getByText('NDV hint')).toBeInTheDocument();
		});

		it("should keep displaying a location:'ndv' beforeExecution hint after the node has run", () => {
			const { getByText } = render({
				displayMode: 'table',
				nodeTypeHints: [
					{ message: 'Config hint', location: 'ndv', whenToDisplay: 'beforeExecution' },
				],
				paneType: 'output',
			});

			expect(getByText('Config hint')).toBeInTheDocument();
		});

		it('should hide a beforeExecution hint without location after the node has run', () => {
			const { queryByText } = render({
				displayMode: 'table',
				nodeTypeHints: [{ message: 'Before-run hint', whenToDisplay: 'beforeExecution' }],
				paneType: 'output',
			});

			expect(queryByText('Before-run hint')).not.toBeInTheDocument();
		});

		it('should display a beforeExecution hint without location before the node has run', () => {
			const { getByText } = render({
				displayMode: 'table',
				nodeTypeHints: [{ message: 'Before-run hint', whenToDisplay: 'beforeExecution' }],
				paneType: 'output',
				withRunData: false,
			});

			expect(getByText('Before-run hint')).toBeInTheDocument();
		});

		it("should render location:'inputPane' and location:'outputPane' hints only in their pane", () => {
			const hints: NodeHint[] = [
				{ message: 'Input pane hint', location: 'inputPane' },
				{ message: 'Output pane hint', location: 'outputPane' },
			];

			const inputPane = render({
				displayMode: 'table',
				nodeTypeHints: hints,
				paneType: 'input',
			});

			expect(inputPane.getByText('Input pane hint')).toBeInTheDocument();
			expect(inputPane.queryByText('Output pane hint')).not.toBeInTheDocument();
			inputPane.unmount();

			const outputPane = render({
				displayMode: 'table',
				nodeTypeHints: hints,
				paneType: 'output',
			});

			expect(outputPane.getByText('Output pane hint')).toBeInTheDocument();
			expect(outputPane.queryByText('Input pane hint')).not.toBeInTheDocument();
		});

		it('should render every hint inside the hints container, which caps their height', () => {
			const { getByTestId, getAllByTestId } = render({
				displayMode: 'table',
				nodeTypeHints: [
					{ message: 'First hint', location: 'outputPane' },
					{ message: 'Second hint', location: 'outputPane' },
				],
				paneType: 'output',
			});

			const hintsContainer = getByTestId('run-data-hints');

			expect(within(hintsContainer).getAllByTestId('node-hint')).toHaveLength(2);
			expect(getAllByTestId('node-hint')).toHaveLength(2);
			expect(hintsContainer).toHaveClass('hints');
		});

		it('should hide an afterExecution hint before the node has run', () => {
			const { queryByText } = render({
				displayMode: 'table',
				nodeTypeHints: [{ message: 'After-run hint', whenToDisplay: 'afterExecution' }],
				paneType: 'output',
				withRunData: false,
			});

			expect(queryByText('After-run hint')).not.toBeInTheDocument();
		});
	});

	// Default values for the render function
	const nodes = [
		{
			id: '1',
			typeVersion: 3,
			name: 'Test Node',
			position: [0, 0],
			type: SET_NODE_TYPE,
			parameters: {},
		},
	] as INodeUi[];

	const render = ({
		defaultRunItems,
		workflowId,
		workflowNodes = nodes,
		displayMode = 'html',
		pinnedData,
		paneType = 'output',
		metadata,
		runs,
		overrideOutputs,
		lastSuccessfulExecution,
		redactionInfo,
		executionStatus,
		nodeTypeHints,
		withRunData = true,
		workflowExecutionProp,
		nodeId,
		executionNodes,
		activeExecutionId,
		otherNodeRuns,
		fetchedRunData,
		inputNodes,
		stubPinButton = true,
		node,
		disablePin = false,
	}: {
		defaultRunItems?: INodeExecutionData[];
		workflowId?: string;
		workflowNodes?: INodeUi[];
		displayMode: IRunDataDisplayMode;
		pinnedData?: INodeExecutionData[];
		paneType?: NodePanelType;
		metadata?: ITaskMetadata;
		runs?: ITaskData[];
		overrideOutputs?: number[];
		redactionInfo?: { isRedacted: boolean; reason: string; canReveal: boolean };
		executionStatus?: ExecutionStatus;
		nodeTypeHints?: NodeHint[];
		withRunData?: boolean;
		/** Supplied historical execution data, as standalone hosts pass it. */
		workflowExecutionProp?: IRunExecutionData;
		/** Id of the node under test, to make it differ from the executed one. */
		nodeId?: string;
		/** Nodes the execution recorded running. Omit for an execution with no snapshot. */
		executionNodes?: INodeUi[];
		/** Makes the execution the active one, with this id. Omit for a displayed execution. */
		activeExecutionId?: string;
		/** Runs of a second node, `Other Node`, in the same execution. */
		otherNodeRuns?: ITaskData[];
		/** Run data that `fetchExecutionDataById` resolves with. */
		fetchedRunData?: IRunData;
		/** The parent nodes that the input panel's schema view shows. */
		inputNodes?: IConnectedNode[];
		stubPinButton?: boolean;
		node?: INodeUi;
		disablePin?: boolean;
		lastSuccessfulExecution?: {
			id: string;
			finished: boolean;
			mode: 'manual' | 'trigger';
			startedAt: Date;
			data: {
				resultData: {
					runData: Record<string, ITaskData[]>;
				};
			};
		};
	}) => {
		const defaultRun: ITaskData = {
			startTime: Date.now(),
			executionIndex: 0,
			executionTime: 1,
			data: {
				main: [defaultRunItems ?? [{ json: {} }]],
			},
			source: [null],
			metadata,
		};

		const testWorkflowId = workflowId ?? 'test-workflow';
		const pinia = createTestingPinia({
			stubActions: false,
			initialState: {
				[STORES.SETTINGS]: SETTINGS_STORE_DEFAULT_STATE,
				[getNDVStoreId(createWorkflowDocumentId(testWorkflowId))]: {
					activeNodeName: 'Test Node',
				},
				[STORES.WORKFLOWS]: {
					workflow: {
						workflowNodes,
					},
				},
			},
		});

		setActivePinia(pinia);

		nodeTypesStore = mockedStore(useNodeTypesStore);
		workflowsStore = mockedStore(useWorkflowsStore);
		schemaPreviewStore = mockedStore(useSchemaPreviewStore);
		workflowsStore.setWorkflowId(testWorkflowId);
		workflowsStore.fetchExecutionDataById = vi
			.fn()
			.mockResolvedValue(
				fetchedRunData ? { data: { resultData: { runData: fetchedRunData } } } : null,
			);
		ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId(testWorkflowId));

		nodeTypesStore.setNodeTypes(
			nodeTypeHints
				? defaultNodeDescriptions.map((description) =>
						description.name === SET_NODE_TYPE
							? { ...description, hints: nodeTypeHints }
							: description,
					)
				: defaultNodeDescriptions,
		);
		workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(testWorkflowId));
		vi.spyOn(workflowDocumentStore, 'getNodeByName').mockReturnValue(workflowNodes[0]);

		// Mock ndvStore methods
		ndvStore.setOutputPanelEditModeEnabled = vi.fn();
		ndvStore.setOutputPanelEditModeValue = vi.fn();

		const executionStateStore = useWorkflowExecutionStateStore(
			createWorkflowDocumentId(workflowsStore.workflowId),
		);
		executionStateStore.setWorkflowExecutionData(
			createTestWorkflowExecutionResponse({
				...(activeExecutionId ? { id: activeExecutionId } : {}),
				mode: 'trigger',
				status: executionStatus ?? 'success',
				...(executionNodes ? { workflowData: createTestWorkflow({ nodes: executionNodes }) } : {}),
				data: createRunExecutionData({
					resultData: {
						runData: withRunData
							? {
									'Test Node': runs ?? [defaultRun],
									...(otherNodeRuns ? { 'Other Node': otherNodeRuns } : {}),
								}
							: {},
					},
					...(redactionInfo ? { redactionInfo } : {}),
				}),
			}),
		);
		if (activeExecutionId) {
			executionStateStore.setActiveExecutionId(activeExecutionId);
		}

		if (lastSuccessfulExecution) {
			useWorkflowExecutionStateStore(
				createWorkflowDocumentId(workflowsStore.workflowId),
			).setLastSuccessfulExecution(lastSuccessfulExecution as IExecutionResponse);
		}

		if (pinnedData) {
			workflowDocumentStore.pinNodeData('Test Node', pinnedData);
		}

		schemaPreviewStore.getSchemaPreview = vi.fn().mockResolvedValue({});

		return createComponentRenderer(RunData, {
			props: {
				workflowObject: createTestWorkflowObject({
					id: workflowId,
					nodes: workflowNodes,
					nodeTypes: createMockNodeTypes({
						...defaultNodeTypes,
						[HTML_NODE_TYPE]: mockLoadedNodeType(HTML_NODE_TYPE),
					}),
				}),
				displayMode,
				...(workflowExecutionProp ? { workflowExecution: workflowExecutionProp } : {}),
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => workflowId ?? 'test-workflow'),
				},
				stubs: {
					RunDataPinButton: stubPinButton
						? {
								template:
									'<button data-test-id="ndv-pin-data" @click="$emit(\'togglePinData\')"></button>',
							}
						: false,
					NodeErrorView: { template: '<div data-test-id="node-error-view"></div>' },
					// Stub the async wrapper before Vue loads the schema module.
					LazyRunDataSchema: {
						template: `
							<div data-test-id="run-data-schema-node" :preview-execution="previewExecution">
								<div v-for="(item, index) in data" :key="index" data-test-id="run-data-schema-item">
									{{ item }}
								</div>
							</div>
						`,
						props: [
							'data',
							'previewExecution',
							'nodes',
							'mappingEnabled',
							'node',
							'search',
							'distanceFromActive',
							'runIndex',
							'totalRuns',
							'compact',
							'truncateLimit',
						],
					},
				},
			},
		})({
			props: {
				node:
					node ??
					createTestNode({
						id: nodeId ?? '1',
						name: 'Test Node',
						type: SET_NODE_TYPE,
						position: [0, 0],
						parameters: {},
					}),
				nodes: inputNodes ?? [{ name: 'Test Node', indicies: [], depth: 1 }],
				runIndex: 0,
				paneType,
				isExecuting: false,
				mappingEnabled: true,
				distanceFromActive: 0,
				executingMessage: '',
				noDataInBranchMessage: '',
				overrideOutputs,
				disablePin,
			},
			slots: {
				'data-redacted': '<div data-test-id="data-redacted-slot">Data is redacted</div>',
				'redacted-error': '<div data-test-id="redacted-error-slot">Error data is redacted</div>',
			},
			pinia,
		});
	};
});
