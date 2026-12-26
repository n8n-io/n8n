import { azurite, createAzuriteHelper } from './azurite';
import { cadvisor } from './cadvisor';
import { cloudflared } from './cloudflared';
import { createEnginePostgresHelper, enginePostgres } from './engine-postgres';
import { engineTaskRunner } from './engine-task-runner';
import { gitea, createGiteaHelper } from './gitea';
import { gym, createGymHelper } from './gym';
import { kafka, createKafkaHelper } from './kafka';
import { kent, createKentHelper } from './kent';
import { keycloak, createKeycloakHelper } from './keycloak';
import { loadBalancer } from './load-balancer';
import { liteLlm } from './litellm';
import { localstack, createLocalStackHelper } from './localstack';
import { mailpit, createMailpitHelper } from './mailpit';
import { mysqlService } from './mysql';
import { ngrok } from './ngrok';
import { createNpmRegistryHelper, npmRegistry } from './npm-registry';
import { createObservabilityHelper } from './observability';
import { postgres, createPostgresHelper } from './postgres';
import { postgresExporter } from './postgres-exporter';
import { proxy, createProxyHelper, mockServer, createMockServerHelper } from './proxy';
import { redis, createRedisHelper } from './redis';
import { createRedisClusterHelper, redisCluster } from './redis-cluster';
import { sandbox } from './sandbox';
import { taskRunner } from './task-runner';
import { tracing, createTracingHelper } from './tracing';
import type { Service, ServiceName, ServiceResult, HelperFactories } from './types';
import { vault, createVaultHelper } from './vault';
import { vector } from './vector';
import { victoriaLogs } from './victoria-logs';
import { victoriaMetrics } from './victoria-metrics';

/** Service registry - must include all ServiceName entries */
export const services: Record<ServiceName, Service<ServiceResult>> = {
	postgres,
	enginePostgres,
	redis,
	redisCluster,
	mailpit,
	gitea,
	keycloak,
	victoriaLogs,
	victoriaMetrics,
	vector,
	tracing,
	proxy,
	mockServer,
	taskRunner,
	engineTaskRunner,
	loadBalancer,
	cloudflared,
	ngrok,
	kafka,
	mysql: mysqlService,
	localstack,
	azurite,
	vault,
	kent,
	gym,
	postgresExporter,
	cadvisor,
	sandbox,
	npmRegistry,
	litellm: liteLlm,
};

export const helperFactories: Partial<HelperFactories> = {
	postgres: createPostgresHelper,
	enginePostgres: createEnginePostgresHelper,
	mailpit: createMailpitHelper,
	gitea: createGiteaHelper,
	keycloak: createKeycloakHelper,
	observability: createObservabilityHelper,
	tracing: createTracingHelper,
	proxy: createProxyHelper,
	mockServer: createMockServerHelper,
	redis: createRedisHelper,
	kafka: createKafkaHelper,
	localstack: createLocalStackHelper,
	azurite: createAzuriteHelper,
	vault: createVaultHelper,
	kent: createKentHelper,
	gym: createGymHelper,
	npmRegistry: createNpmRegistryHelper,
	redisCluster: createRedisClusterHelper,
};
