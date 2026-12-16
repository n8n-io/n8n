import { createPinia, setActivePinia } from 'pinia';
import { usePostHog, waitForFeatureFlagsWithTimeout } from '@/app/stores/posthog.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import type { FrontendSettings } from '@n8n/api-types';
import {
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	MCP_DISCOVERY_EXPERIMENT,
	// EOF Experiment cleanup
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT,
	// EOF Experiment cleanup
	ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT,
	LOCAL_STORAGE_EXPERIMENT_OVERRIDES,
} from '@/app/constants';
import {
	AGENT_BUILDER_EXPERIMENT_COHORT as COHORT,
	AGENT_BUILDER_CHAT_WIDTH_EXPERIMENT as WIDTH,
	AGENT_BUILDER_TEST_TOGGLE_EXPERIMENT as TOGGLE,
} from '@/app/constants/experiments';
import { nextTick } from 'vue';
import { defaultSettings } from '@n8n/frontend-test-utils';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import type { FeatureFlags } from 'n8n-workflow';
import postHogInitStub from '../../../public/static/posthog.init.js?raw';

export const DEFAULT_POSTHOG_SETTINGS: FrontendSettings['posthog'] = {
	enabled: true,
	apiHost: 'host',
	apiKey: 'key',
	disableSessionRecording: true,
	debug: false,
	proxy: 'proxy',
	projectMode: 'legacy',
	newApiKey: '',
	newApiHost: '',
};
const CURRENT_USER_ID = '1';
const CURRENT_INSTANCE_ID = '456';
const CURRENT_VERSION_CLI = '1.100.0';
let onFeatureFlagsCallback: ((keys: string[], map: FeatureFlags) => void) | undefined;
let postHogLoadedCallback: (() => void) | undefined;

function setSettings(overrides?: Partial<FrontendSettings>) {
	useSettingsStore().setSettings({
		...defaultSettings,
		posthog: DEFAULT_POSTHOG_SETTINGS,
		instanceId: CURRENT_INSTANCE_ID,
		...overrides,
	} as FrontendSettings);

	useRootStore().setInstanceId(CURRENT_INSTANCE_ID);
	useRootStore().setVersionCli(CURRENT_VERSION_CLI);
}

function setCurrentUser() {
	useUsersStore().addUsers([
		{
			id: CURRENT_USER_ID,
			isPending: false,
		},
	]);

	useUsersStore().currentUserId = CURRENT_USER_ID;
}

function resetStores() {
	useSettingsStore().reset();

	const usersStore = useUsersStore();
	usersStore.initialized = false;
	usersStore.currentUserId = null;
	usersStore.usersById = {};

	const cloudPlanStore = useCloudPlanStore();
	cloudPlanStore.currentUserCloudInfo = null;
}

function setup() {
	setActivePinia(createPinia());
	const localStorageItems = new Map<string, string>();
	Object.defineProperty(window, 'localStorage', {
		configurable: true,
		value: {
			getItem: (key: string) => localStorageItems.get(key) ?? null,
			setItem: (key: string, value: string) => {
				localStorageItems.set(key, value);
			},
			removeItem: (key: string) => {
				localStorageItems.delete(key);
			},
			clear: () => localStorageItems.clear(),
		},
	});
	window.featureFlags = undefined;
	postHogLoadedCallback = undefined;
	window.posthog = {
		init: (_key, options) => {
			postHogLoadedCallback = (options as { loaded?: () => void } | undefined)?.loaded;
		},
		identify: () => {},
		group: () => {},
		capture: () => {},
		onFeatureFlags: (callback) => {
			onFeatureFlagsCallback = callback;
		},
	};

	const telemetry = useTelemetry();

	vi.spyOn(window.posthog, 'init');
	vi.spyOn(window.posthog, 'identify');
	vi.spyOn(window.posthog, 'group');
	vi.spyOn(window.posthog, 'capture');
	vi.spyOn(telemetry, 'track');
}

