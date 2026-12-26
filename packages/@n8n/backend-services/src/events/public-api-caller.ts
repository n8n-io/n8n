import type { PublicApiClient } from '@n8n/telemetry';

export type { PublicApiClient };

/** The client behind a public API call, or `false` when no public API route was used. */
export type PublicApiCaller = PublicApiClient | false;
