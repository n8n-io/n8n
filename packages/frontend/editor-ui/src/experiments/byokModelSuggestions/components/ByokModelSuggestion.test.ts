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

// The models.dev list price of the current model. GPT-5.5 (large) blended: 11.25.
// Kimi K3.1 Pro (4.00) saves 64%, Qwen 4 Max (2.25) saves 80%.
const PRICES = { 'openai/gpt-5.5': { input: 5, output: 30, family: 'gpt' } };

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
	parameters: { model: { __rl: true, mode: 'list', value: 'gpt-5.5' } },
	credentials: { openAiApi: { id: 'cred-1', name: 'My OpenAI key' } },
	onError: 'continueRegularOutput',
	notes: 'Uses the support team key',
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
		mockedStore(usePostHog).getVariant.mockImplementation((name: string | number) =>
			name === GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.name ? variant : undefined,
		);
	}

	it('suggests the strongest Kimi model that costs at least 20% less', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		expect(await screen.findByTestId('byok-model-suggestion')).toHaveTextContent(
			'Kimi K3.1 Pro costs 64% less on Gateway credits',
		);
		expect(screen.getByTestId('byok-model-suggestion-try')).toHaveTextContent('Try it');
		expect(getGatewayModelPrices).toHaveBeenCalledWith(expect.anything(), ['openai/gpt-5.5']);
	});

	it('suggests Qwen when no Kimi model costs at least 20% less', async () => {
		setVariant('variant');
		const node = {
			...openAiChatModel,
			parameters: { model: { __rl: true, mode: 'list', value: 'gpt-4.1-mini' } },
		};
		getGatewayModelPrices.mockResolvedValue({
			'openai/gpt-4.1-mini': { input: 0.4, output: 1.6, family: 'gpt-mini' },
		});
		renderComponent({ props: { node } });

		expect(await screen.findByTestId('byok-model-suggestion')).toHaveTextContent(
			'Qwen 3.8 Flash costs 67% less on Gateway credits',
		);
	});

	it('shows nothing when no model costs at least 20% less', async () => {
		setVariant('variant');
		getGatewayModelPrices.mockResolvedValue({
			'openai/gpt-5.5': { input: 0.1, output: 0.4, family: 'gpt' },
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

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));

		expect(addNodesAndConnections).toHaveBeenCalledWith(
			[
				{
					type: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
					parameters: { model: 'kimi-k3.1-pro' },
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

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));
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
					onError: 'continueRegularOutput',
					notes: 'Uses the support team key',
				},
			],
			[],
			{ replaceNodeId: 'new', trackHistory: true },
		);
	});

	it('does not switch back when the suggested node is gone', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));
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
