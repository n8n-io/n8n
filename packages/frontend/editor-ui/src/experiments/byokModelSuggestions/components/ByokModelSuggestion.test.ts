import { createTestingPinia } from '@pinia/testing';
import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { computed, defineComponent, type VNode } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { setActivePinia } from 'pinia';

import ByokModelSuggestion from './ByokModelSuggestion.vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import type { INodeUi } from '@/Interface';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT } from '@/app/constants/experiments';

const addNodesAndConnections = vi.hoisted(() => vi.fn());
const openWorkflow = vi.hoisted(() => vi.fn());
const aiGatewayEnabled = vi.hoisted(() => ({ value: true }));
const showMessage = vi.hoisted(() => vi.fn(() => ({ close: vi.fn() })));
const getNodeById = vi.hoisted(() => vi.fn());
const getGatewayModelPrices = vi.hoisted(() => vi.fn());

vi.mock('@/features/ai/assistant/assistant.api', () => ({ getGatewayModelPrices }));

// Blended prices: gpt-4.1 3.5, kimi-k2.6 1.71 (51% less), qwen-max 2.8 (20% less).
const PRICES = {
	'openai/gpt-4.1': { input: 2, output: 8 },
	'moonshotai/kimi-k2.6': { input: 0.95, output: 4 },
	'alibaba/qwen-max': { input: 1.6, output: 6.4 },
	'alibaba/qwen-plus': { input: 0.4, output: 1.2 },
	'alibaba/qwen-flash': { input: 0.05, output: 0.4 },
};

vi.mock('@n8n/composables/useToast', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useToast: () => ({ showMessage }),
}));

vi.mock('@/app/stores/workflowDocument.store', async (importOriginal) => ({
	...(await importOriginal<object>()),
	injectWorkflowDocumentStore: () => ({ value: { documentId: 'doc-1', getNodeById } }),
}));

vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: () => ({ addNodesAndConnections }),
}));

vi.mock('@/app/composables/useInstanceAiEditorCapability', () => ({
	useInstanceAiEditorCapability: () => ({ openWorkflow }),
}));

vi.mock('@/app/composables/useAiGateway', () => ({
	useAiGateway: () => ({
		isEnabled: computed(() => aiGatewayEnabled.value),
		isCredentialTypeSupported: () => true,
		isNodeTypeVersionSupported: () => true,
	}),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: vi.fn() }),
}));

const openAiChatModel: INodeUi = {
	id: 'model-1',
	name: 'OpenAI Chat Model',
	type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
	typeVersion: 1.2,
	position: [0, 0],
	parameters: { model: { __rl: true, mode: 'list', value: 'gpt-4.1' } },
	credentials: { openAiApi: { id: 'cred-1', name: 'My OpenAI key' } },
};

const renderComponent = createComponentRenderer(ByokModelSuggestion);

