import type { Project } from '@playwright/test';
import type { N8NConfig } from 'n8n-containers/stack';

import { DISABLE_CATALOG_AND_VERSION_CHECKS_ENV } from './config/catalog-and-version-checks';
import { ALLOW_CONTAINER_ONLY, CONTAINER_ONLY_MODES, LICENSED_TAG } from './fixtures/capabilities';
import { ENGINE_TAG_PREFIX } from './fixtures/engine-parity';
import { getBackendUrl, getFrontendUrl } from './utils/url-helper';

// Tests that require container environment (won't run against local n8n).
// Matches:
// - @mode:X - infrastructure modes (postgres, queue, multi-main)
// - @licensed - enterprise license features (log streaming, SSO, etc.)
// - @db:reset - tests needing per-test database reset (requires isolated containers)
const CONTAINER_ONLY = new RegExp(
	[`@mode:(${CONTAINER_ONLY_MODES.join('|')})`, `@${LICENSED_TAG}`, '@db:reset'].join('|'),
);

const CONTAINER_CONFIGS: Array<{ name: string; config: N8NConfig }> = [
	{ name: 'sqlite', config: {} },
	{ name: 'postgres', config: { postgres: true } },
	{ name: 'queue', config: { workers: 1 } },
	{
		name: 'multi-main',
		config: { mains: 2, workers: 1 },
	},
];

/** What every project that runs `tests/e2e` uses. Performance projects keep the full downloads. */
const E2E_USE = {
	// Each test starts with an empty browser cache, so n8n would compress the full editor again.
	extraHTTPHeaders: { 'accept-encoding': 'identity' },
	// For a server without `DISABLE_CATALOG_AND_VERSION_CHECKS_ENV`. The routes of a test still answer first.
	launchOptions: { args: ['--host-resolver-rules=MAP api.n8n.io ~NOTFOUND'] },
	trace: 'on-first-retry',
	video: 'on-first-retry',
	screenshot: 'only-on-failure',
} as const;

const e2eContainerUse = (config: N8NConfig) => ({
	...E2E_USE,
	containerConfig: { ...config, env: { ...DISABLE_CATALOG_AND_VERSION_CHECKS_ENV, ...config.env } },
});

// --- Benchmark profiles ---
// Each profile represents a real-world n8n deployment configuration.
// ONE test file runs in ALL profiles — adding a profile auto-expands coverage.

// Standard benchmark resource profile.
// Main:    2 vCPU, 4 GB RAM
// Worker:  1 vCPU, 2 GB RAM
// Total host budget at 1m+3w: 5 vCPU + 10 GB for n8n, plus ~3 GB for
// postgres/kafka/redis/observability.
export const BENCHMARK_MAIN_RESOURCES = { memory: 4, cpu: 2 };
export const BENCHMARK_WORKER_RESOURCES = { memory: 2, cpu: 1 };
export const BENCHMARK_WEBHOOK_RESOURCES = { memory: 4, cpu: 2 };

export const OBSERVABILITY_SERVICES = ['victoriaLogs', 'victoriaMetrics', 'vector'] as const;

/**
 * Single benchmark stack config. Specs call `benchConfig()` to get a copy with
 * spec-specific overrides (mains, workers, kafka). All n8n env tuning lives
 * here once — the queue-mode-only vars (`QUEUE_*`, `DB_PING_INTERVAL_SECONDS`)
 * are inert in direct mode, so a single env profile works for both.
 */
