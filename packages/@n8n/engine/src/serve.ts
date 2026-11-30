import { EngineConfig, ExecutionsConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { BackpressureAdmittance } from './admittance';
import { SharedSecretIdentityVerifier } from './auth';
import { createDataSource, runMigrations } from './database';
import { noopExecutionFilesDeleter } from './dependencies';
import { createConsoleLogger } from './logging';
import { createInMemoryWorkQueues } from './queue';
import { noopExecutionResponseSender } from './response-channel';
import { retentionPolicyFromHours } from './retention';
import { createEngineRuntime } from './runtime';
import { assertSecureTransport, createEngineHttpServer, openEngineTls } from './tls';

const logger = createConsoleLogger();

async function main(): Promise<void> {
	const config = Container.get(EngineConfig);
	const { pruneData, pruneDataMaxAge, pruneDataMaxCount } = Container.get(ExecutionsConfig);

	// Refused rather than degraded: an engine with nowhere to record an execution
	// would report healthy while being unable to run one.
	if (!config.databaseUrl) {
		throw new Error('engine: N8N_ENGINE_DATABASE_URL is not set');
	}

	if (!config.authSecret) {
		throw new Error('engine: N8N_ENGINE_AUTH_SECRET is not set');
	}

	// Before the database, so a bad certificate fails the boot in a second.
	const tls = openEngineTls(config, logger);
	assertSecureTransport(config, tls !== undefined, {}, logger);

	const dataSource = createDataSource(config.databaseUrl, {
		poolSize: config.databasePoolSize,
		connectTimeoutMS: config.databaseConnectionTimeoutMs,
	});
	await dataSource.initialize();
	logger.info(
		'Running the engine migrations. This waits while another engine process holds the migration lock.',
	);
	await runMigrations(dataSource);

	const admittance = new BackpressureAdmittance(
		{
			sample: async () => {
				const mem = process.memoryUsage();
				const heapUsedRatio = mem.heapTotal > 0 ? mem.heapUsed / mem.heapTotal : 0;
				const rssLimitBytes = 2 * 1024 * 1024 * 1024;
				return {
					degradedMode: false,
					redisMemoryBlocked: false,
					heapUsedRatio: Math.min(1, heapUsedRatio),
					rssRatio: Math.min(1, mem.rss / rssLimitBytes),
					queueDepth: 0,
					activeExecutions: 0,
				};
			},
		},
		{
			maxHeapUsedRatio: 0.9,
			maxRssRatio: 0.9,
			maxQueueDepth: 10_000,
			maxActiveExecutions: 1_000,
			maxPayloadBytes: 64 * 1024 * 1024,
			baseRetryAfterSeconds: 5,
		},
	);

	const runtime = createEngineRuntime({
		dataSource,
		admittance,
		identityVerifier: new SharedSecretIdentityVerifier(config.authSecret),
		logger,
		// Nothing in this process waits for a response: the caller reads the run
		// over the API instead.
		responseSender: noopExecutionResponseSender,
		// Runs no `v1-node` steps, so it writes no binary files.
		externalDependencies: () => ({ deleteExecutionFiles: noopExecutionFilesDeleter }),
		queues: createInMemoryWorkQueues({
			concurrency: {
				step: config.stepConcurrency,
				orchestration: config.orchestrationConcurrency,
			},
			logger,
		}),
		retention: retentionPolicyFromHours({
			enabled: pruneData,
			maxAgeHours: pruneDataMaxAge,
			maxCount: pruneDataMaxCount,
		}),
	});
	runtime.start();

	const server = createEngineHttpServer(runtime.app, tls).listen(config.port, config.host, () => {
		logger.info(`listening on ${tls ? 'https' : 'http'}://${config.host}:${config.port}`);
	});

	let shuttingDown = false;
	const shutdown = async (signal: string): Promise<void> => {
		if (shuttingDown) return;
		shuttingDown = true;
		logger.info(`received ${signal}, shutting down`);
		tls?.close();
		await new Promise<void>((resolve, reject) => {
			server.close((error) => (error ? reject(error) : resolve()));
		});
		await runtime.stop();
		if (dataSource.isInitialized) await dataSource.destroy();
		process.exit(0);
	};

	const onSignal = (signal: string): void => {
		shutdown(signal).catch((error: unknown) => {
			logger.error('error during shutdown', { error });
			process.exit(1);
		});
	};

	process.on('SIGTERM', () => onSignal('SIGTERM'));
	process.on('SIGINT', () => onSignal('SIGINT'));
}

main().catch((error: unknown) => {
	logger.error('failed to start', { error });
	process.exit(1);
});
