import { inTest, LicenseState } from '@n8n/backend-common';
import { DeploymentKeyRepository } from '@n8n/db';
import { Command } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BinaryDataConfig } from 'n8n-core';
import { z } from 'zod/v3';

import { ActiveExecutions } from '@/active-executions';
import { inE2ETests, N8N_VERSION } from '@/constants';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { DeprecationService } from '@/deprecation/deprecation.service';
import { EventMessageGeneric } from '@/eventbus/event-message-classes/event-message-generic';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { LogStreamingEventRelay } from '@/events/relays/log-streaming.event-relay';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import { ExecutionStopService } from '@/scaling/execution-stop.service';
import { PubSubRegistry } from '@/scaling/pubsub/pubsub.registry';
import { resolveQueueName, resolveWorkerPoolName } from '@/scaling/queue-name';
import type { ScalingService } from '@/scaling/scaling.service';
import type { WorkerServer, WorkerServerEndpointsConfig } from '@/scaling/worker-server';
import { WorkerStatusService } from '@/scaling/worker-status.service.ee';
import { JwtService, Publisher, Subscriber } from '@n8n/backend-services';

import { BaseCommand } from './base-command';

const flagsSchema = z.object({
	concurrency: z.number().int().default(10).describe('How many jobs can run in parallel.'),
});

@Command({
	name: 'worker',
	description: 'Starts a n8n worker',
	examples: ['--concurrency=5'],
	flagsSchema,
})
export class Worker extends BaseCommand<z.infer<typeof flagsSchema>> {
	/**
	 * How many jobs this worker may run concurrently.
	 *
	 * Taken from env var `N8N_CONCURRENCY_PRODUCTION_LIMIT` if set to a value
	 * other than -1, else taken from `--concurrency` flag.
	 */
	private concurrency: number;

	private scalingService: ScalingService;

	override needsCommunityPackages = true;

	override needsExpressionEngine = true;

	override needsCodeExecution = true;

	override seedsInstanceIdentity = true;

	/**
	 * Stop n8n in a graceful way.
	 * Make for example sure that all the webhooks from third party services
	 * get removed.
	 */
	async stopProcess() {
		this.logger.info('Stopping worker...');

		try {
			await this.externalHooks?.run('n8n.stop');

			// Final wait for any execution still active after the shutdown hooks.
			await Container.get(ActiveExecutions).shutdown();
		} catch (error) {
			await this.exitWithCrash('Error shutting down worker', error);
		}

		await this.exitSuccessFully();
	}

	constructor() {
		super();

		if (this.globalConfig.executions.mode !== 'queue') {
			this.globalConfig.executions.mode = 'queue';
		}

		this.logger = this.logger.scoped('scaling');
	}

	async init() {
		const { QUEUE_WORKER_TIMEOUT } = process.env;
		if (QUEUE_WORKER_TIMEOUT) {
			// Accept a whole positive number only, the way the config layer parses
			// `N8N_GRACEFUL_SHUTDOWN_TIMEOUT`, so a malformed value cannot shorten the
			// shutdown window.
			const parsed = Number(QUEUE_WORKER_TIMEOUT);
			const isValid = Number.isInteger(parsed) && parsed > 0;

			if (!isValid) {
				this.logger.warn(
					`Invalid QUEUE_WORKER_TIMEOUT value "${QUEUE_WORKER_TIMEOUT}". Using the configured queue timeout.`,
				);
			}

			// oxlint-disable-next-line typescript/no-deprecated
			const timeout = isValid ? parsed : this.globalConfig.queue.bull.gracefulShutdownTimeout;
			// One field arms the force-exit timer, the other sizes the shutdown drains.
			this.gracefulShutdownTimeoutInS = timeout;
			this.globalConfig.generic.gracefulShutdownTimeout = timeout;
			this.logger.warn(
				'QUEUE_WORKER_TIMEOUT has been deprecated. Rename it to N8N_GRACEFUL_SHUTDOWN_TIMEOUT.',
			);
		}
		await this.initCrashJournal();

		this.logger.debug('Starting n8n worker...');
		this.logger.debug(`Host ID: ${this.instanceSettings.hostId}`);

		await this.setConcurrency();
		await super.init();

		Container.get(DeprecationService).warn();

		await Container.get(JwtService).initialize(Container.get(DeploymentKeyRepository));
		await Container.get(BinaryDataConfig).initialize(Container.get(DeploymentKeyRepository));

		await this.initLicense();
		this.logger.debug('License init complete');

		if (
			resolveWorkerPoolName(this.globalConfig.queue.workerPool) !== '' &&
			!Container.get(LicenseState).isWorkerPoolsLicensed()
		) {
			this.logger.error(
				'A worker pool is configured (`N8N_WORKER_POOL_NAME`), but worker pools are not licensed. Either remove the worker pool configuration, or upgrade to a license that supports this feature.',
			);
			process.exit(1);
		}

		await this.initCommunityPackages();
		await Container.get(CredentialsOverwrites).init();
		this.logger.debug('Credentials overwrites init complete');
		await this.initBinaryDataService();
		this.logger.debug('Binary data service init complete');
		await this.initDataDeduplicationService();
		this.logger.debug('Data deduplication service init complete');
		await this.initExternalHooks();
		this.logger.debug('External hooks init complete');
		await this.initScalingService();
		await this.initOrchestration();
		this.logger.debug('Orchestration init complete');

		await this.moduleRegistry.initModules(this.instanceSettings.instanceType);

		await this.initEventBus();
		this.logger.debug('Event bus init complete');
		await Container.get(MessageEventBus).send(
			new EventMessageGeneric({
				eventName: 'n8n.worker.started',
				payload: {
					workerId: this.instanceSettings.hostId,
				},
			}),
		);

		// Re-register pubsub event handlers after modules have been initialized
		// As modules can add new event handlers we need to make sure they are registered
		Container.get(PubSubRegistry).init();

		await this.executionContextHookRegistry.init();
		// After the modules registered their sources, and after pub/sub subscribed, so no reload
		// command published during startup is lost.
		await Container.get(NodeSoftExcludeService).load();
		await Container.get(LoadNodesAndCredentials).postProcessLoaders();
	}

