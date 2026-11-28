import { usePostHog, waitForFeatureFlagsWithTimeout } from '@/app/stores/posthog.store';

import {
	type FirstLandingEntryPoint,
	useBuildManuallyByDefaultStore,
} from './stores/buildManuallyByDefault.store';

const FLAG_WAIT_TIMEOUT_MS = 2000;

/**
 * Runs on the first landing of each user: `/` or the n8n Cloud onboarding link.
 * Records it in every arm. Returns true in the canvas arms, which then open a new
 * workflow instead of the Assistant.
 */
export async function resolveFirstLanding(entryPoint: FirstLandingEntryPoint): Promise<boolean> {
	await waitForFeatureFlagsWithTimeout(usePostHog(), FLAG_WAIT_TIMEOUT_MS);
	const store = useBuildManuallyByDefaultStore();
	const landsOnCanvas = store.shouldLandOnCanvas;
	store.recordFirstLanding(entryPoint);
	return landsOnCanvas;
}
