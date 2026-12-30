import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { computed, nextTick, ref, toValue, type ComponentPublicInstance, type Ref } from 'vue';
import { useElementVisibility } from '@vueuse/core';
import { mock } from 'vitest-mock-extended';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { GATEWAY_CREDITS_SETTINGS_ITEM_ID } from '@/app/constants/navigation';
import { useBalanceBadgeVariant } from './useBalanceBadgeVariant';

const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@vueuse/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@vueuse/core')>()),
	useElementVisibility: vi.fn(),
}));

const itemComponent = mock<ComponentPublicInstance>();
let isRowVisible: Ref<boolean>;

describe('useBalanceBadgeVariant', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		isRowVisible = ref(true);
		// Like the real one: a row that is not rendered is not visible.
		vi.mocked(useElementVisibility).mockImplementation(
			(target) =>
				computed(() => !!toValue(target) && isRowVisible.value) as unknown as ReturnType<
					typeof useElementVisibility
				>,
		);
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
	});

	it.each([
		{ balance: undefined, variant: 'success' },
		{ balance: 5, variant: 'success' },
		{ balance: 0.2, variant: 'warning' },
		{ balance: 0, variant: 'danger' },
	])('is $variant when the balance is $balance', ({ balance, variant }) => {
		mockedStore(useAiGatewayStore).balance = balance;

		expect(useBalanceBadgeVariant().variant.value).toBe(variant);
	});

	it('stays success for the control group', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		mockedStore(useAiGatewayStore).balance = 0;

		expect(useBalanceBadgeVariant().variant.value).toBe('success');
	});

	it('tracks the exposure when the balance becomes low', async () => {
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.balance = undefined;
		useBalanceBadgeVariant().trackExposureWhenLow()(
			GATEWAY_CREDITS_SETTINGS_ITEM_ID,
			itemComponent,
		);
		await nextTick();
		expect(trackMock).not.toHaveBeenCalled();

		aiGatewayStore.balance = 0.2;
		await nextTick();

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'settings_badge', variant: 'variant' }),
		);
	});

	it('tracks the exposure only once the Gateway credits row is on screen', async () => {
		mockedStore(useAiGatewayStore).balance = 0;
		isRowVisible.value = false;

		useBalanceBadgeVariant().trackExposureWhenLow()(
			GATEWAY_CREDITS_SETTINGS_ITEM_ID,
			itemComponent,
		);
		await nextTick();
		expect(trackMock).not.toHaveBeenCalled();

		isRowVisible.value = true;
		await nextTick();

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'settings_badge' }),
		);
	});

	it('does not track the exposure for a row that is not a component', async () => {
		mockedStore(useAiGatewayStore).balance = 0;

		useBalanceBadgeVariant().trackExposureWhenLow()(
			GATEWAY_CREDITS_SETTINGS_ITEM_ID,
			document.createElement('div'),
		);

		await nextTick();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('does not track the exposure for another settings row', async () => {
		mockedStore(useAiGatewayStore).balance = 0;

		useBalanceBadgeVariant().trackExposureWhenLow()('settings-users', itemComponent);

		await nextTick();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('does not track the exposure while the balance is fine', async () => {
		mockedStore(useAiGatewayStore).balance = 3;

		useBalanceBadgeVariant().trackExposureWhenLow()(
			GATEWAY_CREDITS_SETTINGS_ITEM_ID,
			itemComponent,
		);

		await nextTick();
		expect(trackMock).not.toHaveBeenCalled();
	});
});
