import { reactive, computed } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import userEvent from '@testing-library/user-event';
import type { IDataObject, NodeError } from 'n8n-workflow';
import { mockedStore } from '@/__tests__/utils';
import { createComponentRenderer } from '@/__tests__/render';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import NodeErrorView from './NodeErrorView.vue';
import { useChatPanelStore } from '@/features/ai/assistant/chatPanel.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useUIStore } from '@/app/stores/ui.store';
import { AI_GATEWAY_TOP_UP_MODAL_KEY } from '@/app/constants';

const mockRouterResolve = vi.fn(() => ({
	href: '',
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		resolve: mockRouterResolve,
	}),
	useRoute: () => reactive({ meta: {} }),
	RouterLink: vi.fn(),
}));

// Mock window.open
Object.defineProperty(window, 'open', {
	value: vi.fn(),
	writable: true,
});

vi.mock('@/app/composables/useEditorContext', async () => {
	const { computed } = await import('vue');
	return {
		useEditorContext: () => ({
			aiAssistant: computed(() => true),
			aiBuilder: computed(() => true),
			instanceAi: computed(() => false),
			readOnly: computed(() => false),
		}),
	};
});

let mockChatPanelStore: ReturnType<typeof mockedStore<typeof useChatPanelStore>>;
let mockNodeTypeStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
let mockNDVStore: ReturnType<typeof mockedStore<typeof useNDVStore>>;
let mockWorkflowsStore: ReturnType<typeof mockedStore<typeof useWorkflowsStore>>;

const renderComponent = createComponentRenderer(NodeErrorView, {
	global: {
		provide: {
			[WorkflowIdKey as unknown as string]: computed(() => 'test-workflow-id'),
		},
	},
});

