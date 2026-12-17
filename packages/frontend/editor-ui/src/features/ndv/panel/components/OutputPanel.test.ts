import {
	createTestNode,
	createTestTaskData,
	createTestWorkflow,
	createTestWorkflowExecutionResponse,
	defaultNodeDescriptions,
	mockNodeTypeDescription,
} from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { AGENT_NODE_TYPE, SET_NODE_TYPE } from '@/app/constants';
import { WorkflowDocumentStoreKey, WorkflowIdKey } from '@/app/constants/injectionKeys';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useI18n } from '@n8n/i18n';
import { createTestingPinia } from '@pinia/testing';
import { waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import {
	createRunExecutionData,
	type IRunData,
	NodeConnectionTypes,
	NodeOperationError,
} from 'n8n-workflow';
import { computed, shallowRef } from 'vue';
import OutputPanel from './OutputPanel.vue';

vi.mock('vue-router', () => ({
	useRouter: () => ({}),
	useRoute: () => ({ meta: {}, params: {} }),
	RouterLink: vi.fn(),
}));

describe('OutputPanel redaction cause', () => {
	const i18n = useI18n();

	afterEach(async () => {
		await vi.dynamicImportSettled();
	});

	it.each([false, true])(
		'shows the credential cause without a sharing action (redactedError=%s)',
		(redactedError) => {
			const pinia = createTestingPinia({ stubActions: false });
			const node = createTestNode({ name: 'Gmail' });
			const workflow = createTestWorkflow({ nodes: [node] });
			const documentId = createWorkflowDocumentId(workflow.id);
			const documentStore = useWorkflowDocumentStore(documentId);
			documentStore.hydrate(workflow);
			useNDVStore(documentId).setActiveNodeName(node.name, 'other');
			useWorkflowExecutionStateStore(documentId).setWorkflowExecutionData(
				createTestWorkflowExecutionResponse({
					workflowData: workflow,
					data: createRunExecutionData({
						resultData: {
							runData: {
								[node.name]: [
									createTestTaskData({
										data: { main: [[]] },
										...(redactedError ? { redactedError: { type: 'NodeApiError' } } : {}),
									}),
								],
							},
						},
						redactionInfo: {
							isRedacted: true,
							reason: 'credential_inaccessible',
							canReveal: false,
							credentialIds: ['gmail-credential'],
						},
					}),
				}),
			);

			const { getByTestId, queryByTestId } = createComponentRenderer(OutputPanel, {
				pinia,
				props: { runIndex: 0, pushRef: 'pushRef', displayMode: 'schema', isReadOnly: true },
				global: {
					provide: {
						[WorkflowIdKey as symbol]: computed(() => workflow.id),
						[WorkflowDocumentStoreKey as symbol]: shallowRef(documentStore),
					},
				},
			})();

			expect(getByTestId('ndv-data-redacted')).toHaveTextContent(
				i18n.baseText('ndv.redacted.shareCredential.description'),
			);
			expect(getByTestId('ndv-data-redacted')).not.toHaveTextContent(
				i18n.baseText('ndv.redacted.noPermission.description'),
			);
			expect(queryByTestId('redacted-data-share-credential')).not.toBeInTheDocument();
			expect(queryByTestId('ndv-reveal-redacted-data')).not.toBeInTheDocument();
			expect(queryByTestId('ndv-redacted-error') !== null).toBe(redactedError);
		},
	);
});

describe('OutputPanel read-only actions (GOV-117)', () => {
	afterEach(async () => {
		await vi.dynamicImportSettled();
	});

	function renderOutputPanel(isReadOnly: boolean, withPinnedData = false) {
		const pinia = createTestingPinia({ stubActions: false });
		const node = createTestNode({ name: 'Set', type: SET_NODE_TYPE });
		const workflow = createTestWorkflow({
			nodes: [node],
			...(withPinnedData ? { pinData: { [node.name]: [{ json: { name: 'Pinned' } }] } } : {}),
		});
		const documentId = createWorkflowDocumentId(workflow.id);
		const documentStore = useWorkflowDocumentStore(documentId);
		documentStore.hydrate(workflow);
		useNodeTypesStore().setNodeTypes(defaultNodeDescriptions);
		useNDVStore(documentId).setActiveNodeName(node.name, 'other');
		useWorkflowExecutionStateStore(documentId).setWorkflowExecutionData(
			createTestWorkflowExecutionResponse({
				workflowData: workflow,
				data: createRunExecutionData({
					resultData: {
						runData: {
							[node.name]: [createTestTaskData(), createTestTaskData()],
						},
					},
				}),
			}),
		);

		return createComponentRenderer(OutputPanel, {
			pinia,
			props: { runIndex: 0, pushRef: 'pushRef', displayMode: 'schema', isReadOnly },
			global: {
				provide: {
					[WorkflowIdKey as symbol]: computed(() => workflow.id),
					[WorkflowDocumentStoreKey as symbol]: shallowRef(documentStore),
				},
			},
		})();
	}

	it('keeps pin and edit available when the NDV can change the workflow', () => {
		const { getByTestId } = renderOutputPanel(false);

		expect(getByTestId('ndv-edit-pinned-data')).toBeEnabled();
		expect(getByTestId('ndv-pin-data')).toBeEnabled();
		expect(getByTestId('run-selector')).toBeInTheDocument();
	});

	it('hides pin and edit when the NDV is read-only and keeps run browsing', () => {
		const { getByTestId, queryByTestId } = renderOutputPanel(true);

		expect(queryByTestId('ndv-edit-pinned-data')).not.toBeInTheDocument();
		expect(queryByTestId('ndv-pin-data')).not.toBeInTheDocument();
		expect(getByTestId('run-selector')).toBeInTheDocument();
	});

	it('keeps the pinned-data notice and hides unpin when the NDV is read-only', () => {
		const { getByTestId, queryByTestId } = renderOutputPanel(true, true);

		expect(getByTestId('ndv-pinned-data-callout')).toBeInTheDocument();
		expect(queryByTestId('ndv-unpin-data')).not.toBeInTheDocument();
	});

	it('offers unpin when the NDV can change pinned data', () => {
		const { getByTestId } = renderOutputPanel(false, true);

		expect(getByTestId('ndv-unpin-data')).toBeInTheDocument();
	});
});

describe('OutputPanel unused tool notice', () => {
	const notice = useI18n().baseText('ndv.output.noToolUsedInfo');
	const agent = createTestNode({ name: 'AI Agent', type: AGENT_NODE_TYPE });
	const tool = createTestNode({
		name: 'Calculator',
		type: '@n8n/n8n-nodes-langchain.toolCalculator',
	});

	afterEach(async () => {
		await vi.dynamicImportSettled();
	});

	function renderAgentWithTool(runData?: IRunData) {
		const pinia = createTestingPinia({ stubActions: false });
		const workflow = createTestWorkflow({
			nodes: [agent, tool],
			connections: {
				[tool.name]: {
					[NodeConnectionTypes.AiTool]: [
						[{ node: agent.name, type: NodeConnectionTypes.AiTool, index: 0 }],
					],
				},
			},
		});
		const documentId = createWorkflowDocumentId(workflow.id);
		const documentStore = useWorkflowDocumentStore(documentId);
		documentStore.hydrate(workflow);
		useNDVStore(documentId).setActiveNodeName(agent.name, 'other');

		if (runData) {
			useWorkflowExecutionStateStore(documentId).setWorkflowExecutionData(
				createTestWorkflowExecutionResponse({
					workflowData: workflow,
					status: 'success',
					data: createRunExecutionData({ resultData: { runData } }),
				}),
			);
		}

		return createComponentRenderer(OutputPanel, {
			pinia,
			props: { runIndex: 0, pushRef: 'pushRef', displayMode: 'schema' },
			global: {
				provide: {
					[WorkflowIdKey as symbol]: computed(() => workflow.id),
					[WorkflowDocumentStoreKey as symbol]: shallowRef(documentStore),
				},
			},
		})();
	}

	it('hides the notice before the agent runs', () => {
		const { getByText, queryByText } = renderAgentWithTool();

		expect(getByText('No output data')).toBeVisible();
		expect(queryByText(notice)).not.toBeInTheDocument();
	});

	it('shows the notice when the agent did not use its connected tool', () => {
		const { getByText } = renderAgentWithTool({ [agent.name]: [createTestTaskData()] });

		expect(getByText(notice)).toBeVisible();
	});

	it('hides the notice when the agent used its connected tool', () => {
		const { getByTestId, queryByText } = renderAgentWithTool({
			[agent.name]: [createTestTaskData()],
			[tool.name]: [createTestTaskData({ data: { [NodeConnectionTypes.AiTool]: [[]] } })],
		});

		expect(getByTestId('node-run-status-success')).toBeVisible();
		expect(queryByText(notice)).not.toBeInTheDocument();
	});
});

describe('OutputPanel AI logs tab on error', () => {
	const MEMORY_NODE_NAME = 'Postgres Chat Memory';
	const MEMORY_NODE_TYPE = '@n8n/n8n-nodes-langchain.memoryPostgresChat';

	afterEach(async () => {
		await flushPromises();
		await vi.dynamicImportSettled();
	});

	function createAgentWorkflowFixture() {
		const agentNode = createTestNode({ name: 'AI Agent', type: AGENT_NODE_TYPE });
		const memoryNode = createTestNode({ name: MEMORY_NODE_NAME, type: MEMORY_NODE_TYPE });
		const workflow = createTestWorkflow({
			nodes: [agentNode, memoryNode],
			connections: {
				[MEMORY_NODE_NAME]: {
					[NodeConnectionTypes.AiMemory]: [
						[{ node: agentNode.name, type: NodeConnectionTypes.AiMemory, index: 0 }],
					],
				},
			},
		});

		const erroredExecution = createTestWorkflowExecutionResponse({
			workflowData: workflow,
			status: 'error',
			data: createRunExecutionData({
				resultData: {
					lastNodeExecuted: agentNode.name,
					runData: {
						[agentNode.name]: [
							createTestTaskData({
								executionIndex: 0,
								executionStatus: 'error',
								error: new NodeOperationError(memoryNode, `Error in sub-node ${MEMORY_NODE_NAME}`, {
									description: 'The service refused the connection - perhaps it is offline',
									functionality: 'configuration-node',
								}),
							}),
						],
						[MEMORY_NODE_NAME]: [
							createTestTaskData({
								executionIndex: 1,
								executionStatus: 'error',
								source: [{ previousNode: agentNode.name, previousNodeRun: 0 }],
								error: new NodeOperationError(
									memoryNode,
									'The service refused the connection - perhaps it is offline',
								),
								data: {
									[NodeConnectionTypes.AiMemory]: [[]],
								},
							}),
						],
					},
				},
			}),
		});

		const successfulExecution = createTestWorkflowExecutionResponse({
			workflowData: workflow,
			status: 'success',
			data: createRunExecutionData({
				resultData: {
					lastNodeExecuted: agentNode.name,
					runData: {
						[agentNode.name]: [
							createTestTaskData({
								executionIndex: 0,
								executionStatus: 'success',
								data: { main: [[{ json: { output: 'Hello' } }]] },
							}),
						],
						[MEMORY_NODE_NAME]: [
							createTestTaskData({
								executionIndex: 1,
								executionStatus: 'success',
								source: [{ previousNode: agentNode.name, previousNodeRun: 0 }],
								data: { [NodeConnectionTypes.AiMemory]: [[{ json: { messages: [] } }]] },
							}),
						],
					},
				},
			}),
		});

		return { agentNode, memoryNode, workflow, erroredExecution, successfulExecution };
	}

	function renderAgentOutputPanel(initialState: 'none' | 'error' | 'success') {
		const pinia = createTestingPinia({ stubActions: false });
		const fixture = createAgentWorkflowFixture();
		const documentId = createWorkflowDocumentId(fixture.workflow.id);
		const documentStore = useWorkflowDocumentStore(documentId);
		documentStore.hydrate(fixture.workflow);

		useNodeTypesStore().setNodeTypes([
			...defaultNodeDescriptions,
			mockNodeTypeDescription({ name: AGENT_NODE_TYPE, version: 1 }),
			mockNodeTypeDescription({ name: MEMORY_NODE_TYPE, version: 1 }),
		]);
		useNDVStore(documentId).setActiveNodeName(fixture.agentNode.name, 'other');

		const executionStateStore = useWorkflowExecutionStateStore(documentId);
		const initialExecution =
			initialState === 'error'
				? fixture.erroredExecution
				: initialState === 'success'
					? fixture.successfulExecution
					: null;
		executionStateStore.setWorkflowExecutionData(initialExecution);

		const rendered = createComponentRenderer(OutputPanel, {
			pinia,
			props: { runIndex: 0, pushRef: 'pushRef', displayMode: 'schema' },
			global: {
				provide: {
					[WorkflowIdKey as symbol]: computed(() => fixture.workflow.id),
					[WorkflowDocumentStoreKey as symbol]: shallowRef(documentStore),
				},
			},
		})();

		return { ...rendered, executionStateStore, fixture };
	}

	it('opens the logs tab by default and displays the sub-node error when mounted with an errored AI node', async () => {
		const { getByTestId, findByRole } = renderAgentOutputPanel('error');

		await waitFor(() => {
			const toggle = getByTestId('ai-output-mode-select');
			const radios = within(toggle).getAllByRole('radio');
			expect(radios).toHaveLength(2);
			expect(radios[0]).toHaveAttribute('aria-checked', 'false');
			expect(radios[1]).toHaveAttribute('aria-checked', 'true');
		});
		expect(getByTestId('ndv-output-panel')).toHaveAttribute('data-output-type', 'logs');

		const errorMessages = within(getByTestId('ndv-output-panel')).getAllByTestId(
			'node-error-message',
		);
		expect(errorMessages[0]).toHaveTextContent('Error in sub-node');
		expect(errorMessages[0]).toHaveTextContent(MEMORY_NODE_NAME);

		const logTree = await findByRole('tree');
		expect(within(logTree).getByText('AI Agent')).toBeInTheDocument();
		expect(within(logTree).getByText(MEMORY_NODE_NAME)).toBeInTheDocument();
	});

	it('opens the regular tab by default when mounted with a successful AI node run', () => {
		const { getByTestId, queryByRole, queryByTestId } = renderAgentOutputPanel('success');

		const toggle = getByTestId('ai-output-mode-select');
		const radios = within(toggle).getAllByRole('radio');
		expect(radios).toHaveLength(2);
		expect(radios[0]).toHaveAttribute('aria-checked', 'true');
		expect(radios[1]).toHaveAttribute('aria-checked', 'false');
		expect(getByTestId('ndv-output-panel')).toHaveAttribute('data-output-type', 'regular');
		expect(queryByTestId('node-error-message')).not.toBeInTheDocument();
		expect(queryByRole('tree')).not.toBeInTheDocument();
	});

	it('switches to the logs tab when an error occurs while the output panel is already open', async () => {
		const { getByTestId, queryByTestId, findByRole, executionStateStore, fixture } =
			renderAgentOutputPanel('none');

		expect(queryByTestId('ai-output-mode-select')).not.toBeInTheDocument();
		expect(getByTestId('ndv-output-panel')).toHaveAttribute('data-output-type', 'regular');

		executionStateStore.setWorkflowExecutionData(fixture.erroredExecution);

		await waitFor(() => {
			const toggle = getByTestId('ai-output-mode-select');
			const radios = within(toggle).getAllByRole('radio');
			expect(radios).toHaveLength(2);
			expect(radios[0]).toHaveAttribute('aria-checked', 'false');
			expect(radios[1]).toHaveAttribute('aria-checked', 'true');
		});
		expect(getByTestId('ndv-output-panel')).toHaveAttribute('data-output-type', 'logs');

		const errorMessages = within(getByTestId('ndv-output-panel')).getAllByTestId(
			'node-error-message',
		);
		expect(errorMessages[0]).toHaveTextContent('Error in sub-node');
		expect(errorMessages[0]).toHaveTextContent(MEMORY_NODE_NAME);

		const logTree = await findByRole('tree');
		expect(within(logTree).getByText('AI Agent')).toBeInTheDocument();
		expect(within(logTree).getByText(MEMORY_NODE_NAME)).toBeInTheDocument();
	});

	it('stays on the regular tab when a run succeeds while the output panel is already open', async () => {
		const { getByTestId, queryByRole, executionStateStore, fixture } =
			renderAgentOutputPanel('none');

		executionStateStore.setWorkflowExecutionData(fixture.successfulExecution);

		await waitFor(() => {
			const toggle = getByTestId('ai-output-mode-select');
			const radios = within(toggle).getAllByRole('radio');
			expect(radios).toHaveLength(2);
			expect(radios[0]).toHaveAttribute('aria-checked', 'true');
			expect(radios[1]).toHaveAttribute('aria-checked', 'false');
		});
		expect(getByTestId('ndv-output-panel')).toHaveAttribute('data-output-type', 'regular');
		expect(queryByRole('tree')).not.toBeInTheDocument();
	});
});
