import { createPinia, setActivePinia } from 'pinia';

import { resolveFirstLanding } from './landing';

const { store, recordFirstLanding } = vi.hoisted(() => {
	const recordFirstLanding = vi.fn();
	return { store: { shouldLandOnCanvas: false, recordFirstLanding }, recordFirstLanding };
});

vi.mock('./stores/buildManuallyByDefault.store', () => ({
	useBuildManuallyByDefaultStore: () => store,
}));

const { waitForFeatureFlagsWithTimeout } = vi.hoisted(() => ({
	waitForFeatureFlagsWithTimeout: vi.fn(async () => {}),
}));

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({}),
	waitForFeatureFlagsWithTimeout,
}));

describe('resolveFirstLanding', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
	});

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

	it('decides only after the feature flags load', async () => {
		let resolveFlags = () => {};
		waitForFeatureFlagsWithTimeout.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				resolveFlags = resolve;
			}),
		);
		store.shouldLandOnCanvas = false;

		const landing = resolveFirstLanding('root');
		// The arm arrives with the flags.
		store.shouldLandOnCanvas = true;
		resolveFlags();

		expect(await landing).toBe(true);
		expect(waitForFeatureFlagsWithTimeout).toHaveBeenCalledWith(expect.anything(), 2000);
	});
});
