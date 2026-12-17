import { Config, Env } from '@n8n/config';
import { z } from 'zod/v3';

const positiveInteger = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const rateLimit = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

@Config
export class AppsConfig {
	/** Parent URL for app subdomains, for example https://apps.example.com. Include the public scheme and optional port. Set this value when you enable the apps module. */
	@Env('N8N_APPS_BASE_URL')
	baseUrl: string = '';

	/** Maximum app file requests per IP address per minute across all app hosts in each main process. This limit includes pages and assets in production. Set to 0 to disable it. */
	@Env('N8N_APPS_SERVE_RATE_LIMIT', rateLimit)
	rateLimitServe: number = 1200;

	/** Maximum app API requests per IP address per minute for each API route in each main process. App API requests read and write data tables, run workflows, and chat with agents. Set to 0 to disable it. */
	@Env('N8N_APPS_API_RATE_LIMIT', rateLimit)
	rateLimitApi: number = 120;

	/** Maximum app sign-in requests per IP address per minute for each sign-in route in each main process. App previews in the editor also sign in through these routes. Set to 0 to disable it. */
	@Env('N8N_APPS_AUTH_RATE_LIMIT', rateLimit)
	rateLimitAuth: number = 60;

	/** Maximum workflow executions that app API requests start and that run at the same time in each main process. An execution counts until it finishes, also after the request stops waiting for it. Requests above this limit get a "too many requests" error. Set to 0 to disable it. */
	@Env('N8N_APPS_API_MAX_CONCURRENT_RUNS', rateLimit)
	apiMaxConcurrentRuns: number = 20;

	/** Maximum time an app API request waits for a workflow run to finish, in milliseconds. After this time the app gets the execution ID and checks the run later. */
	@Env('N8N_APPS_API_RUN_WAIT_MS', positiveInteger.max(2 ** 31 - 1))
	apiRunWaitMs: number = 60 * 1000;

	/** Maximum agent chat turns that apps run at the same time in each main process, across all apps and visitors. Requests above this limit get a "too many requests" error. Set to 0 to disable it. */
	@Env('N8N_APPS_AGENT_MAX_CONCURRENT_TURNS', rateLimit)
	agentMaxConcurrentTurns: number = 20;

	/** Maximum agent chat turns that one visitor of one app can run at the same time in each main process. Set to 0 to disable it. */
	@Env('N8N_APPS_AGENT_MAX_CONCURRENT_TURNS_PER_VISITOR', rateLimit)
	agentMaxConcurrentTurnsPerVisitor: number = 2;

	/** Maximum agent chat turns that one visitor of one app can start per hour in each main process. A new message and an answer to a waiting agent each count as one turn. Set to 0 to disable it. */
	@Env('N8N_APPS_AGENT_TURNS_PER_VISITOR_PER_HOUR', rateLimit)
	agentTurnsPerVisitorPerHour: number = 100;

	/** Maximum decoded app bundle bytes to cache in each main process. Bundles larger than this limit are served without retaining them in the cache. */
	@Env('N8N_APPS_BUNDLE_CACHE_MAX_BYTES', positiveInteger)
	bundleCacheMaxBytes: number = 64 * 1024 * 1024;

	/** Maximum duration of one app build attempt, in milliseconds. Increase this limit for apps that need more time to install dependencies or compile. */
	@Env('N8N_APPS_BUILD_TIMEOUT_MS', positiveInteger.max(2 ** 31 - 1))
	buildTimeoutMs: number = 10 * 60 * 1000;

	/** Maximum time an app version can stay queued before n8n marks its build as failed, in milliseconds. */
	@Env('N8N_APPS_BUILD_START_TIMEOUT_MS', positiveInteger)
	buildStartTimeoutMs: number = 60 * 1000;

	/** Maximum command output returned with an app build error, in bytes. */
	@Env('N8N_APPS_MAX_BUILD_LOG_BYTES', positiveInteger)
	maxBuildLogBytes: number = 32 * 1024;

	/** Maximum attempts per build request, including the first attempt. n8n retries temporary provider and storage failures within this limit. */
	@Env('N8N_APPS_MAX_BUILD_ATTEMPTS', positiveInteger)
	maxBuildAttempts: number = 3;

	/** Maximum versions to keep per app. Versions still in use are kept even when they exceed this limit. */
	@Env('N8N_APPS_MAX_VERSIONS_PER_APP', positiveInteger)
	maxVersionsPerApp: number = 20;

	/** Maximum built bundles to keep per app. Bundles still in use are kept even when they exceed this limit. */
	@Env('N8N_APPS_MAX_BUNDLES_PER_APP', positiveInteger)
	maxBundlesPerApp: number = 5;

	/** Maximum app artifact storage for the instance, in bytes. Pending uploads and files awaiting deletion count toward this limit. */
	@Env('N8N_APPS_MAX_STORAGE_BYTES', positiveInteger)
	maxStorageBytes: number = 1024 * 1024 * 1024;

	/** Maximum compressed size of one source snapshot or built bundle, in bytes. */
	@Env('N8N_APPS_MAX_ARTIFACT_SIZE_BYTES', positiveInteger.max(2 ** 31 - 1))
	maxArtifactSizeBytes: number = 20 * 1024 * 1024;

	/** Maximum total uncompressed size of one source snapshot or built bundle, in bytes. */
	@Env('N8N_APPS_MAX_ARTIFACT_UNPACKED_SIZE_BYTES', positiveInteger)
	maxArtifactUnpackedSizeBytes: number = 200 * 1024 * 1024;

	/** Maximum archive entries in one source snapshot or built bundle. Counts both files and directories. */
	@Env('N8N_APPS_MAX_ARTIFACT_ENTRIES', positiveInteger)
	maxArtifactEntries: number = 20_000;
}
