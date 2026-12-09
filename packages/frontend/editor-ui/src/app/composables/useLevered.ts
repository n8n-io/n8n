import { computed } from 'vue';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { ExposureEvent, LeveredClient } from '@levered_dev/sdk';

export const LEVERED_API_URL = 'https://api.levered.dev';

type VariantValues = Record<string, string | number | boolean>;

export type LeveredVariantResult<T extends VariantValues> = {
	/** The variant to render. Equals the fallback when `source` is `fallback`. */
	variant: T;
	/** `levered` when the API answered. `fallback` when Levered is off or failed. */
	source: 'levered' | 'fallback';
	/** The user is in the holdout. Render today's version. */
	isHoldout: boolean;
};

let clientPromise: Promise<LeveredClient> | undefined;
let exposureHandler: ((event: ExposureEvent) => void) | undefined;

/** One client for the whole session. It keeps the in-memory variant cache. */
async function getClient(onExposure: (event: ExposureEvent) => void): Promise<LeveredClient> {
	// The latest handler wins, so the client never calls a stale telemetry instance.
	exposureHandler = onExposure;
	clientPromise ??= import('@levered_dev/sdk').then(
		({ LeveredClient }) =>
			new LeveredClient({
				apiUrl: LEVERED_API_URL,
				onExposure: (event) => exposureHandler?.(event),
			}),
	);
	return await clientPromise;
}

/** Test helper. Drops the shared client and its cache. */
export function resetLeveredClient() {
	clientPromise = undefined;
	exposureHandler = undefined;
}

/**
 * Requests a variant from Levered for the current user.
 *
 * Levered runs on Cloud only. On self-hosted instances, and on any error, the
 * composable returns the fallback, which must be today's version.
 *
 * The Levered SDK calls `onExposure` when it fetches a variant. The composable
 * forwards that event to the "User exposed to Levered experiment" telemetry
 * event. The data warehouse builds the exposure table from there.
 */
export function useLevered() {
	const settingsStore = useSettingsStore();
	const rootStore = useRootStore();
	const usersStore = useUsersStore();
	const telemetry = useTelemetry();

	/** Same ID that the editor sends to PostHog and Rudderstack. */
	const anonymousId = computed(() => {
		const instanceId = rootStore.instanceId;
		const userId = usersStore.currentUserId;
		return instanceId && userId ? `${instanceId}#${userId}` : undefined;
	});

	const isEnabled = computed(
		() => settingsStore.isCloudDeployment === true && anonymousId.value !== undefined,
	);

	function trackExposure(event: ExposureEvent) {
		telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_EXPOSED_TO_LEVERED_EXPERIMENT, {
			optimization_id: event.optimizationId,
			optimization_name: event.optimizationName,
			variant: JSON.stringify(event.variant),
			is_holdout: event.isHoldout,
			trained: event.trained,
			exposed_at: event.timestamp,
		});
	}

	async function getVariant<T extends VariantValues>(options: {
		optimizationId: string;
		fallback: T;
		context?: Record<string, unknown>;
	}): Promise<LeveredVariantResult<T>> {
		const { optimizationId, fallback, context } = options;
		const fallbackResult: LeveredVariantResult<T> = {
			variant: fallback,
			source: 'fallback',
			isHoldout: false,
		};

		if (!isEnabled.value || anonymousId.value === undefined) return fallbackResult;

		try {
			const client = await getClient(trackExposure);
			const result = await client.getVariant({
				anonymousId: anonymousId.value,
				optimizationId,
				context,
			});

			// `null` means a failed request. An empty variant means that the API has none to serve.
			if (!result || Object.keys(result.variant).length === 0) return fallbackResult;

			return {
				// The caller's fallback defines the shape. Levered values override it per factor.
				// The holdout is the control group, so it always gets the fallback.
				variant: result.isHoldout ? fallback : { ...fallback, ...result.variant },
				source: 'levered',
				isHoldout: result.isHoldout,
			};
		} catch {
			return fallbackResult;
		}
	}

	return { isEnabled, anonymousId, getVariant };
}
