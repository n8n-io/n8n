import { useUsersStore } from '@n8n/stores/users.store';
import { createPinia, setActivePinia } from 'pinia';

import { resolveFirstLanding } from './landing';

const { store, recordFirstLanding, loadAssignment, mayHaveFirstLanding } = vi.hoisted(() => {
	const recordFirstLanding = vi.fn();
	const loadAssignment = vi.fn(async () => {});
	const mayHaveFirstLanding = vi.fn(() => true);
	return {
		store: { shouldLandOnCanvas: false, recordFirstLanding, loadAssignment, mayHaveFirstLanding },
		recordFirstLanding,
		loadAssignment,
		mayHaveFirstLanding,
	};
});

vi.mock('./stores/buildManuallyByDefault.store', () => ({
	useBuildManuallyByDefaultStore: () => store,
}));

describe('resolveFirstLanding', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		mayHaveFirstLanding.mockReturnValue(true);
		useUsersStore().currentUserId = 'user-1';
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

	it('lands at once without waiting when the user cannot have a first landing', async () => {
		mayHaveFirstLanding.mockReturnValue(false);
		store.shouldLandOnCanvas = true;

		expect(await resolveFirstLanding('root')).toBe(false);
		expect(loadAssignment).not.toHaveBeenCalled();
		expect(recordFirstLanding).not.toHaveBeenCalled();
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

	it('lands as today when the Cloud assignment takes too long, and records that landing when the arm arrives', async () => {
		vi.useFakeTimers();
		let resolveAssignment = () => {};
		loadAssignment.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				resolveAssignment = resolve;
			}),
		);
		store.shouldLandOnCanvas = false;

		const landing = resolveFirstLanding('root');
		await vi.advanceTimersByTimeAsync(2000);

		expect(await landing).toBe(false);
		expect(recordFirstLanding).not.toHaveBeenCalled();

		resolveAssignment();
		await vi.advanceTimersByTimeAsync(0);

		expect(recordFirstLanding).toHaveBeenCalledWith('root', 'assistant');
	});

	it('records no late landing when another user signed in before the arm arrived', async () => {
		vi.useFakeTimers();
		let resolveAssignment = () => {};
		loadAssignment.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				resolveAssignment = resolve;
			}),
		);

		const landing = resolveFirstLanding('root');
		await vi.advanceTimersByTimeAsync(2000);
		await landing;

		useUsersStore().currentUserId = 'user-2';
		resolveAssignment();
		await vi.advanceTimersByTimeAsync(0);

		expect(recordFirstLanding).not.toHaveBeenCalled();
	});

	it('clears the timeout when the Cloud assignment loads in time', async () => {
		vi.useFakeTimers();

		await resolveFirstLanding('root');

		expect(vi.getTimerCount()).toBe(0);
	});
});