const BENCHMARK_CONFIG: N8NConfig = {
	// Postgres exporter scrapes DB internals into VictoriaMetrics; cAdvisor exposes per-container
	// CPU/memory/IO so benchmarks can detect when PG/n8n hit OS-level limits the per-query
	// reporter alone would miss. Only meaningful for benchmarks.
	services: [...OBSERVABILITY_SERVICES, 'postgresExporter', 'cadvisor'],
	postgres: true,
	resourceQuota: BENCHMARK_MAIN_RESOURCES,
	workerResourceQuota: BENCHMARK_WORKER_RESOURCES,
	webhookResourceQuota: BENCHMARK_WEBHOOK_RESOURCES,
	// `least_conn` avoids keep-alive affinity that skews round_robin 50/100% with
	// autocannon's long-lived connections across 2+ procs. UI tests use `first`.
	lbPolicy: 'least_conn',
	env: {
		N8N_LOG_LEVEL: 'error',
		N8N_DIAGNOSTICS_ENABLED: 'false',
		N8N_METRICS_INCLUDE_MESSAGE_EVENT_BUS_METRICS: 'true',
		N8N_METRICS_INCLUDE_QUEUE_METRICS: 'true',
		DB_POSTGRESDB_POOL_SIZE: '10',
		DB_POSTGRESDB_CONNECTION_TIMEOUT: '300000',
		DB_PING_INTERVAL_SECONDS: '5',
		N8N_CONCURRENCY_PRODUCTION_LIMIT: '20',
		QUEUE_BULL_REDIS_KEEP_ALIVE: 'true',
		QUEUE_BULL_REDIS_TIMEOUT_THRESHOLD: '60000',
		QUEUE_WORKER_LOCK_DURATION: '300000',
		QUEUE_WORKER_LOCK_RENEW_TIME: '20000',
		QUEUE_WORKER_STALLED_INTERVAL: '60000',
		QUEUE_RECOVERY_INTERVAL: '0',
		EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'none',
	},
};

export interface BenchOptions {
	/** Adds the `kafka` service. Default: false. */
	kafka?: boolean;
	/** Number of main pods. Default: 1. Multi-main HA env enabled when > 1. */
	mains?: number;
	/** Number of worker pods. Default: 0 (direct mode). */
	workers?: number;
	/** Dedicated `n8n webhook` procs. Forces queue mode when > 0. */
	webhooks?: number;
	/**
	 * Adds the `tracing` service (Jaeger + n8n-tracer) and turns on OTEL emission.
	 * Adds ~5-10% per-request overhead — opt in only when measuring OTEL cost or
	 * collecting flamegraph data, not for clean ceiling numbers.
	 */
	tracing?: boolean;
	/** Runs engine v2 on the shared Postgres server or a separate server. */
	engine?: 'shared' | 'split';
	/** Additional env vars to merge over the base. */
	env?: Record<string, string>;
}

/**
 * Build a benchmark stack config. Each spec calls this with a unique
 * `isolation` slug (which becomes `TEST_ISOLATION` so each spec gets its own
 * container). Pass topology overrides via `opts`.
 *
 * @example
 *   // Direct-mode kafka (no workers)
 *   test.use({ capability: benchConfig('single-instance-ceiling', { kafka: true }) });
 *
 *   // Queue-mode kafka (1 main + 3 workers)
 *   test.use({ capability: benchConfig('node-count-scaling', { kafka: true, workers: 3 }) });
 *
 *   // Dedicated webhook proc + worker
 *   test.use({ capability: benchConfig('webhook-dedicated-proc', { webhooks: 1, workers: 1 }) });
 */
export function benchConfig(isolation: string, opts: BenchOptions = {}): N8NConfig {
	const services = [...(BENCHMARK_CONFIG.services ?? [])];
	if (opts.kafka) services.push('kafka');
	if (opts.tracing) services.push('tracing');
	if (opts.engine === 'split') services.push('enginePostgres');

	const env: Record<string, string> = {
		...BENCHMARK_CONFIG.env,
		...(opts.tracing && {
			N8N_OTEL_ENABLED: 'true',
			N8N_OTEL_EXPORTER_OTLP_ENDPOINT: 'http://jaeger:4318',
			N8N_OTEL_EXPORTER_SERVICE_NAME: `n8n-bench-${isolation}`,
			N8N_OTEL_TRACES_INCLUDE_NODE_SPANS: 'true',
		}),
		...opts.env,
		TEST_ISOLATION: `bench-${isolation}`,
	};
	if ((opts.mains ?? 1) > 1) env.N8N_MULTI_MAIN_SETUP_ENABLED = 'true';

	return {
		...BENCHMARK_CONFIG,
		services,
		...(opts.mains !== undefined && { mains: opts.mains }),
		...(opts.workers !== undefined && { workers: opts.workers }),
		...(opts.webhooks !== undefined && { webhooks: opts.webhooks }),
		...(opts.engine !== undefined && { engine: 'in-process' as const }),
		env,
	};
}

type BenchmarkProfile = { name: string; config: N8NConfig };

