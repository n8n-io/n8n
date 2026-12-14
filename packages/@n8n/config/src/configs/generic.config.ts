import { z } from 'zod';

import { Config, Env } from '../decorators';

const releaseChannelSchema = z.enum(['stable', 'beta', 'nightly', 'dev', 'rc']);
type ReleaseChannel = z.infer<typeof releaseChannelSchema>;

@Config
export class GenericConfig {
	/** Default timezone for the instance. Can be overridden per workflow. */
	@Env('GENERIC_TIMEZONE')
	timezone: string = 'America/New_York';

	/** Release channel (for example, stable, beta, nightly). Affects update checks and some defaults. */
	@Env('N8N_RELEASE_TYPE', releaseChannelSchema)
	releaseChannel: ReleaseChannel = 'dev';

	/**
	 * Seconds to wait for graceful shutdown (for example, finishing executions) before the process exits.
	 * On a queue mode worker, n8n cancels the sub-workflows that still run after 80% of this time, and the workflows that called them fail.
	 * To let your sub-workflows finish during shutdown, set it to at least your longest sub-workflow run time divided by 0.8.
	 */
	@Env('N8N_GRACEFUL_SHUTDOWN_TIMEOUT')
	gracefulShutdownTimeout: number = 30;
}