	async initEventBus() {
		// Before initialize(), which runs crash recovery.
		Container.get(LogStreamingEventRelay).init();
		await Container.get(MessageEventBus).initialize({
			workerId: this.instanceSettings.hostId,
		});
	}

	/**
	 * Initializes the redis connection
	 * A publishing connection to redis is created to publish events to the event log
	 * A subscription connection to redis is created to subscribe to commands from the main process
	 * The subscription connection adds a handler to handle the command messages
	 */
	async initOrchestration() {
		Container.get(Publisher);

		Container.get(PubSubRegistry).init();

		const subscriber = Container.get(Subscriber);
		await subscriber.subscribe(subscriber.getCommandChannel());
		Container.get(WorkerStatusService);
		Container.get(ExecutionStopService);
	}

	async setConcurrency() {
		const { flags } = this;

		const envConcurrency = this.globalConfig.executions.concurrency.productionLimit;

		this.concurrency = envConcurrency !== -1 ? envConcurrency : flags.concurrency;

		if (this.concurrency < 5) {
			this.logger.warn(
				'Concurrency is set to less than 5. THIS CAN LEAD TO AN UNSTABLE ENVIRONMENT. Please consider increasing it to at least 5 to make best use of the worker.',
			);
		}
	}

	async initScalingService() {
		const { ScalingService } = await import('@/scaling/scaling.service.js');
		this.scalingService = Container.get(ScalingService);

		await this.scalingService.setupQueue();
	}

	async run() {
		const endpointsConfig: WorkerServerEndpointsConfig = {
			health: this.globalConfig.queue.health.active,
			overwrites: this.globalConfig.credentials.overwrite.endpoint !== '',
			metrics: this.globalConfig.endpoints.metrics.enable,
		};

		let workerServer: WorkerServer | undefined;
		if (inE2ETests || Object.values(endpointsConfig).some((e) => e)) {
			const { WorkerServer } = await import('@/scaling/worker-server.js');
			workerServer = Container.get(WorkerServer);
			await workerServer.init(endpointsConfig);
		}

		// `WorkerServer.init()` does not run when every endpoint is off. Register
		// here so workflow hooks still install before the worker takes jobs.
		if ((this.externalHooks?.registerFunctions.length ?? 0) > 0) {
			const { HooksApiService } = await import('@/hooks-api/hooks-api.service.js');
			await Container.get(HooksApiService).register();
		}

		// After the server started, so the metrics collector is subscribed before the tasks are routed.
		await this.initSystemTasks();

		// Register the job processor only after `init()` has fully completed,
		// so that jobs cannot be pulled before all modules and their
		// execution contexts are available.
		this.scalingService.setupWorker(this.concurrency);

		await this.moduleRegistry.readyModules();

		workerServer?.markAsReady();

		const poolName = resolveWorkerPoolName(this.globalConfig.queue.workerPool);
		const queueName = resolveQueueName('worker', poolName);

		this.logger.info('\nn8n worker is now ready');
		this.logger.info(` * Version: ${N8N_VERSION}`);
		this.logger.info(` * Concurrency: ${this.concurrency}`);
		this.logger.info(` * Pool: ${poolName === '' ? '(default)' : poolName}`);
		this.logger.info(` * Queue: ${queueName}`);
		this.logger.info('');

		if (!inTest && process.stdout.isTTY) {
			process.stdin.setRawMode(true);
			process.stdin.resume();
			process.stdin.setEncoding('utf8');

			process.stdin.on('data', (key: string) => {
				if (key.charCodeAt(0) === 3) process.kill(process.pid, 'SIGINT'); // ctrl+c
			});
		}

		Container.get(LoadNodesAndCredentials).releaseTypes();

		// Make sure that the process does not close
		if (!inTest) await new Promise(() => {});
	}

	async catch(error: Error) {
		await this.exitWithCrash('Worker exiting due to an error.', error);
	}
}
