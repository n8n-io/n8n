import { createTestingPinia } from '@pinia/testing';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { computed } from 'vue';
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
	parameters: {},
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
	});

	function setVariant(variant: string | undefined) {
		mockedStore(usePostHog).getVariant.mockImplementation((name: string) =>
			name === GATEWAY_CREDITS_ADOPTION_NUDGES_EXPERIMENT.name ? variant : undefined,
		);
	}

	it('suggests Kimi and Qwen for a chat model on an own credential', () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		expect(screen.getByTestId('byok-model-suggestion')).toBeInTheDocument();
		expect(screen.getByTestId('byok-model-suggestion-try-kimi')).toBeInTheDocument();
		expect(screen.getByTestId('byok-model-suggestion-try-qwen')).toBeInTheDocument();
	});

	it('replaces the node with the suggested model on Gateway credits', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(screen.getByTestId('byok-model-suggestion-try-kimi'));

		expect(addNodesAndConnections).toHaveBeenCalledWith(
			[
				{
					type: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
					credentials: { moonshotApi: { id: null, name: '', __aiGatewayManaged: true } },
					openDetail: true,
				},
			],
			[],
			{ replaceNodeId: 'model-1', trackHistory: true },
		);
	});

	it('opens n8n Assistant with the comparison message', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(screen.getByTestId('byok-model-suggestion-compare'));

		expect(openWorkflow).toHaveBeenCalledWith('byok_model_suggestion', {
			message: expect.stringContaining('Compare the AI models'),
			prefillType: 'byok_model_comparison',
		});
	});

	it('hides after a dismiss', async () => {
		setVariant('variant');
		renderComponent({ props: { node: openAiChatModel } });

		await userEvent.click(screen.getByTestId('byok-model-suggestion-dismiss'));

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
