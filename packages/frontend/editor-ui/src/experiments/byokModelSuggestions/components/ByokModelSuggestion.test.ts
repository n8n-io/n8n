import { createTestingPinia } from '@pinia/testing';
import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { computed, defineComponent, type VNode } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { setActivePinia } from 'pinia';

import ByokModelSuggestion from './ByokModelSuggestion.vue';
import { createComponentRenderer } from '@/__tests__/render';
import { getTooltip, hoverTooltipTrigger, mockedStore } from '@/__tests__/utils';
import type { INodeUi } from '@/Interface';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT } from '@/app/constants/experiments';

const addNodesAndConnections = vi.hoisted(() => vi.fn());
const openWorkflow = vi.hoisted(() => vi.fn());
const instanceAiVisible = vi.hoisted(() => ({ value: true }));
const instanceAiReady = vi.hoisted(() => ({ value: true }));
const dataSharing = vi.hoisted(() => ({ value: true }));
const aiGatewayEnabled = vi.hoisted(() => ({ value: true }));
const balance = vi.hoisted((): { value: number | undefined } => ({ value: 5 }));
const showMessage = vi.hoisted(() => vi.fn(() => ({ close: vi.fn() })));
const getNodeById = vi.hoisted(() => vi.fn());
const allNodes = vi.hoisted((): INodeUi[] => []);
const getGatewayModelPrices = vi.hoisted(() => vi.fn());
const getGatewayCreditsBackupAvailability = vi.hoisted(() => vi.fn());
const canServeCredentialType = vi.hoisted(() => vi.fn((_type: string) => true));
const isNodeTypeRestricted = vi.hoisted(() => vi.fn((_type: string) => false));

vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => ({
	...(await importOriginal<object>()),
	isNodeTypeRestricted,
}));

vi.mock('@/app/composables/useEditorContext', () => ({
	useEditorContext: () => ({ instanceAi: computed(() => instanceAiVisible.value) }),
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => computed(() => instanceAiReady.value),
}));

vi.mock('@/app/composables/useInstanceAiEditorCapability', () => ({
	useInstanceAiEditorCapability: () => ({ openWorkflow }),
}));

vi.mock('@/features/ai/assistant/assistant.api', () => ({ getGatewayModelPrices }));

vi.mock('@/features/credentials/credentials.api', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getGatewayCreditsBackupAvailability,
}));

// The models.dev list price of the current model. GPT-5.5 (large) blended: 11.25.
// Kimi K3.1 Pro (4.00) saves 64%, Qwen 4 Max (2.25) saves 80%.
const PRICES = { 'openai/gpt-5.5': { input: 5, output: 30, family: 'gpt' } };

vi.mock('@n8n/composables/useToast', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useToast: () => ({ showMessage }),
}));

vi.mock('@/app/stores/workflowDocument.store', async (importOriginal) => ({
	...(await importOriginal<object>()),
	injectWorkflowDocumentStore: () => ({
		value: { documentId: 'doc-1@latest', getNodeById, allNodes },
	}),
}));

vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: () => ({ addNodesAndConnections }),
}));

