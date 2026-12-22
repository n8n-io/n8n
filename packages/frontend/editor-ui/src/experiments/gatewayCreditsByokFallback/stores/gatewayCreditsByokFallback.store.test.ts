import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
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

	it('shows the option and tracks the adoption exposure once for the variant', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useGatewayCreditsByokFallbackStore();

		store.trackExposure();
		store.trackExposure();

		expect(store.shouldShowBackupOption).toBe(true);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			{
				placement: 'node_credential_backup',
				variant: 'variant',
				'$feature/171_gateway_credits_adoption_nudges': 'variant',
			},
		);
	});

	it('hides the option for the control and still tracks the exposure', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		const store = useGatewayCreditsByokFallbackStore();

		store.trackExposure();

		expect(store.shouldShowBackupOption).toBe(false);
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'node_credential_backup', variant: 'control' }),
		);
	});

	it.each(['variant', 'control'])('tracks toggles with the state for the %s group', (group) => {
		mockedStore(usePostHog).getVariant.mockReturnValue(group);
		const store = useGatewayCreditsByokFallbackStore();

		store.trackToggled(context, false);

		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.USER_TOGGLED_GATEWAY_CREDITS_BACKUP,
			{
				node_type: context.nodeType,
				credential_type: context.credentialType,
				enabled: false,
				variant: group,
				'$feature/171_gateway_credits_adoption_nudges': group,
			},
		);
	});

	it.each([undefined, false, 'unknown-variant'])(
		'hides the option and tracks no toggle when the flag value is %s',
		(flagValue) => {
			mockedStore(usePostHog).getVariant.mockReturnValue(flagValue);
			const store = useGatewayCreditsByokFallbackStore();

			store.trackToggled(context, true);

			expect(store.shouldShowBackupOption).toBe(false);
			expect(trackMock).not.toHaveBeenCalled();
		},
	);
});
