import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import {
	DEFAULT_REDIS_ACL_USERNAME,
	DEFAULT_REDIS_TLS_PORT,
	type RedisClientInfo,
	type RedisHelper,
} from 'n8n-containers';
import type { N8NStack } from 'n8n-containers/stack';
import { TEST_CONTAINER_IMAGES } from 'n8n-containers/test-containers';

import { assertContainerImage, assertN8nImage, runDeploymentCell } from './probe';
import { readContainerLogsUntil, requireRedisContainer } from './queue-cell-helpers';

type StackContainer = N8NStack['containers'][number];

interface RedisEnvState {
	executionsMode: string | null;
	redisTls: string | null;
	redisTlsValidateCertificate: string | null;
	redisPort: string | null;
	redisUsername: string | null;
	hasRedisPassword: boolean;
	extraCaCerts: string | null;
}

function extractEndpointHost(endpoint: string): string {
	const bracketMatch = /^\[([^\]]+)\]:\d+$/.exec(endpoint);
	if (bracketMatch) {
		return bracketMatch[1];
	}
	const lastColon = endpoint.lastIndexOf(':');
	if (lastColon <= 0) {
		return endpoint;
	}
	return endpoint.slice(0, lastColon);
}

function findSharedNetworkName(containers: readonly StackContainer[]): string {
	const [first, ...rest] = containers;
	if (!first) {
		throw new Error('Expected at least one container to resolve a shared Docker network');
	}
	const shared = first
		.getNetworkNames()
		.find((network) => rest.every((container) => container.getNetworkNames().includes(network)));
	if (!shared) {
		throw new Error(
			`Containers ${containers.map((container) => container.getName()).join(', ')} do not share a Docker network`,
		);
	}
	return shared;
}

function hasAclUserState(
	aclRules: readonly string[],
	username: string,
	state: 'on' | 'off',
): boolean {
	return aclRules.some((rule) => {
		const [keyword, ruleUser, ruleState] = rule.split(/\s+/);
		return keyword === 'user' && ruleUser === username && ruleState === state;
	});
}

async function readRedisBullJobCounter(redis: RedisHelper): Promise<number> {
	const raw = (await redis.execCli(['--raw', 'GET', 'bull:jobs:id'])).trim();
	if (raw === '') {
		return 0;
	}
	if (!/^\d+$/.test(raw)) {
		throw new Error(`Unexpected Redis bull:jobs:id value: "${raw}"`);
	}
	return Number.parseInt(raw, 10);
}

async function readRedisConfigValue(redis: RedisHelper, parameter: string): Promise<string> {
	const output = await redis.execCli(['--raw', 'CONFIG', 'GET', parameter]);
	const lines = output
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	if (lines.length < 2 || lines[0] !== parameter) {
		throw new Error(`Unexpected Redis CONFIG GET ${parameter} output: ${output.trim()}`);
	}
	return lines[1];
}

async function readContainerRedisEnv(container: StackContainer): Promise<RedisEnvState> {
	const result = await container.exec([
		'node',
		'-e',
		[
			'process.stdout.write(JSON.stringify({',
			'  executionsMode: process.env.EXECUTIONS_MODE ?? null,',
			'  redisTls: process.env.QUEUE_BULL_REDIS_TLS ?? null,',
			'  redisTlsValidateCertificate: process.env.QUEUE_BULL_REDIS_TLS_VALIDATE_CERTIFICATE ?? null,',
			'  redisPort: process.env.QUEUE_BULL_REDIS_PORT ?? null,',
			'  redisUsername: process.env.QUEUE_BULL_REDIS_USERNAME ?? null,',
			'  hasRedisPassword: Boolean(process.env.QUEUE_BULL_REDIS_PASSWORD),',
			'  extraCaCerts: process.env.NODE_EXTRA_CA_CERTS ?? null,',
			'}))',
		].join(' '),
	]);
	if (result.exitCode !== 0) {
		throw new Error(`Container Redis env check failed on ${container.getName()}: ${result.output}`);
	}
	const parsed: unknown = JSON.parse(result.stdout);
	if (!isRecord(parsed)) {
		throw new Error(
			`Unexpected Redis env probe output on ${container.getName()}: ${result.output}`,
		);
	}
	return {
		executionsMode: typeof parsed.executionsMode === 'string' ? parsed.executionsMode : null,
		redisTls: typeof parsed.redisTls === 'string' ? parsed.redisTls : null,
		redisTlsValidateCertificate:
			typeof parsed.redisTlsValidateCertificate === 'string'
				? parsed.redisTlsValidateCertificate
				: null,
		redisPort: typeof parsed.redisPort === 'string' ? parsed.redisPort : null,
		redisUsername: typeof parsed.redisUsername === 'string' ? parsed.redisUsername : null,
		hasRedisPassword: parsed.hasRedisPassword === true,
		extraCaCerts: typeof parsed.extraCaCerts === 'string' ? parsed.extraCaCerts : null,
	};
}

