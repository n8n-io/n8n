import { DeploymentKeyRepository } from '@n8n/db';
import { Command } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BinaryDataConfig } from 'n8n-core';

import { ActiveExecutions } from '@/active-executions';
import { DeprecationService } from '@/deprecation/deprecation.service';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { LogStreamingEventRelay } from '@/events/relays/log-streaming.event-relay';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import { PubSubRegistry } from '@/scaling/pubsub/pubsub.registry';
import { JwtService, Publisher, Subscriber } from '@n8n/backend-services';
import { WebhookServer } from '@/webhooks/webhook-server';

import { BaseCommand } from './base-command';

@Command({
	name: 'webhook',
	description: 'Starts n8n webhook process. Intercepts only production URLs.',
})
export class Webhook extends BaseCommand {
	protected server = Container.get(WebhookServer);

	override needsCommunityPackages = true;

	override needsExpressionEngine = true;

	override seedsInstanceIdentity = true;

	/**
	 * Stops n8n in a graceful way.
	 * Make for example sure that all the webhooks from third party services
	 * get removed.
	 */
	async stopProcess() {
		this.logger.info('\nStopping n8n...');

		try {
			await this.externalHooks?.run('n8n.stop');

			await Container.get(ActiveExecutions).shutdown();
		} catch (error) {
			await this.exitWithCrash('There was an error shutting down n8n.', error);
		}

		await this.exitSuccessFully();
	}

	async init() {
		if (this.globalConfig.executions.mode !== 'queue') {
			/**
			 * It is technically possible to run without queues but
			 * there are 2 known bugs when running in this mode:
			 * - Executions list will be problematic as the main process
			 * is not aware of current executions in the webhook processes
			 * and therefore will display all current executions as error
			 * as it is unable to determine if it is still running or crashed
			 * - You cannot stop currently executing jobs from webhook processes
			 * when running without queues as the main process cannot talk to
			 * the webhook processes to communicate workflow execution interruption.
			 */

			this.error('Webhook processes can only run with execution mode as queue.');
		}

		await this.initCrashJournal();
		this.logger.debug('Crash journal initialized');

		this.logger.info('Starting n8n webhook process...');
		this.logger.debug(`Host ID: ${this.instanceSettings.hostId}`);

		await super.init();
		Container.get(DeprecationService).warn();

		await Container.get(JwtService).initialize(Container.get(DeploymentKeyRepository));
		await Container.get(BinaryDataConfig).initialize(Container.get(DeploymentKeyRepository));

		await this.initLicense();
		this.logger.debug('License init complete');
		await this.initCommunityPackages();
		await this.initOrchestration();
		this.logger.debug('Orchestration init complete');
		await this.initBinaryDataService();
		this.logger.debug('Binary data service init complete');
		await this.initDataDeduplicationService();
		this.logger.debug('Data deduplication service init complete');
		await this.initExternalHooks();
		this.logger.debug('External hooks init complete');

		// Before initialize(), which runs crash recovery.
		Container.get(LogStreamingEventRelay).init();
		await Container.get(MessageEventBus).initialize({
			webhookProcessorId: this.instanceSettings.hostId,
		});

		await this.moduleRegistry.initModules(this.instanceSettings.instanceType);

		// Re-register pubsub event handlers after modules have been initialized
		// As modules can add new event handlers we need to make sure they are registered
		Container.get(PubSubRegistry).init();

		await this.executionContextHookRegistry.init();
		// After the modules registered their sources, and after pub/sub subscribed, so no reload
		// command published during startup is lost.
		await Container.get(NodeSoftExcludeService).load();
		await Container.get(LoadNodesAndCredentials).postProcessLoaders();
	}

	async run() {
		const { ScalingService } = await import('@/scaling/scaling.service.js');
		await Container.get(ScalingService).setupQueue();
		await this.server.start();
		// After the server started, so the metrics collector is subscribed before the tasks are routed.
		await this.initSystemTasks();
		this.server.markAsReady();
		this.logger.info('Webhook listener waiting for requests.');

		Container.get(LoadNodesAndCredentials).releaseTypes();

		// Make sure that the process does not close
		await new Promise(() => {});
	}

	async catch(error: Error) {
		await this.exitWithCrash('Exiting due to an error.', error);
	}

	async initOrchestration() {
		Container.get(Publisher);

		const subscriber = Container.get(Subscriber);

		Container.get(PubSubRegistry).init();
		await subscriber.subscribe(subscriber.getCommandChannel());
	}
}
