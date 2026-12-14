import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';
import { useByokModelSuggestionsStore } from './byokModelSuggestions.store';

const trackMock = vi.hoisted(() => vi.fn());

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

		store.trackClicked(nodeType, 'try_model', '@n8n/n8n-nodes-langchain.lmChatMoonshot');

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.USER_CLICKED_BYOK_MODEL_SUGGESTION,
			expect.objectContaining({
				action: 'try_model',
				suggested_node_type: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
				'$feature/171_gateway_credits_adoption_nudges': 'variant',
			}),
		);
	});
});
