import {
	clearExperimentTracking,
	getExperimentTracking,
	setExperimentTracking,
} from './experimentTracking';

describe('experimentTracking', () => {
	beforeEach(() => {
		clearExperimentTracking();
	});

	it('tracks nothing when nothing is registered', () => {
		expect(getExperimentTracking()).toEqual({ experimentsToTrack: [] });
	});

	it('returns the registered tracking', () => {
		const tracking = {
			experimentsToTrack: ['exp_a'],
			autocaptureFlag: 'autocapture_flag',
			rules: { exp_a: { requiresEligibility: 'participation' as const } },
		};
		setExperimentTracking(tracking);

		expect(getExperimentTracking()).toBe(tracking);
	});

	it('lets a later registration replace an earlier one', () => {
		setExperimentTracking({ experimentsToTrack: ['exp_a'] });
		setExperimentTracking({ experimentsToTrack: ['exp_b'] });

		expect(getExperimentTracking().experimentsToTrack).toEqual(['exp_b']);
	});

	it('falls back to nothing registered after a clear', () => {
		setExperimentTracking({ experimentsToTrack: ['exp_a'] });
		clearExperimentTracking();

		expect(getExperimentTracking().experimentsToTrack).toEqual([]);
	});
});