// Project-level fallback config for benchmark specs that don't call
// `benchConfig()` themselves. In practice all current specs do, so this just
// has to be a valid stack — content doesn't matter.
const BENCHMARKING_DEFAULT_CONFIG: N8NConfig = benchConfig('default', { kafka: true });

// Benchmark profiles that host local-only tests (model API keys, long runtimes,
// reserved metric names). They scan `tests/infrastructure/benchmarks-local/` and
// are intentionally left out of the CI matrix.
const LOCAL_ONLY_BENCHMARK_PROFILES: BenchmarkProfile[] = [
	{
		name: 'memory-instanceai',
		config: {
			...BENCHMARK_CONFIG,
			services: [...OBSERVABILITY_SERVICES],
			env: {
				...BENCHMARK_CONFIG.env,
				// Instance-AI module & model config
				N8N_ENABLED_MODULES: 'instance-ai',
				N8N_INSTANCE_AI_MODEL: process.env.N8N_INSTANCE_AI_MODEL ?? 'openai/gpt-4o-mini',
				// Forward API keys to the container
				...(process.env.N8N_AI_OPENAI_API_KEY && {
					N8N_AI_OPENAI_API_KEY: process.env.N8N_AI_OPENAI_API_KEY,
					OPENAI_API_KEY: process.env.N8N_AI_OPENAI_API_KEY,
				}),
				...(process.env.LANGSMITH_API_KEY && {
					LANGSMITH_API_KEY: process.env.LANGSMITH_API_KEY,
				}),
				...(process.env.ANTHROPIC_API_KEY && {
					ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
				}),
				...(process.env.OPENROUTER_API_KEY && {
					OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
				}),
				...(process.env.CEREBRAS_API_KEY && {
					CEREBRAS_API_KEY: process.env.CEREBRAS_API_KEY,
				}),
				// Sandbox config — forwarded from host env if present
				...(process.env.N8N_INSTANCE_AI_SANDBOX_ENABLED && {
					N8N_INSTANCE_AI_SANDBOX_ENABLED: process.env.N8N_INSTANCE_AI_SANDBOX_ENABLED,
					N8N_INSTANCE_AI_SANDBOX_PROVIDER:
						process.env.N8N_INSTANCE_AI_SANDBOX_PROVIDER ?? 'daytona',
					N8N_INSTANCE_AI_SANDBOX_IMAGE: process.env.N8N_INSTANCE_AI_SANDBOX_IMAGE ?? '',
				}),
				...(process.env.DAYTONA_API_URL && {
					DAYTONA_API_URL: process.env.DAYTONA_API_URL,
				}),
				...(process.env.DAYTONA_API_KEY && {
					DAYTONA_API_KEY: process.env.DAYTONA_API_KEY,
				}),
			},
		},
	},
];

