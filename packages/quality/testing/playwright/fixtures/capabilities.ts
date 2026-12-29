import type { N8NConfig } from 'n8n-containers/stack';

/**
 * Capability definitions for `test.use({ capability: 'email' })`.
 *
 * Maps capability names to service registry keys.
 * Note: task-runner is always enabled, no capability needed.
 */
export const CAPABILITIES = {
	email: { services: ['mailpit'] },
	'lightweight-integrations': { services: ['mailpit', 'vault', 'gym'] },
	agents: { services: [], env: { N8N_ENABLED_MODULES: 'agents' } },
	'agent-chat-modes': { services: [], env: { N8N_ENABLED_MODULES: 'agents,instance-ai' } },
	// Only use this pool for suites that reset the database before each test.
	'db-reset': { services: [], env: { TEST_ISOLATION: 'db-reset' } },
	'workflow-publication': {
		services: [],
		env: {
			N8N_USE_WORKFLOW_PUBLICATION_SERVICE: 'true',
			// Poll frequently so tests do not wait for the default outbox interval.
			N8N_WORKFLOW_PUBLICATION_OUTBOX_POLL_INTERVAL_MS: '250',
		},
	},
	proxy: { services: ['proxy'] },
	'ai-replay': {
		services: ['proxy'],
		env: {
			// Keep unrelated requests out of recordings and enable the workflow builder.
			N8N_COMMUNITY_PACKAGES_ENABLED: 'false',
			N8N_AI_ANTHROPIC_KEY: 'sk-ant-test-key-for-mocked-tests',
		},
	},
	'source-control': { services: ['gitea'] },
	oidc: { services: ['keycloak'] },
	observability: { services: ['victoriaLogs', 'victoriaMetrics', 'vector'] },
	kafka: { services: ['kafka'] },
	'external-secrets': {
		services: ['localstack'],
		env: {
			// Enable project-scoped external secrets feature at startup
			// (required for secret-providers-connections API)
			N8N_ENV_FEAT_EXTERNAL_SECRETS_FOR_PROJECTS: 'true',
		},
	},
	kent: { services: ['kent'] },
	/**
	 * Community packages installed from an offline Verdaccio the test seeds
	 * (`n8nContainer.services.npmRegistry`). n8n only honours a non-default
	 * registry under the `communityNodes:customRegistry` licence feature, so
	 * specs enable it with `api.enableFeature('communityNodes:customRegistry')`.
	 */
	'community-packages': {
		services: ['npmRegistry'],
		env: { N8N_UNVERIFIED_PACKAGES_ENABLED: 'true' },
	},
	'dynamic-credentials': {
		services: ['keycloak'],
		env: {
			N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: 'true',
			// Static token required to allow unauthenticated (external) requests to dynamic credential endpoints
			N8N_DYNAMIC_CREDENTIALS_ENDPOINT_AUTH_TOKEN: 'e2e-test-endpoint-token',
		},
	},
	/** Keycloak as an external trusted source for the inbound auth suite. */
	'trusted-sources': {
		services: ['keycloak'],
		env: {
			// Read once at boot: registers the /rest/trusted-sources routes
			N8N_ENV_FEAT_TRUSTED_SOURCES_API_ENABLED: 'true',
			// Discovery and the code exchange run under the enforced SSRF policy
			N8N_SSRF_ALLOWED_HOSTNAMES: 'keycloak',
		},
	},
	/** Service accounts that log in at n8n's own OAuth server. */
	'service-accounts': {
		services: [],
		env: {
			// Registers the /rest/service-accounts routes at boot. The login reads it for each request.
			N8N_ENV_FEAT_SERVICE_ACCOUNTS: 'true',
			// Read once at boot: registers the route that checks the built-in trusted source
			N8N_ENV_FEAT_TRUSTED_SOURCES_API_ENABLED: 'true',
		},
	},
} as const satisfies Record<string, Partial<N8NConfig>>;

export type Capability = keyof typeof CAPABILITIES;
export type CapabilityOption = Capability | N8NConfig;

export function shouldSkipContainerRequirement(
	capability: CapabilityOption | undefined,
	isLocal: boolean,
): boolean {
	if (!isLocal || !capability) return false;
	const config = typeof capability === 'string' ? CAPABILITIES[capability] : capability;
	return (config.services?.length ?? 0) > 0;
}

export const ALLOW_CONTAINER_ONLY = process.env.PLAYWRIGHT_ALLOW_CONTAINER_ONLY === 'true';

/**
 * Infrastructure modes (`@mode:X` tags). Most tests run against ALL modes via projects.
 * Use @mode:X only for tests requiring specific infrastructure.
 */
export const INFRASTRUCTURE_MODES = ['postgres', 'queue', 'multi-main'] as const;

/**
 * Tests requiring enterprise license features (`@licensed` tag).
 * These tests only run in container mode where a license file is available.
 * Use for tests that interact with enterprise-only API endpoints (log streaming, SSO, etc.)
 */
export const LICENSED_TAG = 'licensed';

export const CONTAINER_ONLY_MODES = INFRASTRUCTURE_MODES;