describe('Posthog store', () => {
	it('queues group calls in the PostHog bootstrap stub', () => {
		const [, queuedMethods = ''] = postHogInitStub.match(/o\s*=\s*'([^']+)'\.split/s) ?? [];

		expect(queuedMethods.split(/\s+/)).toContain('group');
	});

	describe('should not init', () => {
		beforeEach(() => {
			setup();
		});

		it('should not init if posthog is not enabled', () => {
			setSettings({ posthog: { ...DEFAULT_POSTHOG_SETTINGS, enabled: false } });
			setCurrentUser();
			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.init).not.toHaveBeenCalled();
		});

		it('should keep serverside flags and payloads if posthog is not enabled', async () => {
			setSettings({ posthog: { ...DEFAULT_POSTHOG_SETTINGS, enabled: false } });
			setCurrentUser();
			const posthog = usePostHog();
			posthog.init({ test: 'variant', enabled_flag: true }, { test: 'payload' });

			expect(window.posthog?.init).not.toHaveBeenCalled();
			expect(posthog.getVariant('test')).toBe('variant');
			expect(posthog.isFeatureEnabled('enabled_flag')).toBe(true);
			expect(posthog.getFeatureFlagPayload('test')).toBe('payload');
			expect(posthog.hasPendingFeatureFlags()).toBe(false);
			expect(await posthog.waitForFeatureFlags()).toEqual({
				test: 'variant',
				enabled_flag: true,
			});
		});

		it('should not init if user is not logged in', () => {
			setSettings();
			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.init).not.toHaveBeenCalled();
		});

		afterEach(() => {
			resetStores();
		});
	});

	describe('should init posthog', () => {
		beforeEach(() => {
			setup();
			setSettings();
			setCurrentUser();
			onFeatureFlagsCallback = undefined;
			postHogLoadedCallback = undefined;
		});

		it('should init store with serverside flags', () => {
			const TEST = 'test';
			const flags = {
				[TEST]: 'variant',
			};
			const posthog = usePostHog();
			posthog.init(flags);

			expect(posthog.getVariant('test')).toEqual(flags[TEST]);
			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({
					bootstrap: {
						distinctID: `${CURRENT_INSTANCE_ID}#${CURRENT_USER_ID}`,
						isIdentifiedID: true,
						featureFlags: flags,
					},
				}),
			);
		});

		it('bootstraps remote config payloads and clears them on reset', () => {
			const flags = { 'config-form-url': true };
			const payloads = { 'config-form-url': 'https://example.com/form' };
			const posthog = usePostHog();

			posthog.init(flags, payloads);

			expect(posthog.getFeatureFlagPayload('config-form-url')).toBe(payloads['config-form-url']);
			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({
					bootstrap: {
						distinctID: `${CURRENT_INSTANCE_ID}#${CURRENT_USER_ID}`,
						isIdentifiedID: true,
						featureFlags: flags,
						featureFlagPayloads: payloads,
					},
				}),
			);

			posthog.reset();
			expect(posthog.getFeatureFlagPayload('config-form-url')).toBeUndefined();
		});

		it('enables autocapture when the server-evaluated flag is on', () => {
			const posthog = usePostHog();
			posthog.init({ [ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT.name]: true });

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({
					autocapture: {
						element_attribute_ignorelist: expect.arrayContaining([
							'data-node-name',
							'title',
							'alt',
							'data-value',
						]),
					},
				}),
			);
		});

		it('masks the text of captured elements', () => {
			const posthog = usePostHog();
			posthog.init({ [ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT.name]: true });

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({ mask_all_text: true }),
			);
		});

		it('keeps autocapture off when the flag is off', () => {
			const posthog = usePostHog();
			posthog.init({ [ENABLE_POSTHOG_AUTOCAPTURE_EXPERIMENT.name]: false });

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({ autocapture: false }),
			);
		});

		it('keeps autocapture off when flags are not bootstrapped', () => {
			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({ autocapture: false }),
			);
		});

		it('disables client-side flag refetch when flags are bootstrapped', () => {
			const posthog = usePostHog();
			posthog.init({ test: 'variant' });

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({
					advanced_disable_feature_flags: true,
				}),
			);
		});

		it('keeps client-side flag refetch when flags are not bootstrapped', () => {
			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.not.objectContaining({
					advanced_disable_feature_flags: expect.anything(),
				}),
			);
		});

		it('does not request tracing headers when session recording is disabled', () => {
			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.not.objectContaining({
					tracing_headers: expect.anything(),
				}),
			);
		});

		it('requests tracing headers for the REST host when session recording is enabled', () => {
			setSettings({
				posthog: { ...DEFAULT_POSTHOG_SETTINGS, disableSessionRecording: false },
			});

			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({
					tracing_headers: [window.location.hostname],
				}),
			);
		});

		it('should identify user', () => {
			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.identify).not.toHaveBeenCalled();

			postHogLoadedCallback?.();

			const userId = `${CURRENT_INSTANCE_ID}#${CURRENT_USER_ID}`;
			expect(window.posthog?.identify).toHaveBeenCalledWith(userId, {
				instance_id: CURRENT_INSTANCE_ID,
				version_cli: CURRENT_VERSION_CLI,
			});
		});

		it('re-identifies without re-initializing when the SDK is already loaded', () => {
			const posthog = usePostHog();
			posthog.init();
			postHogLoadedCallback?.();

			// logout → a different user logs in, without a page reload
			posthog.reset();
			vi.mocked(window.posthog!.init!).mockClear();
			vi.mocked(window.posthog!.identify!).mockClear();
			vi.mocked(window.posthog!.group!).mockClear();
			window.posthog!.__loaded = true;

			const OTHER_USER_ID = '2';
			useUsersStore().addUsers([{ id: OTHER_USER_ID, isPending: false }]);
			useUsersStore().currentUserId = OTHER_USER_ID;

			posthog.init();

			expect(window.posthog?.init).not.toHaveBeenCalled();
			expect(window.posthog?.identify).toHaveBeenCalledWith(
				`${CURRENT_INSTANCE_ID}#${OTHER_USER_ID}`,
				expect.objectContaining({ instance_id: CURRENT_INSTANCE_ID }),
			);
			expect(window.posthog?.group).toHaveBeenCalledWith('company', CURRENT_INSTANCE_ID);
		});

		it('identifies the instance group', () => {
			const posthog = usePostHog();
			posthog.init();

			expect(window.posthog?.group).not.toHaveBeenCalled();

			postHogLoadedCallback?.();

			expect(window.posthog?.group).toHaveBeenCalledWith('company', CURRENT_INSTANCE_ID);
		});

		it('captures events with the provided properties', () => {
			const posthog = usePostHog();

			posthog.capture('Test event', { test: 'value' });

			expect(window.posthog?.capture).toHaveBeenCalledWith('Test event', {
				test: 'value',
			});
		});

		it('preserves existing captured event groups', () => {
			const posthog = usePostHog();

			posthog.capture('Test event', {
				test: 'value',
				$groups: {
					organization: 'n8n',
				},
			});

			expect(window.posthog?.capture).toHaveBeenCalledWith('Test event', {
				test: 'value',
				$groups: {
					organization: 'n8n',
				},
			});
		});

		it('overrides feature flag values and payloads', async () => {
			const flags = {
				test: 'variant',
				'value-only': 'variant',
			};
			const payloads = {
				test: 'server-payload',
				'value-only': 'server-payload',
			};
			const posthog = usePostHog();
			posthog.init(flags, payloads);

			window.featureFlags?.override('test', 'override', 'override-payload');
			await nextTick();
			window.featureFlags?.override('value-only', 'variant');
			await nextTick();

			expect(posthog.getVariant('test')).toEqual('override');
			expect(posthog.getFeatureFlagPayload('test')).toEqual('override-payload');
			expect(posthog.getFeatureFlagPayload('value-only')).toBeUndefined();
			expect(window.posthog?.init).toHaveBeenCalled();
			expect(window.localStorage.getItem(LOCAL_STORAGE_EXPERIMENT_OVERRIDES)).toEqual(
				JSON.stringify({
					test: { value: 'override', payload: 'override-payload' },
					'value-only': { value: 'variant' },
				}),
			);
		});

		it('loads legacy value-only overrides', () => {
			window.localStorage.setItem(
				LOCAL_STORAGE_EXPERIMENT_OVERRIDES,
				JSON.stringify({ test: 'override' }),
			);

			const posthog = usePostHog();
			posthog.init({ test: 'variant' }, { test: 'server-payload' });

			expect(posthog.getVariant('test')).toEqual('override');
			expect(posthog.getFeatureFlagPayload('test')).toBeUndefined();
		});

		it('loads flags and payloads from client-side evaluation when server flags are unavailable', async () => {
			const remoteConfigKey = 'config-form-url';
			const remoteUrl = 'https://example.com/form';
			window.posthog!.getFeatureFlagPayload = vi.fn((key) =>
				key === remoteConfigKey ? remoteUrl : null,
			);
			const posthog = usePostHog();
			posthog.init();

			expect(posthog.hasPendingFeatureFlags()).toBe(true);
			expect(onFeatureFlagsCallback).toBeDefined();

			let resolved = false;
			const waitForFlags = posthog.waitForFeatureFlags().then(() => {
				resolved = true;
			});

			await Promise.resolve();
			expect(resolved).toBe(false);

			onFeatureFlagsCallback?.([], {
				test: 'variant',
				[remoteConfigKey]: true,
				'flag-without-payload': true,
			});
			await waitForFlags;

			expect(posthog.hasPendingFeatureFlags()).toBe(false);
			expect(posthog.getVariant('test')).toEqual('variant');
			expect(posthog.getFeatureFlagPayload(remoteConfigKey)).toBe(remoteUrl);
			expect(posthog.getFeatureFlagPayload('flag-without-payload')).toBeUndefined();
		});

		describe('trackExposure', () => {
			it('fires the native exposure event for a resolved variant', () => {
				const posthog = usePostHog();
				posthog.init({ test: 'variant' });

				posthog.trackExposure('test');

				expect(window.posthog?.capture).toHaveBeenCalledWith('$feature_flag_called', {
					$feature_flag: 'test',
					$feature_flag_response: 'variant',
				});
			});

			it('does not fire the exposure event twice for the same variant', () => {
				const posthog = usePostHog();
				posthog.init({ test: 'variant' });

				posthog.trackExposure('test');
				posthog.trackExposure('test');

				expect(window.posthog?.capture).toHaveBeenCalledTimes(1);
			});

			it('re-fires the exposure event when the variant changes', () => {
				const posthog = usePostHog();
				posthog.init({ test: 'variant' });

				posthog.trackExposure('test');
				posthog.overrides.test = { value: 'variant-2' };
				posthog.trackExposure('test');

				expect(window.posthog?.capture).toHaveBeenCalledTimes(2);
				expect(window.posthog?.capture).toHaveBeenLastCalledWith('$feature_flag_called', {
					$feature_flag: 'test',
					$feature_flag_response: 'variant-2',
				});
			});

			it('skips flags with no variant or a disabled boolean flag', () => {
				const posthog = usePostHog();
				posthog.init({ enabled_flag: false });

				posthog.trackExposure('missing_flag');
				posthog.trackExposure('enabled_flag');

				expect(window.posthog?.capture).not.toHaveBeenCalled();
			});

			it('re-fires the exposure event after reset clears the dedupe cache', () => {
				const posthog = usePostHog();
				posthog.overrides.test = { value: 'variant' };

				posthog.trackExposure('test');
				posthog.trackExposure('test');
				expect(window.posthog?.capture).toHaveBeenCalledTimes(1);

				posthog.reset();
				posthog.trackExposure('test');

				expect(window.posthog?.capture).toHaveBeenCalledTimes(2);
			});
		});

		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		describe('MCP discovery eligibility', () => {
			const key = MCP_DISCOVERY_EXPERIMENT.name;
			const participationEvent = TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT;

			beforeEach(() => vi.useFakeTimers());
			afterEach(() => vi.useRealTimers());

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
					posthog.setMcpDiscoveryEligible(true);
					posthog.setMcpDiscoveryEligible(true);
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
				posthog.setMcpDiscoveryEligible(true);
				posthog.trackExposure(key);
				posthog.trackExposure(key);
				expect(posthog.getVariant(key)).toBe('control');
				expect(useTelemetry().track).toHaveBeenCalledExactlyOnceWith(participationEvent, {
					name: key,
					variant: 'control',
				});
				expect(window.posthog?.capture).toHaveBeenCalledExactlyOnceWith('$feature_flag_called', {
					$feature_flag: key,
					$feature_flag_response: 'control',
				});
			});

			it('records a new live variant after eligibility without overwriting it', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'control' });
				posthog.setMcpDiscoveryEligible(true);
				posthog.overrides[key] = { value: 'variant' };
				posthog.setMcpDiscoveryEligible(true);
				expect(useTelemetry().track).toHaveBeenCalledTimes(2);
				expect(useTelemetry().track).toHaveBeenLastCalledWith(participationEvent, {
					name: key,
					variant: 'variant',
				});
			});

			it('stops tracking when eligibility is cleared without changing the flag', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				posthog.setMcpDiscoveryEligible(true);
				posthog.setMcpDiscoveryEligible(false);
				posthog.trackExposure(key);
				expect(posthog.getVariant(key)).toBe('variant');
				expect(window.posthog?.capture).not.toHaveBeenCalled();
			});

			it('clears eligibility and tracking deduplication on reset', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				posthog.setMcpDiscoveryEligible(true);
				posthog.trackExposure(key);
				posthog.reset();
				posthog.init({ [key]: 'variant' });
				posthog.trackExposure(key);
				expect(window.posthog?.capture).toHaveBeenCalledTimes(1);
				posthog.setMcpDiscoveryEligible(true);
				posthog.trackExposure(key);
				expect(useTelemetry().track).toHaveBeenCalledTimes(2);
				expect(window.posthog?.capture).toHaveBeenCalledTimes(2);
			});
		});
		// EOF Experiment cleanup

		it.each([COHORT.chatWidth, COHORT.testToggle, COHORT.outside])(
			'tracks only the agent experiment assigned by cohort %s',
			async (cohort) => {
				vi.useFakeTimers();
				try {
					usePostHog().init({
						[COHORT.name]: cohort,
						[WIDTH.name]: WIDTH.wide,
						[TOGGLE.name]: TOGGLE.current,
					});
					await vi.advanceTimersByTimeAsync(2000);
					for (const [key, expectedCohort] of [
						[WIDTH.name, COHORT.chatWidth],
						[TOGGLE.name, COHORT.testToggle],
					]) {
						const assertion = expect(useTelemetry().track);
						if (cohort === expectedCohort) {
							assertion.toHaveBeenCalledWith(
								TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT,
								expect.objectContaining({ name: key }),
							);
						} else {
							assertion.not.toHaveBeenCalledWith(
								TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT,
								expect.objectContaining({ name: key }),
							);
						}
					}
				} finally {
					vi.useRealTimers();
				}
			},
		);

		// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		describe('taxonomy inspiration eligibility', () => {
			const key = INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name;
			const participationEvent = TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT;

			beforeEach(() => vi.useFakeTimers());
			afterEach(() => vi.useRealTimers());

			it('does not record participation before the user is known to be sales and marketing', () => {
				const posthog = usePostHog();
				posthog.init({ [key]: 'variant' });
				vi.advanceTimersByTime(2000);

				expect(posthog.getVariant(key)).toBe('variant');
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
					posthog.setTaxonomyInspirationEligible(true);
					posthog.setTaxonomyInspirationEligible(true);
					vi.advanceTimersByTime(2000);

					expect(useTelemetry().track).toHaveBeenCalledExactlyOnceWith(participationEvent, {
						name: key,
						variant,
					});
				},
			);
		});
		// EOF Experiment cleanup

		afterEach(() => {
			resetStores();
			window.localStorage.clear();
			window.featureFlags = undefined;
		});
	});

	describe('waitForFeatureFlagsWithTimeout', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('resolves once the flags settle, and clears its own timeout', async () => {
			const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
			const store = {
				waitForFeatureFlags: vi.fn().mockResolvedValue(undefined),
			} as unknown as ReturnType<typeof usePostHog>;

			const promise = waitForFeatureFlagsWithTimeout(store, 3000);
			await vi.advanceTimersByTimeAsync(0);
			await promise;

			expect(store.waitForFeatureFlags).toHaveBeenCalled();
			expect(clearTimeoutSpy).toHaveBeenCalled();
		});

		it('resolves after timeoutMs when the flags never settle', async () => {
			const store = {
				waitForFeatureFlags: vi.fn(async () => await new Promise<void>(() => {})),
			} as unknown as ReturnType<typeof usePostHog>;

			let resolved = false;
			void waitForFeatureFlagsWithTimeout(store, 3000).then(() => {
				resolved = true;
			});

			await vi.advanceTimersByTimeAsync(2999);
			expect(resolved).toBe(false);

			await vi.advanceTimersByTimeAsync(1);
			expect(resolved).toBe(true);
		});
	});
});

