import { createPinia, setActivePinia } from 'pinia';

import { resolveFirstLanding } from './landing';

const { store, recordFirstLanding, loadAssignment } = vi.hoisted(() => {
	const recordFirstLanding = vi.fn();
	const loadAssignment = vi.fn(async () => {});
	return {
		store: { shouldLandOnCanvas: false, recordFirstLanding, loadAssignment },
		recordFirstLanding,
		loadAssignment,
	};
});

vi.mock('./stores/buildManuallyByDefault.store', () => ({
	useBuildManuallyByDefaultStore: () => store,
}));

describe('resolveFirstLanding', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
	});

	afterEach(() => vi.useRealTimers());

	it('lands on the canvas and records the landing', async () => {
		store.shouldLandOnCanvas = true;

		expect(await resolveFirstLanding('root')).toBe(true);
		expect(recordFirstLanding).toHaveBeenCalledWith('root');
	});

	it('keeps the landing and still records it when the user must not land on the canvas', async () => {
		store.shouldLandOnCanvas = false;

		expect(await resolveFirstLanding('onboarding_link')).toBe(false);
		expect(recordFirstLanding).toHaveBeenCalledWith('onboarding_link');
	});

	it('decides only after the Cloud assignment loads', async () => {
		let resolveAssignment = () => {};
		loadAssignment.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				resolveAssignment = resolve;
			}),
		);
		store.shouldLandOnCanvas = false;

		const landing = resolveFirstLanding('root');
		// The arm arrives with the Cloud account.
		store.shouldLandOnCanvas = true;
		resolveAssignment();

		expect(await landing).toBe(true);
	});

	it('lands as today when the Cloud assignment takes too long', async () => {
		vi.useFakeTimers();
		loadAssignment.mockReturnValueOnce(new Promise<void>(() => {}));
		store.shouldLandOnCanvas = false;

		const landing = resolveFirstLanding('root');
		await vi.advanceTimersByTimeAsync(2000);

		expect(await landing).toBe(false);
		expect(recordFirstLanding).toHaveBeenCalledWith('root');
	});
});
