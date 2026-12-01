/**
 * n8n Test Containers
 *
 * This package provides container management utilities for n8n testing.
 * Services are accessed via n8nContainer.services.* in tests.
 */

// Stack orchestration - primary public API
export { assertCompatibleStackTlsOptions, createN8NStack } from './stack';
export type { N8NConfig, N8NStack } from './stack';

export { consumeStartupFailure } from './startup-diagnostics';
export {
	buildN8nUrl,
	resolveN8nNativeHttps,
	resolveN8nReadinessProbe,
	type N8nInstanceRole,
	type N8nProtocol,
	type N8nReadinessProbeConfig,
	type N8NStartupDiagnostics,
	type ResolvedN8nNativeHttps,
} from './services/n8n';

// K3s + Helm chart stack - for Kubernetes deployment validation
export { createHelmStack, pollHealthEndpoint, upgradeHelmRelease } from './helm-stack';
export {
	DEFAULT_UPGRADE_FROM_IMAGE,
	deriveRunnersImage,
	evaluatePodReplacement,
	parsePodStatuses,
	type HelmPodReplacementState,
	type HelmPodStatus,
} from './helm-helpers';
export type {
	HelmMainPodEndpoint,
	HelmProfileName,
	HelmS3Config,
	HelmStack,
	HelmStackConfig,
	HelmStackInfo,
	UpgradeHelmReleaseOptions,
} from './helm-stack';

// Service-only stack (no n8n containers) - for integration tests
export {
	createServiceStack,
	collectExternalEnv,
	devEnvFilePath,
	writeDevEnvFile,
} from './service-stack';

export type { StackTelemetryRecord } from './telemetry';

// Performance plans (CLI-only)
export * from './performance-plans';

// Types used externally by tests
export { type LogEntry, type MetricsHelper } from './services/observability';
export { type GiteaHelper } from './services/gitea';
export { KafkaHelper } from './services/kafka';
export {
	LocalStackHelper,
	S3Client,
	type LocalStackCredentials,
	type LocalStackS3Config,
	type S3ObjectSummary,
} from './services/localstack';
export {
	AzuriteHelper,
	AzureBlobClient,
	buildAzuriteConnectionString,
	buildAzuriteEndpoint,
	buildN8nAzureBlobEnv,
	formatBlobContainerName,
	isAzureNotFound,
	validateBlobContainerName,
	type AzuriteBlobConfig,
	type AzuriteCredentials,
	type AzuriteMeta,
	type AzuriteProtocol,
	type AzuriteResult,
	type AzureBlobClientOptions,
	type AzureBlobSummary,
} from './services/azurite';
export {
	RedisClusterHelper,
	isClusterInfoHealthy,
	isClusterTopologyComplete,
	type RedisClusterInfo,
	type RedisClusterMeta,
	type RedisClusterNode,
	type RedisClusterResult,
	type RedisClusterSlotRange,
	type RedisClusterSlotRoutingResult,
	type RedisMovedRedirect,
} from './services/redis-cluster';
export {
	CUSTOM_CERTIFICATES_CONTAINER_DIR,
	createPrivateCa,
	createUntrustedCa,
	extractPemCertificates,
	formatSubjectAltName,
	generateTlsCerts,
	normalizeCustomCaCerts,
	normalizeSubjectAltNames,
	prepareCustomCaDir,
	type CustomCaDirFixture,
	type CustomCaDirOptions,
	type PrivateCaFixture,
	type PrivateCaOptions,
	type TlsCertFiles,
	type TlsLeafCert,
} from './helpers/tls-certs';
export {
	DEFAULT_TLS_PROXY_HOSTNAME,
	DEFAULT_TLS_PROXY_PORT,
	DEFAULT_TLS_PROXY_SANS,
	TLS_PROXY_CERT_PATH,
	TLS_PROXY_KEY_PATH,
	TLS_PROXY_READINESS_PATH,
	TlsProxyHelper,
	buildTlsProxyCaddyfile,
	buildTlsProxyContainerName,
	buildTlsProxyUrls,
	resolveTlsProxyOptions,
	selectDefaultSni,
	startTlsProxy,
	validateTlsProxyHostname,
	validateTlsProxyUpstream,
	type ResolvedTlsProxyOptions,
	type TlsProxyMeta,
	type TlsProxyOptions,
	type TlsProxyResult,
	type TlsProxyUrls,
} from './services/tls-proxy';
export {
	DEFAULT_POSTGRES_TLS_SANS,
	PostgresHelper,
	buildPostgresHbaConf,
	resolvePostgresTlsOptions,
	type PostgresMeta,
	type PostgresResult,
	type PostgresTlsMeta,
	type PostgresTlsOptions,
	type ResolvedPostgresTlsOptions,
} from './services/postgres';
export {
	DEFAULT_REDIS_ACL_PASSWORD,
	DEFAULT_REDIS_ACL_USERNAME,
	DEFAULT_REDIS_TLS_PORT,
	DEFAULT_REDIS_TLS_SANS,
	RedisHelper,
	buildRedisAclFile,
	buildRedisCliArgs,
	buildRedisServerCommand,
	parseRedisClientList,
	resolveRedisAclOptions,
	resolveRedisTlsOptions,
	type RedisAclMeta,
	type RedisAclOptions,
	type RedisClientInfo,
	type RedisMeta,
	type RedisResult,
	type RedisTlsMeta,
	type RedisTlsOptions,
	type ResolvedRedisAclOptions,
	type ResolvedRedisTlsOptions,
} from './services/redis';
