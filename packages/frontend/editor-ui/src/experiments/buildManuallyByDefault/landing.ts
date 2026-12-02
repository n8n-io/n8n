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
	// A slow Cloud account must not block the landing. Without an arm, the user lands as today.
	await Promise.race([
		store.loadAssignment(),
		new Promise((resolve) => setTimeout(resolve, ASSIGNMENT_WAIT_TIMEOUT_MS)),
	]);
	const landsOnCanvas = store.shouldLandOnCanvas;
	store.recordFirstLanding(entryPoint);
	return landsOnCanvas;
}
