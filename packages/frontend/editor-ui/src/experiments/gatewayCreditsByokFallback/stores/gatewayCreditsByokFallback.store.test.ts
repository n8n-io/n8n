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

const getAvailabilityMock = vi.hoisted(() => vi.fn());

vi.mock('@/features/credentials/credentials.api', () => ({
	getGatewayCreditsBackupAvailability: getAvailabilityMock,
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

	describe('availability', () => {
		const credential = { id: 'cred-1', updatedAt: '2026-01-01' };

		it('asks the server once for each version of a credential', async () => {
			getAvailabilityMock.mockResolvedValueOnce({ unavailableReason: 'customUrl' });
			getAvailabilityMock.mockResolvedValueOnce({ unavailableReason: null });
			const store = useGatewayCreditsByokFallbackStore();

			await store.checkAvailability(credential);
			await store.checkAvailability(credential);
			expect(store.getUnavailableReason(credential)).toBe('customUrl');

			const edited = { ...credential, updatedAt: '2026-01-02' };
			await store.checkAvailability(edited);
			expect(store.getUnavailableReason(edited)).toBeNull();
			expect(getAvailabilityMock).toHaveBeenCalledTimes(2);
		});

		it.each([
			['customUrl', false],
			['customHeader', true],
			[null, true],
		])(
			'knows the URL only after the server answers with %s',
			async (unavailableReason, expected) => {
				getAvailabilityMock.mockResolvedValueOnce({ unavailableReason });
				const store = useGatewayCreditsByokFallbackStore();

				const check = store.checkAvailability(credential);
				expect(store.usesDefaultUrl(credential)).toBe(false);

				await check;
				expect(store.usesDefaultUrl(credential)).toBe(expected);
			},
		);

		it('keeps the option usable when the check fails, and checks again later', async () => {
			getAvailabilityMock.mockRejectedValueOnce(new Error('offline'));
			getAvailabilityMock.mockResolvedValueOnce({ unavailableReason: 'customHeader' });
			const store = useGatewayCreditsByokFallbackStore();

			await store.checkAvailability(credential);
			expect(store.getUnavailableReason(credential)).toBeNull();

			await store.checkAvailability(credential);
			expect(store.getUnavailableReason(credential)).toBe('customHeader');
		});
	});
});