function formatClientSummary(clients: readonly RedisClientInfo[]): string {
	return clients
		.map(
			(client) =>
				`id=${client.id} addr=${client.addr} laddr=${client.laddr ?? ''} user=${client.user} cmd=${client.cmd}`,
		)
		.join('; ');
}

function assertRoleRedisClients(
	role: 'main' | 'worker',
	containerIp: string,
	allClients: readonly RedisClientInfo[],
	expectedUsername: string,
	expectedTlsPort: number,
): void {
	const roleClients = allClients.filter(
		(client) => extractEndpointHost(client.addr) === containerIp,
	);
	expect(
		roleClients.length,
		`Expected active Redis clients from ${role} (${containerIp}), got: ${formatClientSummary(allClients)}`,
	).toBeGreaterThan(0);

	for (const client of roleClients) {
		expect(
			client.user,
			`Expected ${role} Redis client ${client.id} (${client.addr}) to authenticate as "${expectedUsername}", got "${client.user}"`,
		).toBe(expectedUsername);
		expect(
			client.localPort,
			`Expected ${role} Redis client ${client.id} (${client.addr}) to connect on TLS port ${expectedTlsPort}, got laddr="${client.laddr ?? ''}"`,
		).toBe(expectedTlsPort);
	}
}

test(
	'Queue mode with Redis TLS and ACL authentication',
	{
		tag: '@cell:ENV-15',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await runDeploymentCell({
			stack: {
				workers: 1,
				redisTls: true,
				redisAcl: true,
			},
			probe: async ({ stack, probe }) => {
				const bullJobCountBefore = await readRedisBullJobCounter(stack.services.redis);
				const webhook = await probe.runWebhook();
				const execution = await probe.readExecution(webhook.workflowId);
				const bullJobCountAfter = await readRedisBullJobCounter(stack.services.redis);
				return { webhook, execution, bullJobCountBefore, bullJobCountAfter };
			},
			check: async ({ stack, probeOutput }) => {
				assertN8nImage(stack);

				expect(
					stack.serviceResults.postgres,
					'Expected a PostgreSQL container in the stack',
				).toBeDefined();

				const redisContainer = requireRedisContainer(stack, 'Redis');
				assertContainerImage(redisContainer.getId(), TEST_CONTAINER_IMAGES.redis, 'redis');

				const main = stack.findContainers(/-n8n(-main-1)?$/)[0];
				const worker = stack.findContainers(/-n8n-worker-1$/)[0];
				expect(main, 'Expected a main n8n container in the stack').toBeDefined();
				expect(worker, 'Expected a worker n8n container in the stack').toBeDefined();
				assertContainerImage(worker.getId(), TEST_CONTAINER_IMAGES.n8n, 'worker');

				const redisMeta = stack.services.redis.meta;
				expect(redisMeta.tls, 'Expected Redis TLS metadata on the stack').toBeDefined();
				expect(redisMeta.acl, 'Expected Redis ACL metadata on the stack').toBeDefined();
				expect(redisMeta.tls?.port).toBe(DEFAULT_REDIS_TLS_PORT);
				expect(redisMeta.acl?.username).toBe(DEFAULT_REDIS_ACL_USERNAME);

				expect(
					await readRedisConfigValue(stack.services.redis, 'port'),
					'Expected plaintext Redis TCP port to be disabled (0)',
				).toBe('0');
				expect(
					await readRedisConfigValue(stack.services.redis, 'tls-port'),
					`Expected Redis TLS port to be ${DEFAULT_REDIS_TLS_PORT}`,
				).toBe(String(DEFAULT_REDIS_TLS_PORT));

				const aclRules = (await stack.services.redis.execCli(['--raw', 'ACL', 'LIST']))
					.split(/\r?\n/)
					.map((line) => line.trim())
					.filter((line) => line.length > 0);
				expect(
					hasAclUserState(aclRules, 'default', 'off'),
					`Expected Redis default ACL user to be disabled, got: ${aclRules.join(' | ')}`,
				).toBe(true);
				expect(
					hasAclUserState(aclRules, DEFAULT_REDIS_ACL_USERNAME, 'on'),
					`Expected Redis ACL user "${DEFAULT_REDIS_ACL_USERNAME}" to be enabled, got: ${aclRules.join(' | ')}`,
				).toBe(true);

				const expectedEnv: RedisEnvState = {
					executionsMode: 'queue',
					redisTls: 'true',
					redisTlsValidateCertificate: null,
					redisPort: String(DEFAULT_REDIS_TLS_PORT),
					redisUsername: DEFAULT_REDIS_ACL_USERNAME,
					hasRedisPassword: true,
					extraCaCerts: redisMeta.tls?.n8nCaCertPath ?? null,
				};
				expect(await readContainerRedisEnv(main), 'Expected Redis TLS + ACL env on main').toEqual(
					expectedEnv,
				);
				expect(
					await readContainerRedisEnv(worker),
					'Expected Redis TLS + ACL env on worker',
				).toEqual(expectedEnv);

				const networkName = findSharedNetworkName([redisContainer, main, worker]);
				const mainIp = main.getIpAddress(networkName);
				const workerIp = worker.getIpAddress(networkName);
				const clients = await stack.services.redis.clientList();

				assertRoleRedisClients(
					'main',
					mainIp,
					clients,
					DEFAULT_REDIS_ACL_USERNAME,
					DEFAULT_REDIS_TLS_PORT,
				);
				assertRoleRedisClients(
					'worker',
					workerIp,
					clients,
					DEFAULT_REDIS_ACL_USERNAME,
					DEFAULT_REDIS_TLS_PORT,
				);

				expect(
					clients.every(
						(client) =>
							client.user === DEFAULT_REDIS_ACL_USERNAME &&
							client.localPort === DEFAULT_REDIS_TLS_PORT,
					),
					`Expected every Redis client to authenticate as "${DEFAULT_REDIS_ACL_USERNAME}" on TLS port ${DEFAULT_REDIS_TLS_PORT}, got: ${formatClientSummary(clients)}`,
				).toBe(true);

				expect(
					probeOutput.bullJobCountAfter,
					'Expected Redis Bull job counter to advance after webhook execution',
				).toBeGreaterThan(probeOutput.bullJobCountBefore);

				const { executionId } = probeOutput.execution;
				const expectedEnqueuedLog = `Enqueued execution ${executionId}`;
				const expectedWorkerStartLog = `Worker started execution ${executionId}`;
				const expectedWorkerFinishLog = `Worker finished execution ${executionId}`;

				const mainLogs = await readContainerLogsUntil(main, [expectedEnqueuedLog]);
				expect(
					mainLogs,
					`Expected main logs to record enqueuing execution ${executionId}`,
				).toContain(expectedEnqueuedLog);

				const workerLogs = await readContainerLogsUntil(worker, [
					expectedWorkerStartLog,
					expectedWorkerFinishLog,
				]);
				expect(
					workerLogs,
					`Expected worker logs to record starting execution ${executionId}`,
				).toContain(expectedWorkerStartLog);
				expect(
					workerLogs,
					`Expected worker logs to record finishing execution ${executionId}`,
				).toContain(expectedWorkerFinishLog);
			},
		});
	},
);
