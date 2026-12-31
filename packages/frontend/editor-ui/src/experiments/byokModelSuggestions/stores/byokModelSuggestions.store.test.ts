import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';
import { useByokModelSuggestionsStore } from './byokModelSuggestions.store';

const trackMock = vi.hoisted(() => vi.fn());
const getGatewayModelPrices = vi.hoisted(() => vi.fn());

vi.mock('@/features/ai/assistant/assistant.api', () => ({ getGatewayModelPrices }));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

const nodeType = '@n8n/n8n-nodes-langchain.lmChatOpenAi';

describe('useByokModelSuggestionsStore', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('shows the suggestion and tracks the adoption exposure for the variant', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useByokModelSuggestionsStore();

		store.trackExposure();

		expect(store.shouldShowSuggestion).toBe(true);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			{
				placement: 'chat_model_suggestion',
				variant: 'variant',
				'$feature/171_gateway_credits_adoption_nudges': 'variant',
			},
		);
	});

	it('hides the suggestion for the control', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		const store = useByokModelSuggestionsStore();

		expect(store.shouldShowSuggestion).toBe(false);
	});

	it('hides the suggestion after a dismiss and tracks it', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useByokModelSuggestionsStore();

		store.dismiss(nodeType);

		expect(store.shouldShowSuggestion).toBe(false);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.USER_CLICKED_BYOK_MODEL_SUGGESTION,
			expect.objectContaining({ action: 'dismiss', node_type: nodeType, variant: 'variant' }),
		);
	});

	it('tracks a click on a suggested model', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useByokModelSuggestionsStore();

		store.trackClicked(nodeType, 'try_model', {
			nodeType: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
			model: 'kimi-k3.1-pro',
			savingsPercent: 51,
		});

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.USER_CLICKED_BYOK_MODEL_SUGGESTION,
			expect.objectContaining({
				action: 'try_model',
				suggested_node_type: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
				suggested_model: 'kimi-k3.1-pro',
				savings_percent: 51,
				'$feature/171_gateway_credits_adoption_nudges': 'variant',
			}),
		);
	});

	it('tracks a click in the control group as control', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');

		useByokModelSuggestionsStore().trackClicked(nodeType, 'try_model');

		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.USER_CLICKED_BYOK_MODEL_SUGGESTION,
			expect.objectContaining({ variant: 'control' }),
		);
	});

	it('does not track a click outside the experiment', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue(undefined);

		useByokModelSuggestionsStore().trackClicked(nodeType, 'try_model');

		expect(trackMock).not.toHaveBeenCalled();
	});

	it('sends no request when all prices are loaded', async () => {
		getGatewayModelPrices.mockResolvedValue({ 'openai/gpt-4.1': { input: 2, output: 8 } });
		const store = useByokModelSuggestionsStore();

		await store.loadPrices(['openai/gpt-4.1']);
		await store.loadPrices(['openai/gpt-4.1']);

		expect(getGatewayModelPrices).toHaveBeenCalledTimes(1);
	});

	it('loads only the prices that are not loaded yet', async () => {
		getGatewayModelPrices.mockResolvedValueOnce({
			'openai/gpt-4.1': { input: 2, output: 8 },
			'anthropic/claude-haiku-5-5': null,
		});
		getGatewayModelPrices.mockResolvedValueOnce({
			'google/gemini-4-neon': { input: 1.6, output: 6.4 },
		});
		const store = useByokModelSuggestionsStore();

		await store.loadPrices(['openai/gpt-4.1', 'anthropic/claude-haiku-5-5']);
		await store.loadPrices([
			'openai/gpt-4.1',
			'anthropic/claude-haiku-5-5',
			'google/gemini-4-neon',
		]);

		expect(getGatewayModelPrices).toHaveBeenCalledTimes(2);
		expect(getGatewayModelPrices).toHaveBeenLastCalledWith(expect.anything(), [
			'google/gemini-4-neon',
		]);
		expect(store.prices).toEqual({
			'openai/gpt-4.1': { input: 2, output: 8 },
			'anthropic/claude-haiku-5-5': null,
			'google/gemini-4-neon': { input: 1.6, output: 6.4 },
		});
	});

	it('tries again after the prices fail to load', async () => {
		getGatewayModelPrices.mockRejectedValueOnce(new Error('offline'));
		getGatewayModelPrices.mockResolvedValueOnce({ 'openai/gpt-4.1': { input: 2, output: 8 } });
		const store = useByokModelSuggestionsStore();

		await store.loadPrices(['openai/gpt-4.1']);
		expect(store.prices).toEqual({});

		await store.loadPrices(['openai/gpt-4.1']);
		expect(store.prices).toEqual({ 'openai/gpt-4.1': { input: 2, output: 8 } });
	});
});
