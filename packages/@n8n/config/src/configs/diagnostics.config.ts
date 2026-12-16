import { z } from 'zod';

import { Config, Env, Nested } from '../decorators';

const projectModeSchema = z.enum(['legacy', 'dual', 'new']);

export type PostHogProjectMode = z.infer<typeof projectModeSchema>;

@Config
class PostHogConfig {
	/** PostHog project API key for product analytics. */
	@Env('N8N_DIAGNOSTICS_POSTHOG_API_KEY')
	apiKey: string = 'phc_kMstNfAgBcBkWSh6KdsgN09heqqNe5VNmalHP1Ni9Q4';

	/** PostHog API host URL. */
	@Env('N8N_DIAGNOSTICS_POSTHOG_API_HOST')
	apiHost: string = 'https://ph.n8n.io';

	/**
	 * Which PostHog projects receive product analytics. One of:
	 * - `legacy`: only the legacy project, as before.
	 * - `dual`: both projects. The legacy project decides feature flags.
	 * - `new`: only the new project. The new project decides feature flags,
	 *   except the flags in `N8N_DIAGNOSTICS_POSTHOG_LEGACY_FLAG_KEYS`.
	 *
	 * The new project gets the analytics user id as the distinct id and the
	 * instance as a group. It needs `N8N_DIAGNOSTICS_POSTHOG_NEW_API_KEY`.
	 */
	@Env('N8N_DIAGNOSTICS_POSTHOG_PROJECT_MODE', projectModeSchema)
	projectMode: PostHogProjectMode = 'legacy';

	/** API key of the new PostHog project. */
	@Env('N8N_DIAGNOSTICS_POSTHOG_NEW_API_KEY')
	newApiKey: string = '';

	/**
	 * Host URL of the new PostHog project, for example
	 * `https://eu.i.posthog.com`. When unset, n8n uses the host of the legacy
	 * project.
	 */
	@Env('N8N_DIAGNOSTICS_POSTHOG_NEW_API_HOST')
	newApiHost: string = '';

	/**
	 * Comma-separated list of feature flag keys that the legacy project keeps
	 * deciding, for example `flag_a,flag_b`. This list applies only in the `new`
	 * project mode.
	 */
	@Env('N8N_DIAGNOSTICS_POSTHOG_LEGACY_FLAG_KEYS')
	legacyFlagKeys: string = '';
}

@Config
export class DiagnosticsConfig {
	/** Whether anonymous diagnostics and telemetry are enabled for this instance. */
	@Env('N8N_DIAGNOSTICS_ENABLED')
	enabled: boolean = true;

	/** Telemetry endpoint config for the frontend (format: key;baseUrl). */
	@Env('N8N_DIAGNOSTICS_CONFIG_FRONTEND')
	frontendConfig: string = '1zPn9bgWPzlQc0p8Gj1uiK6DOTn;https://telemetry.n8n.io';

	/** Telemetry endpoint config for the backend (format: key;baseUrl). */
	@Env('N8N_DIAGNOSTICS_CONFIG_BACKEND')
	backendConfig: string = '1zPn7YoGC3ZXE9zLeTKLuQCB4F6;https://telemetry.n8n.io';

	@Nested
	posthogConfig: PostHogConfig;
}