describe('NodeErrorView.vue', () => {
	let error: NodeError;

	beforeEach(() => {
		createTestingPinia();
		mockChatPanelStore = mockedStore(useChatPanelStore);
		mockNodeTypeStore = mockedStore(useNodeTypesStore);
		mockWorkflowsStore = mockedStore(useWorkflowsStore);
		mockWorkflowsStore.workflowId = 'test-workflow-id';
		mockNDVStore = mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id'));

		//@ts-expect-error
		error = {
			name: 'NodeOperationError',
			message: 'Test error message',
			description: 'Test error description',
			context: {
				descriptionKey: 'noInputConnection',
				nodeCause: 'Test node cause',
				runIndex: '1',
				itemIndex: '2',
				parameter: 'testParameter',
				data: { key: 'value' },
				causeDetailed: 'Detailed cause',
			},
			node: {
				parameters: {
					mode: 'runOnceForAllItems',
					language: 'javaScript',
					jsCode: 'cons error = 9;',
					notice: '',
				},
				id: 'd1ce5dc9-f9ae-4ac6-84e5-0696ba175dd9',
				name: 'ErrorCode',
				type: 'n8n-nodes-base.code',
				typeVersion: 2,
				position: [940, 240],
			},
			stack: 'Test stack trace',
		};
	});
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('renders an Error with a messages array', () => {
		const { getByTestId } = renderComponent({
			props: {
				error: {
					node: error.node,
					messages: ['Unexpected identifier [line 1]'],
				} as NodeError,
			},
		});

		const errorMessage = getByTestId('node-error-message');

		expect(errorMessage).toHaveTextContent('Unexpected identifier [line 1]');
	});

	it('renders an Error with a message string', () => {
		const { getByTestId } = renderComponent({
			props: {
				error: {
					node: error.node,
					message: 'Unexpected identifier [line 1]',
				} as NodeError,
			},
		});

		const errorMessage = getByTestId('node-error-message');

		expect(errorMessage).toHaveTextContent('Unexpected identifier [line 1]');
	});

	it('should not render AI assistant button when error happens in a hidden node', () => {
		// @ts-expect-error - Mock node type store method
		mockNodeTypeStore.getNodeType = vi.fn(() => ({
			type: 'n8n-nodes-base.test',
			typeVersion: 1,
			hidden: true,
		}));

		mockChatPanelStore.isEditableCanvasView = true;

		const { queryByTestId } = renderComponent({
			props: {
				error: {
					node: {
						...error.node,
						type: 'n8n-nodes-base.test',
						typeVersion: 1,
					},
				} as NodeError,
			},
		});

		const aiAssistantButton = queryByTestId('ask-assistant-button');

		expect(aiAssistantButton).toBeNull();
	});

	it('renders error message', () => {
		const { getByTestId } = renderComponent({
			props: { error },
		});
		expect(getByTestId('node-error-message').textContent).toContain('Test error message');
	});

	it('renders error description', () => {
		const { getByTestId } = renderComponent({
			props: { error },
		});
		expect(getByTestId('node-error-description').innerHTML).toContain(
			'This node has no input data. Please make sure this node is connected to another node.',
		);
	});

	describe('multi-line descriptions', () => {
		function renderDescription(extra: Partial<NodeError>) {
			const { getByTestId } = renderComponent({
				props: { error: { ...error, context: {}, ...extra } as NodeError },
			});
			return getByTestId('node-error-description').innerHTML;
		}

		it('shows each line of a plain-text description on its own line', () => {
			expect(renderDescription({ description: 'Line one\nLine two\r\nLine three' })).toBe(
				'Line one<br>Line two<br>Line three',
			);
		});

		it('shows each line of a description template on its own line', () => {
			expect(
				renderDescription({
					description: 'Unused',
					context: { descriptionTemplate: 'Check the value\nThen try again' },
				}),
			).toBe('Check the value<br>Then try again');
		});

		it('adds no empty line for line breaks at the start or end', () => {
			expect(renderDescription({ description: '\nLine one\nLine two\n' })).toBe(
				'Line one<br>Line two',
			);
		});

		it('keeps code formatting on each line', () => {
			expect(renderDescription({ description: 'Use `.first()`\nOr `.last()`' })).toBe(
				'Use <code>.first()</code><br>Or <code>.last()</code>',
			);
		});

		it('keeps code formatting within one line', () => {
			expect(renderDescription({ description: 'Unexpected `\nUse `foo`' })).toBe(
				'Unexpected `<br>Use <code>foo</code>',
			);
		});

		it('shows each line of a description with a placeholder in angle brackets', () => {
			expect(
				renderDescription({ description: 'Set the <column name> field\nThen try again' }),
			).toContain('<br>Then try again');
		});

		it('shows each line of a description with a placeholder that starts like a tag name', () => {
			expect(renderDescription({ description: 'Set <param name>\nThen try again' })).toContain(
				'<br>Then try again',
			);
		});

		it('shows each line of a description with a slash after an angle bracket', () => {
			expect(renderDescription({ description: 'Ratio must be </2>\nThen try again' })).toContain(
				'<br>Then try again',
			);
		});

		it('adds no line breaks to an HTML error page', () => {
			const page =
				'<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';

			expect(renderDescription({ description: page })).not.toContain('<br>');
		});

		it('adds no line breaks to a description with an upper-case tag', () => {
			expect(renderDescription({ description: 'First line<BR>\nSecond line' })).toBe(
				'First line<br>\nSecond line',
			);
		});

		it('adds no line breaks to a description with HTML markup', () => {
			expect(renderDescription({ description: '<ul>\n<li>One</li>\n<li>Two</li>\n</ul>' })).toBe(
				'<ul>\n<li>One</li>\n<li>Two</li>\n</ul>',
			);
		});

		it('keeps a single-line description as it is', () => {
			expect(renderDescription({ description: 'Test error description' })).toBe(
				'Test error description',
			);
		});

		it.each([
			['pairedItemInvalidInfo', 2],
			['pairedItemNoInfoCodeNode', 0],
			['pairedItemNoConnection', 2],
		])('adds no line breaks to the %s text', (descriptionKey, lineBreaks) => {
			const html = renderDescription({
				context: { descriptionKey, nodeCause: 'Test node cause' },
			});

			expect(html.match(/<br>/g) ?? []).toHaveLength(lineBreaks);
			expect(html).not.toContain('\n');
		});
	});

	it('renders stack trace if showDetails is set to true', () => {
		const { getByText } = renderComponent({
			props: { error, showDetails: true },
		});
		expect(getByText('Test stack trace')).toBeTruthy();
	});

	it('tags the node version as deprecated when the node type is deprecated', () => {
		mockNodeTypeStore.isNodeDeprecated = vi.fn(() => true);

		const { getByText } = renderComponent({
			props: { error, showDetails: true },
		});

		expect(getByText('(Deprecated)')).toBeTruthy();
	});

	describe('circular error payloads', () => {
		// Streamed request bodies (e.g. a binary file upload) reach the UI with a
		// circular object graph; interpolating one used to throw and blank the panel.
		function circular() {
			const value: IDataObject = { method: 'POST', nested: {} };
			(value.nested as IDataObject).self = value;
			return value;
		}

		// `httpCode` is load-bearing: the enclosing <details> is gated on it.
		function renderWith(extra: IDataObject) {
			return renderComponent({
				props: {
					error: { ...error, httpCode: '400', ...extra } as unknown as NodeError,
					showDetails: true,
				},
			});
		}

		it.each([
			['context.request', { context: { request: circular() } }],
			['context.data', { context: { data: circular() } }],
			['context.causeDetailed', { context: { causeDetailed: circular() } }],
			['extra', { extra: circular() }],
			['cause', { cause: circular() }],
		])('renders %s', (_name, extra) => {
			const { getByText } = renderWith(extra);

			expect(getByText(/\[Circular Reference\]/)).toBeTruthy();
		});
	});

	it('renders open node button when the error is in sub node', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				error: {
					...error,
					name: 'NodeOperationError',
					functionality: 'configuration-node',
				} as NodeError,
			},
		});

		expect(getByTestId('node-error-view-open-node-button')).toHaveTextContent('Open errored node');

		expect(queryByTestId('ask-assistant-button')).not.toBeInTheDocument();
	});

	it('does not renders open node button when the error is in sub node', () => {
		mockChatPanelStore.isEditableCanvasView = true;
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				error,
			},
		});

		expect(queryByTestId('node-error-view-open-node-button')).not.toBeInTheDocument();

		expect(getByTestId('ask-assistant-button')).toBeInTheDocument();
	});

	describe('onOpenErrorNodeDetailClick', () => {
		it('does nothing when error has no node', async () => {
			const errorWithoutNode = {
				name: 'NodeOperationError',
				functionality: 'configuration-node',
				message: 'Error without node',
				node: undefined,
			};

			const { queryByTestId } = renderComponent({
				props: {
					error: errorWithoutNode as unknown as NodeError,
				},
			});

			const button = queryByTestId('node-error-view-open-node-button');

			// If there's no node, button should not render or if it does, clicking it should do nothing
			if (button) {
				await userEvent.click(button);
			}

			expect(window.open).not.toHaveBeenCalled();
			expect(mockNDVStore.activeNodeName).toBeNull();
		});

		it('opens new window when error has different workflow and execution IDs', async () => {
			mockWorkflowsStore.workflowId = 'current-workflow-id';
			const mockExecutionStateStore = mockedStore(
				useWorkflowExecutionStateStore,
				createWorkflowDocumentId('current-workflow-id'),
			) as unknown as { activeExecution: IExecutionResponse | null };
			mockExecutionStateStore.activeExecution = {
				id: 'current-execution-id',
			} as IExecutionResponse;

			const testError = {
				...error,
				name: 'NodeOperationError',
				functionality: 'configuration-node',
				workflowId: 'different-workflow-id',
				executionId: 'different-execution-id',
			};

			const { getByTestId } = renderComponent({
				props: {
					error: testError as unknown as NodeError,
				},
			});

			const button = getByTestId('node-error-view-open-node-button');
			await userEvent.click(button);

			expect(mockRouterResolve).toHaveBeenCalledWith({
				name: 'ExecutionPreview',
				params: {
					workflowId: 'different-workflow-id',
					executionId: 'different-execution-id',
					nodeId: 'd1ce5dc9-f9ae-4ac6-84e5-0696ba175dd9',
				},
			});
			expect(window.open).toHaveBeenCalled();
		});

		it('sets active node name when error is in current workflow/execution', async () => {
			mockWorkflowsStore.workflowId = 'current-workflow-id';
			mockNDVStore = mockedStore(useNDVStore, createWorkflowDocumentId('current-workflow-id'));
			const mockExecutionStateStore = mockedStore(
				useWorkflowExecutionStateStore,
				createWorkflowDocumentId('current-workflow-id'),
			) as unknown as { activeExecution: IExecutionResponse | null };
			mockExecutionStateStore.activeExecution = {
				id: 'current-execution-id',
			} as IExecutionResponse;

			const testError = {
				...error,
				name: 'NodeOperationError',
				functionality: 'configuration-node',
				workflowId: 'current-workflow-id',
				executionId: 'current-execution-id',
			};

			const { getByTestId } = renderComponent({
				props: {
					error: testError as unknown as NodeError,
				},
			});

			const button = getByTestId('node-error-view-open-node-button');
			await userEvent.click(button);

			expect(window.open).not.toHaveBeenCalled();
			expect(mockNDVStore.setActiveNodeName).toHaveBeenCalledWith('ErrorCode', expect.any(String));
		});

		it('sets active node name when error has no workflow/execution IDs', async () => {
			const testError = {
				...error,
				name: 'NodeOperationError',
				functionality: 'configuration-node',
			};

			const { getByTestId } = renderComponent({
				props: {
					error: testError as NodeError,
				},
			});

			const button = getByTestId('node-error-view-open-node-button');
			await userEvent.click(button);

			expect(window.open).not.toHaveBeenCalled();
			expect(mockNDVStore.setActiveNodeName).toHaveBeenCalledWith('ErrorCode', expect.any(String));
		});
	});

	describe('gateway trial request cost limit', () => {
		const gatewayLimitError = (): NodeError =>
			({
				...error,
				message: 'Forbidden - perhaps check your credentials?',
				description:
					'Request is over your Gateway credits limit for trial plan. This execution was estimated to cost over the $0.50 limit.',
				context: {},
			}) as NodeError;

		it('opens the request limit modal from the Upgrade button', async () => {
			const uiStore = mockedStore(useUIStore);

			const { getByTestId } = renderComponent({ props: { error: gatewayLimitError() } });

			expect(getByTestId('node-error-message')).toHaveTextContent(
				'Request is over your Gateway credits limit for trial plan',
			);
			expect(getByTestId('node-error-description')).toHaveTextContent(
				'This execution was estimated to cost over the $0.50 limit. Upgrade to a paid plan, or use your own credential.',
			);

			await userEvent.click(getByTestId('node-error-view-ai-gateway-upgrade-button'));

			expect(uiStore.openModalWithData).toHaveBeenCalledWith({
				name: AI_GATEWAY_TOP_UP_MODAL_KEY,
				data: { variant: 'requestLimit' },
			});
		});

		it('names the failed sub-node and shows the limit text for sub-node errors', () => {
			const subNodeError = {
				...gatewayLimitError(),
				name: 'NodeOperationError',
				functionality: 'configuration-node',
			} as NodeError;

			const { getByTestId } = renderComponent({ props: { error: subNodeError } });

			expect(getByTestId('node-error-message')).toHaveTextContent('Error in sub-node');
			expect(getByTestId('node-error-description')).toHaveTextContent(
				'This execution was estimated to cost over the $0.50 limit.',
			);
			expect(getByTestId('node-error-view-open-node-button')).toBeInTheDocument();
			expect(getByTestId('node-error-view-ai-gateway-upgrade-button')).toBeInTheDocument();
		});

		it('hides the Upgrade button for other errors', () => {
			const { queryByTestId } = renderComponent({ props: { error } });

			expect(queryByTestId('node-error-view-ai-gateway-upgrade-button')).not.toBeInTheDocument();
		});
	});
});
