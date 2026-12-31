import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { EngineConfig, ExecutionsConfig, GlobalConfig, PrometheusMetricsConfig } from '@n8n/config';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { randomBytes } from 'node:crypto';

/**
 * Runs the control plane side of engine v2, and in `in-process` mode the data
 * plane too.
 *
 * Not a default module: enable it with `N8N_ENABLED_MODULES=engine-v2`. When it
 * is off, nothing here loads and no data plane connection is opened.
 *
 * Main-only. In-process mode is regular mode only: the in-process engine uses
 * `InMemoryWorkQueue`, so its work does not survive the process and cannot be
 * shared with other mains or workers. In `remote` mode (`N8N_ENGINE_MODE`) one
 * or more `n8n engine` processes host the data plane, with its work queues in
 * Redis; this module then starts only the control plane server, the client that
 * dials the engine, the Redis subscriber of the execution channel, and the counter
 * of finished executions.
 */
@BackendModule({ name: 'engine-v2', instanceTypes: ['main'] })
export class EngineV2Module implements ModuleInterface {
	private channelPublisher?: { stop(): Promise<void> };

	private channelSubscriber?: { stop(): Promise<void> };

	private finishedExecutionCounter?: { stop(): Promise<void> };

	async init() {
		const engineConfig = Container.get(EngineConfig);
		const logger = Container.get(Logger).scoped('engine-v2');
		const { EngineMtls } = await import('./engine-mtls.js');
		const mtls = Container.get(EngineMtls);

		if (engineConfig.mode === 'in-process' && Container.get(ExecutionsConfig).mode === 'queue') {
			throw new UserError('The in-process engine does not support queue mode.');
		}

		if (engineConfig.mode === 'remote') {
			assertRemoteConfig(engineConfig);
			mtls.assertSecureTransport({ N8N_ENGINE_BASE_URL: engineConfig.baseUrl });
		} else if (mtls.enabled) {
			throw new UserError(
				'N8N_ENGINE_TLS_* applies only to N8N_ENGINE_MODE=remote. Both planes run in this process and talk over loopback, so remove the TLS settings.',
			);
		} else if (!engineConfig.authSecret) {
			// Both planes live in this process, so a generated secret is enough and the
			// integrated engine is never unauthenticated. A separate DP must be given one.
			engineConfig.authSecret = randomBytes(32).toString('hex');
		}

		// Main serves the global registry on its own `/metrics` and already
		// registers the Node.js default metrics there.
		const metricsRegistry = Container.get(PrometheusMetricsConfig).enable
			? (await import('prom-client')).register
			: undefined;

		// Before the engine, so its first step can resolve credentials.
		const { EngineControlPlaneServer } = await import(
			'./control-plane/engine-control-plane-server.js'
		);
		await Container.get(EngineControlPlaneServer).start({ metricsRegistry });

		const { EngineV2WebhookResponseRegistry } = await import(
			'./webhook-response/webhook-response-registry.service.js'
		);
		const { EngineV2LifecycleSubscriptions } = await import(
			'./lifecycle-events/engine-lifecycle-event-subscriptions.js'
		);
		if (engineConfig.mode === 'in-process') {
			// Hand both endpoints over before the engine starts. A short run can answer
			// before `startExecution` returns, and frames are not replayed.
			const {
				publisher,
				subscriber,
				responseSender,
				responseReceiver,
				lifecycleEventSender,
				lifecycleEventReceiver,
			} = await this.initInMemoryExecutionChannel(logger);
			this.channelPublisher = publisher;
			this.channelSubscriber = subscriber;
			Container.get(EngineV2WebhookResponseRegistry).useReceiver(responseReceiver);
			Container.get(EngineV2LifecycleSubscriptions).useReceiver(lifecycleEventReceiver);

			const { createInMemoryWorkQueueFactory } = await import('@n8n/engine');
			const { EngineV2Runtime } = await import('./engine-v2.runtime.js');
			await Container.get(EngineV2Runtime).init({
				responseSender,
				lifecycleEventSender,
				workQueueFactory: createInMemoryWorkQueueFactory(),
				metricsRegistry,
				onExecutionFinished: (finished) =>
					Container.get(EventService).emit('engine-v2-execution-finished', finished),
			});
		} else {
			// The remote data plane publishes over Redis, so only the subscribing end
			// runs here.
			const { startRedisExecutionChannelSubscriber } = await import(
				'./execution-channel/redis-execution-channel.js'
			);
			const { ExecutionChannelReceiver } = await import(
				'./execution-channel/execution-channel-receiver.js'
			);
			const { createExecutionResponseCodec } = await import(
				'./execution-channel/execution-response-frame.js'
			);
			const { createLifecycleEventCodec } = await import(
				'./execution-channel/lifecycle-event-frame.js'
			);
			const subscriber = await startRedisExecutionChannelSubscriber(logger);
			this.channelSubscriber = subscriber;
			Container.get(EngineV2WebhookResponseRegistry).useReceiver(
				new ExecutionChannelReceiver(subscriber, createExecutionResponseCodec(logger), logger),
			);
			Container.get(EngineV2LifecycleSubscriptions).useReceiver(
				new ExecutionChannelReceiver(subscriber, createLifecycleEventCodec(logger), logger),
			);
			await this.countRemoteFinishedExecutions(logger);
		}

		const { EngineDataPlaneClient } = await import('./engine-data-plane-client.js');
		const { EngineDataPlaneProxyService } = await import(
			'@/services/engine-data-plane-proxy.service.js'
		);
		Container.get(EngineDataPlaneProxyService).registerProvider(
			Container.get(EngineDataPlaneClient),
		);
	}

