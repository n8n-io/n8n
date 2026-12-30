import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { FRONTEND_DATA_WORKER_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { isDataWorkerEnabled } from './isDataWorkerEnabled';

describe('isDataWorkerEnabled', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it.each([
		[true, true],
		[false, false],
		[undefined, false],
	])('should return %s → %s from the PostHog flag', (flagValue, expected) => {
		const posthog = usePostHog();
		posthog.overrides =
			flagValue === undefined
				? {}
				: { [FRONTEND_DATA_WORKER_EXPERIMENT.name]: { value: flagValue } };

		expect(isDataWorkerEnabled()).toBe(expected);
	});

	it('should read the flag 163_frontend_data_worker', () => {
		expect(FRONTEND_DATA_WORKER_EXPERIMENT.name).toBe('163_frontend_data_worker');
	});
});