export function getProjects(): Project[] {
	const isLocal = !!getBackendUrl();
	const projects: Project[] = [];

	if (isLocal) {
		projects.push({
			name: 'e2e',
			testDir: './tests/e2e',
			grepInvert: ALLOW_CONTAINER_ONLY ? undefined : CONTAINER_ONLY,
			fullyParallel: true,
			use: { baseURL: getFrontendUrl(), ...E2E_USE },
		});
		projects.push({
			name: 'dev-server-smoke',
			testDir: './tests/dev-server-smoke',
			fullyParallel: false,
			// Vite dev cold-start can take 15-25s on the first navigation while it
			// pre-bundles deps. Subsequent navigations are sub-second.
			timeout: 90_000,
			use: { baseURL: getFrontendUrl(), navigationTimeout: 30_000 },
		});
	} else {
		for (const { name, config } of CONTAINER_CONFIGS) {
			projects.push(
				{
					name: `${name}:e2e`,
					testDir: './tests/e2e',
					timeout: name === 'sqlite' ? 60000 : 180000, // 60 seconds for sqlite container test, 180 for other modes to allow startup
					fullyParallel: true,
					use: e2eContainerUse(config),
				},
				{
					name: `${name}:infrastructure`,
					testDir: './tests/infrastructure',
					grep: new RegExp(`@mode:${name}`),
					workers: 1,
					timeout: 180000,
					use: { containerConfig: config },
				},
			);
		}

		// Engine v2 parity: the same e2e specs against a main that routes every
		// workflow to the new engine. The engine runs as one container per role
		// (api, orchestrator, step-worker) with no control plane database access,
		// so the roles also prove they work together over Redis. Opt-in by tag
		// while the engine matures: any `@engine:*` tag selects the spec, and the
		// parity fixture then runs, skips or expects failure by bucket. Drop the
		// grep once the suite is triaged. The CI job e2e-engine blocks merges, so a spec this grep selects
		// fails the PR when it misses the outcome its bucket asks for.
		projects.push({
			name: 'engine-v2:e2e',
			testDir: './tests/e2e',
			grep: new RegExp(ENGINE_TAG_PREFIX),
			timeout: 180000,
			// One worker, one stack. Every worker boots its own Postgres, mains and
			// engine, and the CI job asks for one worker anyway.
			workers: 1,
			// Two mains, so the execution channel runs over Redis in multi-main as
			// it does in production. The worker runs what stays on the legacy
			// engine: in multi-main the mains send manual runs to workers.
			use: e2eContainerUse({
				postgres: true,
				engine: 'container',
				splitEngineRoles: true,
				mains: 2,
				workers: 1,
			}),
		});

		projects.push({
			name: 'coverage',
			testDir: './tests/e2e',
			// V8 collection adds per-test overhead (page load and fixture teardown), so
			// UI tests that take ~30s elsewhere can take ~60s here.
			timeout: 90_000,
			fullyParallel: true,
			use: {
				...e2eContainerUse({}),
				// workers:1 + V8 collection makes cold boot slow enough to blow the 10s
				// global; a retry gets a fresh container, so one slow boot burns all 3.
				navigationTimeout: 30_000,
				// Capture only on failure (global default is `on`). The shard artifact
				// is downloaded and aggregated each run, so keep it to coverage data
				// plus failure diagnostics, not full traces/videos for every test.
				trace: 'retain-on-failure',
				video: 'retain-on-failure',
				screenshot: 'only-on-failure',
			},
		});

		projects.push({
			name: 'benchmarking:infrastructure',
			testDir: './tests/infrastructure/benchmarks',
			workers: 1,
			timeout: 600_000,
			retries: 0,
			use: { containerConfig: BENCHMARKING_DEFAULT_CONFIG },
		});

		// API-only, no browser: the specs manage their own stack (they swap n8n
		// images mid-test via stack.replaceN8N), so no containerConfig fixture.
		projects.push({
			name: 'encryption:infrastructure',
			testDir: './tests/infrastructure/encryption',
			workers: 1,
			// One upgrade cycle boots four instances and pulls the old release.
			timeout: 900_000,
			retries: 0,
			// No browser runs here — the global trace/video/screenshot capture
			// only produces empty artifacts for these tests.
			use: { trace: 'off', video: 'off', screenshot: 'off' },
		});

		// API-only, no browser: each cell boots its own stack against published
		// images and runs the deployment probe (no e2e controller). When CI sets
		// channel and arch, the project name becomes the Currents group.
		const deploymentProjectName =
			process.env.DEPLOYMENT_CHANNEL && process.env.DEPLOYMENT_ARCH
				? `deployment · ${process.env.DEPLOYMENT_CHANNEL} · ${process.env.DEPLOYMENT_ARCH}`
				: 'deployment';
		projects.push({
			name: deploymentProjectName,
			testDir: './tests/deployment',
			grep: /@cell:/,
			workers: 1,
			timeout: 300_000,
			retries: 0,
			use: { trace: 'off', video: 'off', screenshot: 'off' },
		});

		projects.push({
			name: 'fault-harness',
			testDir: './tests/infrastructure/fault-harness',
			workers: 1,
			timeout: 300_000,
			retries: 0,
			use: { trace: 'off', video: 'off', screenshot: 'off' },
		});

		for (const { name, config } of LOCAL_ONLY_BENCHMARK_PROFILES) {
			projects.push({
				name: `benchmark-${name}:infrastructure`,
				testDir: './tests/infrastructure/benchmarks-local',
				workers: 1,
				timeout: 600_000,
				retries: 0,
				use: { containerConfig: config },
			});
		}
	}

	projects.push({
		name: 'cli-workflows',
		testDir: './tests/cli-workflows',
		fullyParallel: true,
		timeout: 60000,
	});

	// API-only, no browser: verifies Helm chart deployment profiles in K3s.
	// Attaches to a running Helm stack when N8N_HELM_STACK_INFO is set,
	// or creates and tears down its own K3s stack when running without N8N_BASE_URL.
	// Excluded when N8N_BASE_URL points at a non-Helm local n8n instance.
	if (!isLocal || Boolean(process.env.N8N_HELM_STACK_INFO?.trim())) {
		projects.push({
			name: 'helm',
			testDir: './tests/helm',
			grep: /@cell:HL[MV]-/,
			workers: 1,
			// Exceeds the 420s extended K3s startup budget (multi-main / s3) plus test and cleanup time.
			timeout: 540_000,
			retries: 0,
			use: { trace: 'off', video: 'off', screenshot: 'off' },
		});
	}

	projects.push({
		name: 'performance',
		testDir: './tests/performance',
		workers: 1,
		timeout: 300000,
		retries: 0,
		use: {
			// Default container config for performance tests, equivalent to @cloud:starter
			containerConfig: { resourceQuota: { memory: 0.75, cpu: 0.5 }, env: { E2E_TESTS: 'true' } },
			// The browser runs at Chromium's default launch — no V8 heap flag, memory
			// pressure enabled — so the canvas numbers stay representative of a real
			// user's browser. The reported `jsHeapSizeLimit` is ~4 GB (V8's
			// pointer-compression cage); a prior `--max-old-space-size=8192` flag
			// couldn't raise it past that cage, so it was a no-op for the ceiling and
			// only suppressed memory-pressure GC. canvas-execution.spec.ts logs the
			// actual limit, so any future flag or Chromium change is visible.
		},
	});

	projects.push({
		name: 'eval',
		testDir: './tests/evals',
		testIgnore: '**/_smoke/**',
		fullyParallel: true,
		timeout: 300_000,
		retries: 0,
		use: { containerConfig: {} },
	});

	projects.push({
		name: 'eval:smoke',
		testDir: './tests/evals/_smoke',
		workers: 1,
		fullyParallel: false,
		timeout: 60_000,
		retries: 0,
		use: { containerConfig: {} },
	});

	// External-URL browser smoke suite (no n8n-containers, no e2e controller).
	// Targets any already-running n8n instance via N8N_BASE_URL (default localhost:5678).
	// Gated on PLAYWRIGHT_SKIP_WEBSERVER=true (set by `pnpm test:smoke`) so unscoped runs
	// like `pnpm test:all` do not hit or mutate an unrelated local instance on localhost:5678.
	// Excludes `@smoke:post-restart` by default so phase 1 does not report restart persistence
	// as passing without a real restart; select phases exclusively via `SMOKE_PHASE`.
	// When CI sets SMOKE_CHANNEL and SMOKE_PROFILE, the project name becomes the Currents group.
	if (process.env.PLAYWRIGHT_SKIP_WEBSERVER === 'true') {
		const smokeBaseUrl = (process.env.N8N_BASE_URL?.trim() || 'http://localhost:5678').replace(
			/\/+$/,
			'',
		);
		const smokeProjectName =
			process.env.SMOKE_CHANNEL && process.env.SMOKE_PROFILE
				? `smoke · ${process.env.SMOKE_CHANNEL} · ${process.env.SMOKE_PROFILE}`
				: 'smoke';
		const smokePhase = process.env.SMOKE_PHASE?.trim();
		if (smokePhase && smokePhase !== 'pre-restart' && smokePhase !== 'post-restart') {
			throw new Error(
				`Invalid SMOKE_PHASE="${smokePhase}". Expected "pre-restart" or "post-restart".`,
			);
		}
		const smokeGrep =
			smokePhase === 'post-restart'
				? /@smoke:post-restart/
				: smokePhase === 'pre-restart'
					? /@smoke:pre-restart/
					: undefined;
		const smokeGrepInvert = smokePhase ? undefined : /@smoke:post-restart/;
		projects.push({
			name: smokeProjectName,
			testDir: './tests/smoke',
			grep: smokeGrep,
			grepInvert: smokeGrepInvert,
			workers: 1,
			fullyParallel: false,
			timeout: 120_000,
			retries: 0,
			use: {
				baseURL: smokeBaseUrl,
				browserName: 'chromium',
				ignoreHTTPSErrors: true,
				navigationTimeout: 30_000,
				trace: 'retain-on-failure',
				video: 'retain-on-failure',
				screenshot: 'only-on-failure',
			},
		});
	}

	return projects;
}