vi.mock('@/app/composables/useAiGateway', () => ({
	useAiGateway: () => ({
		isEnabled: computed(() => aiGatewayEnabled.value),
		balance: computed(() => balance.value),
		canServeCredentialType,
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
		balance.value = 5;
		instanceAiVisible.value = true;
		instanceAiReady.value = true;
		dataSharing.value = true;
		canServeCredentialType.mockReturnValue(true);
		isNodeTypeRestricted.mockReturnValue(false);
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(useNodeTypesStore).getNodeType = vi.fn(() => ({ version: [1, 1.1] })) as never;
		addNodesAndConnections.mockResolvedValue({ addedNodes: [{ id: 'new' }] });
		getNodeById.mockReturnValue({ id: 'new' });
		allNodes.splice(0, allNodes.length, openAiChatModel);
		getGatewayModelPrices.mockResolvedValue(PRICES);
		getGatewayCreditsBackupAvailability.mockResolvedValue({ unavailableReason: null });
		mockedStore(useCredentialsStore).getCredentialById = vi.fn(() => ({
			id: 'cred-1',
			updatedAt: '2026-01-01',
			isManaged: false,
		})) as never;
	});

	function renderToastMessage() {
		const [[options]] = showMessage.mock.calls as unknown as Array<[{ message: VNode }]>;
		render(defineComponent({ render: () => options.message }));
	}

	function mockDataSharing() {
		mockedStore(useSettingsStore).isAiDataSharingEnabled = dataSharing.value;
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
					onError: 'continueRegularOutput',
					notes: 'Uses the support team key',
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

	it('keeps only the options that each model accepts', async () => {
		setVariant('variant');
		const options = {
			temperature: 0.2,
			maxTokens: 256,
			responseFormat: 'json_object',
			timeout: 9000,
		};
		const node = { ...openAiChatModel, parameters: { ...openAiChatModel.parameters, options } };
		renderComponent({ props: { node } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));

		const [[[added]]] = addNodesAndConnections.mock.calls;
		expect(added.parameters).toEqual({
			model: 'kimi-k3.1-pro',
			options: { responseFormat: 'json_object', timeout: 9000 },
		});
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
		mockDataSharing();
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-compare'));

		expect(openWorkflow).toHaveBeenCalledWith('byok_model_suggestion', {
			message: expect.stringContaining('Compare the AI models'),
			prefillType: 'byok_model_comparison',
		});
	});

	it('opens n8n Assistant once when Compare is clicked twice', async () => {
		setVariant('variant');
		mockDataSharing();
		openWorkflow.mockReturnValueOnce(new Promise(() => {}));
		renderComponent({ props: { node: openAiChatModel } });

		const compare = await screen.findByTestId('byok-model-suggestion-compare');
		await userEvent.click(compare);
		await userEvent.click(compare);

		expect(openWorkflow).toHaveBeenCalledTimes(1);
	});

	it.each([
		['n8n Assistant is hidden', instanceAiVisible],
		['n8n Assistant is not set up', instanceAiReady],
		['AI data sharing is off', dataSharing],
	])('hides Compare when %s', async (_, flag) => {
		setVariant('variant');
		flag.value = false;
		mockDataSharing();
		renderComponent({ props: { node: openAiChatModel } });

		expect(await screen.findByTestId('byok-model-suggestion-try')).toBeInTheDocument();
		expect(screen.queryByTestId('byok-model-suggestion-compare')).not.toBeInTheDocument();
	});

	it('selects no node when the switch back adds none', async () => {
		setVariant('variant');
		const onSelect = vi.fn();
		canvasEventBus.on('nodes:select', onSelect);
		renderComponent({ props: { node: openAiChatModel } });
		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));
		await vi.waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));

		addNodesAndConnections.mockResolvedValue({ addedNodes: [] });
		renderToastMessage();
		await userEvent.click(screen.getByTestId('byok-model-suggestion-switch-back'));
		await vi.waitFor(() => expect(addNodesAndConnections).toHaveBeenCalledTimes(2));
		// The selection runs in a timeout, so let a wrong one happen first.
		await new Promise((resolve) => setTimeout(resolve));

		expect(onSelect).toHaveBeenCalledTimes(1);
		canvasEventBus.off('nodes:select', onSelect);
	});

	it('skips a model that Gateway credits cannot serve', async () => {
		setVariant('variant');
		canServeCredentialType.mockImplementation((type) => type !== 'moonshotApi');
		renderComponent({ props: { node: openAiChatModel } });

		expect(await screen.findByTestId('byok-model-suggestion')).toHaveTextContent('Qwen 4 Max');
	});

	it('skips a model whose node type is restricted', async () => {
		setVariant('variant');
		isNodeTypeRestricted.mockImplementation(
			(type) => type === '@n8n/n8n-nodes-langchain.lmChatMoonshot',
		);
		renderComponent({ props: { node: openAiChatModel } });

		expect(await screen.findByTestId('byok-model-suggestion')).toHaveTextContent('Qwen 4 Max');
	});

	it('shows nothing for a credential that n8n manages', async () => {
		setVariant('variant');
		mockedStore(useCredentialsStore).getCredentialById = vi.fn(() => ({
			isManaged: true,
		})) as never;
		renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		expect(getGatewayModelPrices).not.toHaveBeenCalled();
		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('shows nothing for a credential with a custom URL', async () => {
		setVariant('variant');
		getGatewayCreditsBackupAvailability.mockResolvedValue({ unavailableReason: 'customUrl' });
		renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		expect(getGatewayCreditsBackupAvailability).toHaveBeenCalledWith(expect.anything(), 'cred-1');
		expect(getGatewayModelPrices).not.toHaveBeenCalled();
		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('does not repeat a failed price request when another parameter changes', async () => {
		setVariant('variant');
		getGatewayModelPrices.mockRejectedValue(new Error('Bad request'));
		const { rerender } = renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		await rerender({
			node: {
				...openAiChatModel,
				parameters: { ...openAiChatModel.parameters, options: { temperature: 0.5 } },
			},
		});
		await flushPromises();

		expect(getGatewayModelPrices).toHaveBeenCalledTimes(1);
	});

	it('closes the open panel before it replaces the node', async () => {
		setVariant('variant');
		const ndvStore = useNDVStore('doc-1@latest');
		ndvStore.activeNode = openAiChatModel as never;
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));

		expect(ndvStore.unsetActiveNodeName).toHaveBeenCalledBefore(addNodesAndConnections);
	});

	it('shows no toast when the node is not replaced', async () => {
		setVariant('variant');
		addNodesAndConnections.mockResolvedValue({ addedNodes: [] });
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));

		expect(addNodesAndConnections).toHaveBeenCalledTimes(1);
		expect(showMessage).not.toHaveBeenCalled();
	});

	it('names the current model in the tooltip', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await hoverTooltipTrigger(await screen.findByTestId('byok-model-suggestion'));

		await vi.waitFor(() => expect(getTooltip()).toHaveTextContent('list price of gpt-5.5'));
	});

	it('explains the price comparison to keyboard users', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });
		const priceInfo = await screen.findByRole('button', { name: 'How the price compares' });

		await userEvent.tab();

		expect(priceInfo).toHaveFocus();
		await vi.waitFor(() => expect(getTooltip()).toHaveTextContent('list price of gpt-5.5'));
	});

	it('suggests a model whose node has one version', async () => {
		setVariant('variant');
		mockedStore(useNodeTypesStore).getNodeType = vi.fn(() => ({ version: 1 })) as never;
		renderComponent({ props: { node: openAiChatModel } });

		expect(await screen.findByTestId('byok-model-suggestion')).toHaveTextContent('Kimi K3.1 Pro');
	});

	it('selects the replacement node', async () => {
		setVariant('variant');
		const onSelect = vi.fn();
		canvasEventBus.on('nodes:select', onSelect);
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));

		await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith({ ids: ['new'] }));
		canvasEventBus.off('nodes:select', onSelect);
	});

	it('hides after a dismiss', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-dismiss'));

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('does not load prices outside the experiment', async () => {
		setVariant(undefined);
		renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		expect(getGatewayModelPrices).not.toHaveBeenCalled();
		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('loads the prices but shows nothing for the control', async () => {
		setVariant('control');
		renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		expect(getGatewayModelPrices).toHaveBeenCalled();

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it.each([
		[
			'the node runs on Gateway credits',
			{ openAiApi: { id: null, name: '', __aiGatewayManaged: true } },
		],
		['the node has no credential', {}],
	])('shows nothing when %s', async (_, credentials) => {
		setVariant('variant');
		renderComponent({ props: { node: { ...openAiChatModel, credentials } } });
		await flushPromises();

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it.each([0, undefined])('shows nothing when the credit balance is %s', async (value) => {
		setVariant('variant');
		balance.value = value;
		renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it.each([
		['a built-in tool', { builtInTools: { webSearch: { searchContextSize: 'medium' } } }],
		['JSON output', { options: { textFormat: { textOptions: { type: 'json_schema' } } } }],
		['a saved prompt', { options: { promptConfig: { promptOptions: { promptId: 'pmpt_1' } } } }],
		['a stored conversation', { options: { conversationId: 'conv_1' } }],
		['a custom endpoint', { options: { baseURL: 'https://llm.example.com/v1' } }],
	])('shows nothing when the node uses %s', async (_, parameters) => {
		setVariant('variant');
		const node = {
			...openAiChatModel,
			parameters: { ...openAiChatModel.parameters, ...parameters },
		};
		renderComponent({ props: { node } });
		await flushPromises();

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('shows nothing when another node refers to the model node by name', async () => {
		setVariant('variant');
		allNodes.push({
			...openAiChatModel,
			id: 'set-1',
			name: 'Edit Fields',
			type: 'n8n-nodes-base.set',
			parameters: {
				assignments: {
					assignments: [{ name: 'model', value: "={{ $('OpenAI Chat Model').params.model }}" }],
				},
			},
		});
		renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});

	it('keeps the switch back toast open when the workflow runs', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(await screen.findByTestId('byok-model-suggestion-try'));

		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ duration: 0, keepOnRun: true }),
		);
	});

	it('shows nothing when Gateway credits are off', async () => {
		setVariant('variant');
		aiGatewayEnabled.value = false;
		renderComponent({ props: { node: openAiChatModel } });
		await flushPromises();

		expect(screen.queryByTestId('byok-model-suggestion')).not.toBeInTheDocument();
	});
});
