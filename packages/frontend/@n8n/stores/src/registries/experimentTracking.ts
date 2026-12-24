import type { FeatureFlags } from 'n8n-workflow';

/**
 * Which experiments the feature-flag store tracks, and the rules for each.
 *
 * The store is in a package, so it cannot import the shell's experiment
 * definitions. The shell registers them here once at boot, before the first
 * store exists. The store reads this registry each time it tracks, never when
 * it is created.
 *
 * The fallback tracks nothing and keeps autocapture off, so a test or a boot
 * path that registers nothing sends no participation event.
 */

/** Reads a flag for the current tracking pass: the local override first, then the evaluated flags. */
export type ExperimentVariantReader = (name: string) => FeatureFlags[string] | undefined;

export interface ExperimentTrackingRule {
	/**
	 * 'participation': no participation event until `setExperimentEligible(name, true)`.
	 * 'participationAndExposure': the same, and `trackExposure(name)` also waits.
	 */
	requiresEligibility?: 'participation' | 'participationAndExposure';
	/** The participation event reports `getVariant(name)`, local override included. Default: the evaluated flag. */
	reportsLiveVariant?: boolean;
	/** Return false to skip the participation event. */
	shouldTrack?: (getVariant: ExperimentVariantReader) => boolean;
}

export interface ExperimentTracking {
	/** Experiments that get a participation event when flags resolve. */
	experimentsToTrack: readonly string[];
	/** Boolean flag that turns PostHog autocapture on at init. None registered: autocapture stays off. */
	autocaptureFlag?: string;
	/** Rules by experiment name. An experiment with no rule is tracked when its variant is known. */
	rules?: Readonly<Record<string, ExperimentTrackingRule>>;
}

const nothingRegistered: ExperimentTracking = { experimentsToTrack: [] };

let registered: ExperimentTracking | undefined;

export function setExperimentTracking(tracking: ExperimentTracking): void {
	registered = tracking;
}

export function getExperimentTracking(): ExperimentTracking {
	return registered ?? nothingRegistered;
}

/** Test isolation only. */
export function clearExperimentTracking(): void {
	registered = undefined;
}