	/**
	 * The `n8n engine` process has no instance id for telemetry, so it adds
	 * each finished execution to a Redis list and a main counts it. Each item
	 * goes to one main only.
	 */
	private async countRemoteFinishedExecutions(logger: Logger) {
		// With diagnostics off, this main must not take items that another main would report.
		if (!Container.get(GlobalConfig).diagnostics.enabled) return;

		const { startFinishedExecutionCounter } = await import(
			'./execution-channel/redis-execution-channel.js'
		);
		const eventService = Container.get(EventService);
		// Telemetry is best effort: a failure here must not stop the main.
		try {
			this.finishedExecutionCounter = await startFinishedExecutionCounter(logger, (finished) =>
				eventService.emit('engine-v2-execution-finished', finished),
			);
		} catch (error) {
			logger.warn('Failed to start counting Engine v2 executions', { error });
		}
	}

	private async initInMemoryExecutionChannel(logger: Logger) {
		const { createInMemoryExecutionChannel } = await import(
			'./execution-channel/in-memory-execution-channel.js'
		);
		const { ExecutionChannelSender } = await import(
			'./execution-channel/execution-channel-sender.js'
		);
		const { ExecutionChannelReceiver } = await import(
			'./execution-channel/execution-channel-receiver.js'
		);
		const { createExecutionResponseCodec } = await import(
			'./execution-channel/execution-response-frame.js'
		);
		const { createLifecycleEventCodec } = await import(
			'./execution-channel/lifecycle-event-frame.js'
		);
		const { LifecycleEventChannelSender } = await import(
			'./execution-channel/lifecycle-event-sender.js'
		);
		const { publisher, subscriber } = createInMemoryExecutionChannel();
		const responseCodec = createExecutionResponseCodec(logger);

		return {
			publisher,
			subscriber,
			responseSender: new ExecutionChannelSender(publisher, responseCodec),
			responseReceiver: new ExecutionChannelReceiver(subscriber, responseCodec, logger),
			lifecycleEventSender: new LifecycleEventChannelSender(publisher, logger),
			lifecycleEventReceiver: new ExecutionChannelReceiver(
				subscriber,
				createLifecycleEventCodec(logger),
				logger,
			),
		};
	}

	@OnShutdown()
	async shutdown() {
		try {
			if (Container.get(EngineConfig).mode === 'in-process') {
				const { EngineV2Runtime } = await import('./engine-v2.runtime.js');
				await Container.get(EngineV2Runtime).shutdown();
			}
		} finally {
			// After the engine, so a final response still has somewhere to go.
			// A failed runtime shutdown must still release both endpoints.
			await Promise.all([
				this.channelPublisher?.stop(),
				this.channelSubscriber?.stop(),
				this.finishedExecutionCounter?.stop(),
			]);
		}

		// After the engine, so a step that still runs can resolve credentials.
		const { EngineControlPlaneServer } = await import(
			'./control-plane/engine-control-plane-server.js'
		);
		await Container.get(EngineControlPlaneServer).stop();

		const { EngineMtls } = await import('./engine-mtls.js');
		Container.get(EngineMtls).close();
	}
}

/** A remote data plane needs an address to dial and a secret it was also given. */
function assertRemoteConfig(config: EngineConfig): void {
	if (!config.authSecret) {
		throw new UserError(
			'N8N_ENGINE_MODE=remote needs N8N_ENGINE_AUTH_SECRET. The data plane runs elsewhere, so this main cannot generate the shared secret.',
		);
	}

	if (!config.baseUrl) {
		throw new UserError(
			'N8N_ENGINE_MODE=remote needs N8N_ENGINE_BASE_URL. The default points at this process, which does not run the data plane.',
		);
	}

	if (config.resumeSecret) {
		throw new UserError(
			'N8N_ENGINE_MODE=remote must not set N8N_ENGINE_RESUME_SECRET on this main. The data plane runs elsewhere; set the secret in its environment only.',
		);
	}
}