describe('ByokModelSuggestion', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		aiGatewayEnabled.value = true;
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(useNodeTypesStore).getNodeType = vi.fn(() => ({ version: [1, 1.1] })) as never;
		addNodesAndConnections.mockResolvedValue({ addedNodes: [{ id: 'new' }] });
		getNodeById.mockReturnValue({ id: 'new' });
		getGatewayModelPrices.mockResolvedValue(PRICES);
	});

	function renderToastMessage() {
		const [[options]] = showMessage.mock.calls as unknown as Array<[{ message: VNode }]>;
		render(defineComponent({ render: () => options.message }));
	}

	function setVariant(variant: string | undefined) {
		mockedStore(usePostHog).getVariant.mockImplementation((name: string) =>
			name === GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.name ? variant : undefined,
		);
	}

	it('suggests the strongest Kimi and Qwen models that cost at least 20% less', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		expect(await screen.findByTestId('byok-model-suggestion-try-kimi')).toHaveTextContent(
			'Try Kimi K2.6 · 51% less',
		);
		expect(screen.getByTestId('byok-model-suggestion-try-qwen')).toHaveTextContent(
			'Try Qwen Max · 20% less',
		);
		expect(getGatewayModelPrices).toHaveBeenCalledWith(
			expect.anything(),
			expect.arrayContaining(['openai/gpt-4.1', 'moonshotai/kimi-k2.6', 'alibaba/qwen-max']),
		);
	});

	it('suggests only the models that cost at least 20% less', async () => {
		setVariant('variant');
		const node = {
			...openAiChatModel,
			parameters: { model: { __rl: true, mode: 'list', value: 'gpt-4.1-mini' } },
		};
		getGatewayModelPrices.mockResolvedValue({
			...PRICES,
			'openai/gpt-4.1-mini': { input: 0.4, output: 1.6 },
		});
		renderComponent({ props: { node } });

		expect(await screen.findByTestId('byok-model-suggestion-try-qwen')).toHaveTextContent(
			'Try Qwen Flash · 80% less',
		);
		expect(screen.queryByTestId('byok-model-suggestion-try-kimi')).not.toBeInTheDocument();
	});

	it('shows nothing when no model costs at least 20% less', async () => {
		setVariant('variant');
		getGatewayModelPrices.mockResolvedValue({
			...PRICES,
			'openai/gpt-4.1': { input: 0.04, output: 0.1 },
		});
		renderComponent({ props: { node: openAiChatModel } });

		await vi.waitFor(() => expect(getGatewayModelPrices).toHaveBeenCalled());
		await flushPromises();
		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('shows nothing when the prices do not load', async () => {
		setVariant('variant');
		getGatewayModelPrices.mockRejectedValue(new Error('offline'));
		renderComponent({ props: { node: openAiChatModel } });

		await vi.waitFor(() => expect(getGatewayModelPrices).toHaveBeenCalled());
		await flushPromises();
		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('replaces the node with the suggested model on Gateway credits', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try-kimi'));

		expect(addNodesAndConnections).toHaveBeenCalledWith(
			[
				{
					type: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
					parameters: { model: 'kimi-k2.6' },
					credentials: { moonshotApi: { id: null, name: '', __aiGatewayManaged: true } },
					openDetail: true,
				},
			],
			[],
			{ replaceNodeId: 'model-1', trackHistory: true },
		);
	});

	it('switches back to the original node from the toast', async () => {
		setVariant('variant');
		mockedStore(useNodeTypesStore).getNodeType = vi.fn(() => ({
			version: [1, 1.1],
			displayName: 'OpenAI Chat Model',
		})) as never;
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try-kimi'));
		renderToastMessage();
		const switchBack = screen.getByTestId('byok-model-suggestion-switch-back');
		expect(switchBack).toHaveTextContent('Switch back to OpenAI');

		await userEvent.click(switchBack);

		expect(addNodesAndConnections).toHaveBeenLastCalledWith(
			[
				{
					type: openAiChatModel.type,
					typeVersion: openAiChatModel.typeVersion,
					name: openAiChatModel.name,
					parameters: openAiChatModel.parameters,
					credentials: openAiChatModel.credentials,
				},
			],
			[],
			{ replaceNodeId: 'new', trackHistory: true },
		);
	});

	it('does not switch back when the suggested node is gone', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try-kimi'));
		getNodeById.mockReturnValue(undefined);
		renderToastMessage();
		await userEvent.click(screen.getByTestId('byok-model-suggestion-switch-back'));

		expect(addNodesAndConnections).toHaveBeenCalledTimes(1);
	});

	it('opens n8n Assistant with the comparison message', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-compare'));

		expect(openWorkflow).toHaveBeenCalledWith('byok_model_suggestion', {
			message: expect.stringContaining('Compare the AI models'),
			prefillType: 'byok_model_comparison',
		});
	});

	it('hides after a dismiss', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-dismiss'));

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('shows nothing for the control', () => {
		setVariant('control');
		renderComponent({ props: { node: openAiChatModel } });

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it.each([
		[
			'the node runs on Gateway credits',
			{ openAiApi: { id: null, name: '', __aiGatewayManaged: true } },
		],
		['the node has no credential', {}],
	])('shows nothing when %s', (_, credentials) => {
		setVariant('variant');
		renderComponent({ props: { node: { ...openAiChatModel, credentials } } });

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('shows nothing when Gateway credits are off', () => {
		setVariant('variant');
		aiGatewayEnabled.value = false;
		renderComponent({ props: { node: openAiChatModel } });

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});
});
