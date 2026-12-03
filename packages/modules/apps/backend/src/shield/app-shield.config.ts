import { APP_SHIELD_SEVERITIES } from '@n8n/api-types';
import { Config, Env } from '@n8n/config';
import { z } from 'zod';

// Names stay unchecked here: an unknown name must block publishing, not turn the checks off.
const providerList = z.string().transform((value) =>
	value
		.split(',')
		.map((name) => name.trim().toLowerCase())
		.filter((name) => name.length > 0),
);

const severity = z.enum(APP_SHIELD_SEVERITIES);
const timeoutMs = z.coerce
	.number()
	.int()
	.positive()
	.max(5 * 60 * 1000);

@Config
export class AppShieldConfig {
	/** Comma-separated list of security checks that run before an app version is published, for example `osv,webhook`. One of `osv` or `webhook` for each entry. When unset, n8n publishes apps without security checks. */
	@Env('N8N_APPS_SHIELD_PROVIDERS', providerList)
	providers: string[] = [];

	/** Lowest severity that blocks publishing. One of `info`, `low`, `medium`, `high`, `critical`. n8n still shows findings below this severity, but they don't block publishing. */
	@Env('N8N_APPS_SHIELD_BLOCK_SEVERITY', severity)
	// A plain string: the config loader rejects union types. The schema still checks the value.
	blockSeverity: string = 'high';

	/** Maximum time each security check can take, in milliseconds. If a check takes longer, n8n blocks the publish and shows which check didn't finish. */
	@Env('N8N_APPS_SHIELD_TIMEOUT_MS', timeoutMs)
	timeoutMs: number = 30_000;
}
