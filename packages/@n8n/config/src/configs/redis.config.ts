import { Config, Env } from '../decorators';
import { positiveIntSchema } from '../schemas';

@Config
export class RedisConfig {
	/** Key prefix for all Redis keys used by n8n (avoids clashes when sharing a Redis instance). */
	@Env('N8N_REDIS_KEY_PREFIX')
	prefix: string = 'n8n';

	/**
	 * Expected Redis eviction policy for queue-mode deployments.
	 * Use `noeviction` so Redis rejects writes instead of silently dropping queue jobs.
	 */
	@Env('N8N_REDIS_MAXMEMORY_POLICY')
	maxMemoryPolicy: string = 'noeviction';

	/**
	 * Configured Redis memory budget in MiB used by sizing profiles and backpressure checks.
	 */
	@Env('N8N_REDIS_MAXMEMORY_MB', positiveIntSchema)
	maxMemoryMb: number = 256;
}
