// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createPinia, setActivePinia } from 'pinia';

import { TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT } from '@/app/constants/experiments';

import { useTriggerPickerScheduleFirstStore } from './triggerPickerScheduleFirst.store';

const FLAG = TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.name;

const { mockTrack } = vi.hoisted(() => ({ mockTrack: vi.fn() }));
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTrack }),
}));

let variant: string | undefined;
vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({ getVariant: (name: string) => (name === FLAG ? variant : undefined) }),
}));

describe('useTriggerPickerScheduleFirstStore', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		mockTrack.mockClear();
	});

	it.each([
		[TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.variant, true],
		[TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.control, false],
	])(
		'puts the schedule first only in the treatment (%s) and counts the exposure',
		(arm, expected) => {
			variant = arm;
			const store = useTriggerPickerScheduleFirstStore();

			expect(store.isTreatment).toBe(expected);
			expect(mockTrack).not.toHaveBeenCalled();

			store.trackExposed();
			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.TRIGGER_PICKER_SCHEDULE_FIRST_EXPOSED,
				expect.objectContaining({ variant: arm, [`$feature/${FLAG}`]: arm }),
			);
		},
	);

	it('counts the exposure once per page load', () => {
		variant = TRIGGER_PICKER_SCHEDULE_FIRST_EXPERIMENT.variant;
		const store = useTriggerPickerScheduleFirstStore();

		store.trackExposed();
		store.trackExposed();

		expect(mockTrack).toHaveBeenCalledTimes(1);
	});

	it('keeps the default order and tracks nothing outside the experiment', () => {
		variant = undefined;
		const store = useTriggerPickerScheduleFirstStore();

		expect(store.isTreatment).toBe(false);
		store.trackExposed();
		expect(mockTrack).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup
