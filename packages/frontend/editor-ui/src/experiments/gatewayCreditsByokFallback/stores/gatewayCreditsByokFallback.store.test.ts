import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';
import { useGatewayCreditsByokFallbackStore } from './gatewayCreditsByokFallback.store';

const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

const context = { nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi', credentialType: 'openAiApi' };

describe('useGatewayCreditsByokFallbackStore', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('shows the option and tracks one exposure per context for the variant', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useGatewayCreditsByokFallbackStore();

		store.trackExposure(context);
		store.trackExposure(context);

		expect(store.shouldShowBackupOption).toBe(true);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_BACKUP_EXPOSED,
			{
				node_type: context.nodeType,
				credential_type: context.credentialType,
				variant: 'variant',
				'$feature/173_gateway_credits_byok_fallback': 'variant',
			},
		);
	});

	it('hides the option for the control and still tracks the exposure', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		const store = useGatewayCreditsByokFallbackStore();

		store.trackExposure(context);

		expect(store.shouldShowBackupOption).toBe(false);
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_BACKUP_EXPOSED,
			expect.objectContaining({ variant: 'control' }),
		);
	});

	it('tracks an exposure from before the flag loaded once the variant arrives', async () => {
		const flagValue = ref<string | undefined>();
		mockedStore(usePostHog).getVariant.mockImplementation(() => flagValue.value);
		const store = useGatewayCreditsByokFallbackStore();

		store.trackExposure(context);
		expect(trackMock).not.toHaveBeenCalled();

		flagValue.value = 'variant';
		await nextTick();

		expect(trackMock).toHaveBeenCalledOnce();
	});

	it('tracks toggles with the state', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useGatewayCreditsByokFallbackStore();

		store.trackToggled(context, false);

		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.USER_TOGGLED_GATEWAY_CREDITS_BACKUP,
			expect.objectContaining({ enabled: false, credential_type: 'openAiApi' }),
		);
	});

	it.each([undefined, false, 'unknown-variant'])(
		'hides the option and tracks nothing when the flag value is %s',
		(flagValue) => {
			mockedStore(usePostHog).getVariant.mockReturnValue(flagValue);
			const store = useGatewayCreditsByokFallbackStore();

			store.trackExposure(context);
			store.trackToggled(context, true);

			expect(store.shouldShowBackupOption).toBe(false);
			expect(trackMock).not.toHaveBeenCalled();
		},
	);
});
