import { createPinia, setActivePinia } from 'pinia';
import type { FrontendSettings } from '@n8n/api-types';
import { defaultSettings } from '@n8n/frontend-test-utils';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { usePostHog as usePackagePostHog } from '@n8n/stores/posthog.store';
import {
	clearExperimentTracking,
	getExperimentTracking,
} from '@n8n/stores/registries/experimentTracking';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	AA_EXPERIMENT_CHECK,
	AGENT_BUILDER_EXPERIMENT_COHORT as COHORT,
	AGENT_BUILDER_CHAT_WIDTH_EXPERIMENT as WIDTH,
	AGENT_BUILDER_TEST_TOGGLE_EXPERIMENT as TOGGLE,
	ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT,
	EXPERIMENTS_TO_TRACK,
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT,
	// EOF Experiment cleanup
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	MCP_DISCOVERY_EXPERIMENT,
	// EOF Experiment cleanup
} from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

import { registerExperimentTracking } from './experimentTracking.manifest';

const POSTHOG_SETTINGS: FrontendSettings['posthog'] = {
	enabled: true,
	apiHost: 'host',
	apiKey: 'key',
	disableSessionRecording: true,
	debug: false,
	proxy: 'proxy',
};
const participationEvent = TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT;

function setup() {
	setActivePinia(createPinia());
	useSettingsStore().setSettings({
		...defaultSettings,
		posthog: POSTHOG_SETTINGS,
	} as FrontendSettings);
	useUsersStore().addUsers([{ id: '1', isPending: false }]);
	useUsersStore().currentUserId = '1';
	window.featureFlags = undefined;
	window.posthog = {
		init: vi.fn(),
		identify: () => {},
		group: () => {},
		capture: vi.fn(),
	};
	vi.spyOn(useTelemetry(), 'track');
}

describe('registerExperimentTracking', () => {
	afterEach(() => {
		clearExperimentTracking();
		window.featureFlags = undefined;
		vi.useRealTimers();
	});

	it('leaves the store tracking nothing until it is called', () => {
		expect(getExperimentTracking().experimentsToTrack).toEqual([]);
	});

	it('serves the package store from the old path', () => {
		expect(usePostHog).toBe(usePackagePostHog);
	});

	describe('with the store', () => {
		beforeEach(() => {
			registerExperimentTracking();
			setup();
			vi.useFakeTimers();
		});

		it('tracks an experiment of the list that has no rule', () => {
			expect(EXPERIMENTS_TO_TRACK).toContain(AA_EXPERIMENT_CHECK.name);
			usePostHog().init({ [AA_EXPERIMENT_CHECK.name]: 'variant', not_in_the_list: 'variant' });
			vi.advanceTimersByTime(2000);

			expect(useTelemetry().track).toHaveBeenCalledExactlyOnceWith(participationEvent, {
				name: AA_EXPERIMENT_CHECK.name,
				variant: 'variant',
			});
		});

		it.each([
			[true, { element_attribute_ignorelist: expect.any(Array) }],
			[false, false],
		])('sets autocapture from the flag value %s', (enabled, autocapture) => {
			usePostHog().init({ [ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT.name]: enabled });

			expect(window.posthog?.init).toHaveBeenCalledWith(
				POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({ autocapture }),
			);
		});

		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		describe('MCP discovery eligibility', () => {
			const key = MCP_DISCOVERY_EXPERIMENT.name;

			it('makes the live flag available but does not track it before eligibility', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				posthog.trackExposure(key);
				vi.advanceTimersByTime(2000);
				expect(posthog.getVariant(key)).toBe('variant');
				expect(useTelemetry().track).not.toHaveBeenCalledWith(
					participationEvent,
					expect.objectContaining({ name: key }),
				);
				expect(window.posthog?.capture).not.toHaveBeenCalled();
			});

			it.each(['control', 'variant'] as const)(
				'tracks eligible %s immediately after init, once',
				(variant) => {
					const posthog = usePostHog();
					posthog.init({ [key]: variant });
					vi.advanceTimersByTime(100);
					posthog.setExperimentEligible(key, true);
					posthog.setExperimentEligible(key, true);
					vi.advanceTimersByTime(2000);
					expect(useTelemetry().track).toHaveBeenCalledExactlyOnceWith(participationEvent, {
						name: key,
						variant,
					});
				},
			);

			it('uses the live override for both participation and native exposure', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				posthog.overrides[key] = { value: 'control' };
				posthog.setExperimentEligible(key, true);
				posthog.trackExposure(key);
				posthog.trackExposure(key);
				expect(useTelemetry().track).toHaveBeenCalledExactlyOnceWith(participationEvent, {
					name: key,
					variant: 'control',
				});
				expect(window.posthog?.capture).toHaveBeenCalledExactlyOnceWith('$feature_flag_called', {
					$feature_flag: key,
					$feature_flag_response: 'control',
				});
			});

			it('clears eligibility on reset', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				posthog.setExperimentEligible(key, true);
				posthog.reset();
				posthog.init({ [key]: 'variant' });
				posthog.trackExposure(key);
				expect(useTelemetry().track).toHaveBeenCalledTimes(1);
				expect(window.posthog?.capture).not.toHaveBeenCalled();
			});
		});
		// EOF Experiment cleanup

		// Experiment cleanup (133_agent_builder_experiment_cohort)
		it.each([COHORT.chatWidth, COHORT.testToggle, COHORT.outside])(
			'tracks only the agent experiment assigned by cohort %s',
			(cohort) => {
				usePostHog().init({
					[COHORT.name]: cohort,
					[WIDTH.name]: WIDTH.wide,
					[TOGGLE.name]: TOGGLE.current,
				});
				vi.advanceTimersByTime(2000);
				for (const [key, expectedCohort] of [
					[WIDTH.name, COHORT.chatWidth],
					[TOGGLE.name, COHORT.testToggle],
				]) {
					const assertion = expect(useTelemetry().track);
					if (cohort === expectedCohort) {
						assertion.toHaveBeenCalledWith(
							participationEvent,
							expect.objectContaining({ name: key }),
						);
					} else {
						assertion.not.toHaveBeenCalledWith(
							participationEvent,
							expect.objectContaining({ name: key }),
						);
					}
				}
			},
		);
		// EOF Experiment cleanup

		// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		describe('taxonomy inspiration eligibility', () => {
			const key = INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name;

			it('does not record participation before the user is known to be sales and marketing', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				vi.advanceTimersByTime(2000);

				expect(useTelemetry().track).not.toHaveBeenCalledWith(
					participationEvent,
					expect.objectContaining({ name: key }),
				);
			});

			it.each(['control', 'variant'] as const)(
				'records participation once for an eligible %s user',
				(variant) => {
					const posthog = usePostHog();
					posthog.init({ [key]: variant });
					vi.advanceTimersByTime(100);
					posthog.setExperimentEligible(key, true);
					posthog.setExperimentEligible(key, true);
					vi.advanceTimersByTime(2000);

					expect(useTelemetry().track).toHaveBeenCalledExactlyOnceWith(participationEvent, {
						name: key,
						variant,
					});
				},
			);

			it('does not hold back the exposure event', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				posthog.trackExposure(key);

				expect(window.posthog?.capture).toHaveBeenCalledOnce();
			});
		});
		// EOF Experiment cleanup
	});
});