describe('Posthog store, new project (spike)', () => {
	const ANALYTICS_USER_ID = '019b2a6e-aaaa-7bbb-8ccc-000000000001';
	const newProject = { capture: vi.fn(), group: vi.fn(), identify: vi.fn(), reset: vi.fn() };

	const setNewProjectUser = () => {
		const user = { id: CURRENT_USER_ID, isPending: false, analyticsUserId: ANALYTICS_USER_ID };
		useUsersStore().addUsers([user]);
		useUsersStore().currentUserId = CURRENT_USER_ID;
	};

	beforeEach(() => {
		setup();
		vi.clearAllMocks();
	});

	it.each(['dual', 'new'] as const)(
		'starts a named instance on the analytics user id in the %s mode',
		(projectMode) => {
			setSettings({
				posthog: {
					...DEFAULT_POSTHOG_SETTINGS,
					projectMode,
					newApiKey: 'new-key',
					newApiHost: 'new-host',
				},
			});
			setNewProjectUser();

			usePostHog().init({ flag: true });

			expect(window.posthog?.init).toHaveBeenCalledWith(
				'new-key',
				expect.objectContaining({
					api_host: 'new-host',
					advanced_disable_feature_flags: projectMode === 'dual',
					bootstrap: { distinctID: ANALYTICS_USER_ID, isIdentifiedID: true },
				}),
				'n8nNewProject',
			);
			// The legacy instance keeps its own id.
			expect(window.posthog?.init).toHaveBeenCalledWith(
				DEFAULT_POSTHOG_SETTINGS.apiKey,
				expect.objectContaining({
					bootstrap: expect.objectContaining({
						distinctID: `${CURRENT_INSTANCE_ID}#${CURRENT_USER_ID}`,
					}),
				}),
			);
		},
	);

	it('starts no named instance in the legacy mode', () => {
		setSettings();
		setNewProjectUser();

		usePostHog().init({ flag: true });

		expect(window.posthog?.init).toHaveBeenCalledTimes(1);
	});

	it('sends captures to both instances, without the email to the new one', () => {
		setSettings();
		if (window.posthog) window.posthog.n8nNewProject = newProject;

		usePostHog().capture('Workflow saved', { user_email: 'a@b.c', workflow_id: '1' });

		expect(window.posthog?.capture).toHaveBeenCalledWith('Workflow saved', {
			user_email: 'a@b.c',
			workflow_id: '1',
		});
		expect(newProject.capture).toHaveBeenCalledWith('Workflow saved', { workflow_id: '1' });
	});
});
