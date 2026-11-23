import { z } from 'zod';

import { Config, Env, Nested } from '../decorators';

const flagSourceSchema = z.enum(['legacy', 'new']);

export type PostHogFlagSource = z.infer<typeof flagSourceSchema>;

@Config
class PostHogConfig {
	/** PostHog project API key for product analytics. */
	@Env('N8N_DIAGNOSTICS_POSTHOG_API_KEY')
	apiKey: string = 'phc_kMstNfAgBcBkWSh6KdsgN09heqqNe5VNmalHP1Ni9Q4';

	/** PostHog API host URL. */
	@Env('N8N_DIAGNOSTICS_POSTHOG_API_HOST')
	apiHost: string = 'https://ph.n8n.io';

	/**
	 * API key of a new PostHog project. When set, n8n also sends product
	 * analytics events to that project. When unset, n8n sends events to one
	 * project only.
	 */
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
	 * Which PostHog project decides feature flag values. One of `legacy`, `new`.
	 * This setting has no effect when you don't set a new project.
	 */
	@Env('N8N_DIAGNOSTICS_POSTHOG_FLAG_SOURCE', flagSourceSchema)
	flagSource: PostHogFlagSource = 'legacy';

	/**
	 * Comma-separated list of feature flag keys that the legacy project keeps
	 * deciding, for example `flag_a,flag_b`. This list applies only when the flag
	 * source is `new`.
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
