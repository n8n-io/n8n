import type { Cloud } from '@n8n/rest-api-client/api/cloudPlans';

import {
	BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT as EXPERIMENT,
	NEW_CLOUD_ONBOARDING_TRACKS as TRACKS,
} from '@/app/constants/experiments';

export type BuildManuallyByDefaultVariant =
	| typeof EXPERIMENT.control
	| typeof EXPERIMENT.canvas
	| typeof EXPERIMENT.canvasComposer;

const VARIANTS: readonly BuildManuallyByDefaultVariant[] = [
	EXPERIMENT.control,
	EXPERIMENT.canvas,
	EXPERIMENT.canvasComposer,
];

function isVariant(value: unknown): value is BuildManuallyByDefaultVariant {
	return VARIANTS.some((variant) => variant === value);
}

/**
 * Returns the arm that n8n Cloud assigned at signup and saved on the Cloud account.
 * Cloud evaluates both flags one time, so the editor and Cloud never disagree on the
 * track. Users on the other onboarding track, or without a saved arm, take no part.
 */
export function getCloudAssignedVariant(
	account: Cloud.UserAccount | null | undefined,
): BuildManuallyByDefaultVariant | undefined {
	if (account?.onboardingTrack !== TRACKS.buildManually) return undefined;
	return isVariant(account.buildManuallyVariant) ? account.buildManuallyVariant : undefined;
}
