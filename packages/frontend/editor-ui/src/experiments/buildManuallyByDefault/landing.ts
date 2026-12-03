import { useUsersStore } from '@n8n/stores/users.store';

import {
	type FirstLandingEntryPoint,
	useBuildManuallyByDefaultStore,
} from './stores/buildManuallyByDefault.store';

const ASSIGNMENT_WAIT_TIMEOUT_MS = 2000;

/**
 * Runs on the first landing of each user: `/` or the n8n Cloud onboarding link.
 * Records it in every arm. Returns true in the canvas arms, which then open a new
 * workflow instead of the Assistant.
 */
export async function resolveFirstLanding(entryPoint: FirstLandingEntryPoint): Promise<boolean> {
	const store = useBuildManuallyByDefaultStore();
	// Only a new owner can have a first landing. Everybody else lands at once.
	if (!store.mayHaveFirstLanding()) return false;

	const usersStore = useUsersStore();
	const userId = usersStore.currentUserId;

	// A slow Cloud account must not block the landing. Without an arm, the user lands as today.
	let timer: ReturnType<typeof setTimeout> | undefined;
	const loaded = store.loadAssignment().then(() => true);
	const inTime = await Promise.race([
		loaded,
		new Promise<false>((resolve) => {
			timer = setTimeout(() => resolve(false), ASSIGNMENT_WAIT_TIMEOUT_MS);
		}),
	]);
	clearTimeout(timer);

	if (!inTime) {
		// The user gets today's landing. Record it when the arm arrives, so that a later
		// visit does not count as the first landing and does not redirect. Skip it when
		// another user signed in meanwhile: that user did not land.
		void loaded.then(() => {
			if (usersStore.currentUserId === userId) store.recordFirstLanding(entryPoint, 'assistant');
		});
		return false;
	}

	const landsOnCanvas = store.shouldLandOnCanvas;
	store.recordFirstLanding(entryPoint);
	return landsOnCanvas;
}
