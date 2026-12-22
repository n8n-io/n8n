import type { ExperimentTrackingRule } from '@n8n/stores/registries/experimentTracking';
import { setExperimentTracking } from '@n8n/stores/registries/experimentTracking';
import {
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	MCP_DISCOVERY_EXPERIMENT,
	// EOF Experiment cleanup
	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	MCP_TRIAL_EXPERIMENT,
	// EOF Experiment cleanup
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT,
	// EOF Experiment cleanup
	ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT,
	EXPERIMENTS_TO_TRACK,
} from '@/app/constants/experiments';

/**
 * The experiments that the feature-flag store tracks, and their rules. The store
 * is in `@n8n/stores` and cannot import the experiment definitions. Without this
 * registration the store sends no participation event and keeps autocapture off.
 */
export const registerExperimentTracking = () => {
	const rules: Record<string, ExperimentTrackingRule> = {};

	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	rules[MCP_DISCOVERY_EXPERIMENT.name] = {
		requiresEligibility: 'participationAndExposure',
		reportsLiveVariant: true,
	};
	// EOF Experiment cleanup
	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	rules[MCP_TRIAL_EXPERIMENT.name] = {
		requiresEligibility: 'participationAndExposure',
		reportsLiveVariant: true,
	};
	// EOF Experiment cleanup

	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	// Sales and Marketing respondents only. Not eligible until the survey answer is known.
	rules[INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name] = {
		requiresEligibility: 'participation',
	};
	// EOF Experiment cleanup

	setExperimentTracking({
		experimentsToTrack: EXPERIMENTS_TO_TRACK,
		autocaptureFlag: ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT.name,
		rules,
	});
};
