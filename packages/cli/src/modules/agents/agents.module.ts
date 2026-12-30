import { Logger } from '@n8n/backend-common';
import {
	AgentsConfig,
	GlobalConfig,
	isHumanReviewEnabled,
	setHumanReviewFlagResolver,
} from '@n8n/config';
import { AGENT_APPROVAL_MODULE, LEGACY_AGENT_APPROVAL_MODULE } from '@n8n/constants';
import type { ModuleInterface, SystemTaskClass } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BinaryDataConfig, InstanceSettings } from 'n8n-core';

@BackendModule({ name: 'agents' })
export class AgentsModule implements ModuleInterface {
	async init() {
		const { AgentApprovalsFlagGate } = await import('./agent-approvals-flag-gate.js');
		setHumanReviewFlagResolver(
			async () => await Container.get(AgentApprovalsFlagGate).isFlagEnabled(),
		);
		const { registerApprovalRuntime } = await import('./approval/register-approval-runtime.js');
		registerApprovalRuntime();
		const { FolderContentService } = await import('@/services/folder-content.service.js');
		const { AgentFolderService } = await import('./agent-folder.service.js');
		Container.get(FolderContentService).register('agent', Container.get(AgentFolderService));

		const { SandboxSettingsService } = await import('@/services/sandbox-settings.service.js');
		Container.get(SandboxSettingsService).registerCredentialUses();

		// The skills module starts before this module. Tell it which agents use skills.
		const { registerSkillUsage } = await import('./register-skill-usage.js');
		registerSkillUsage();

		// Tell core which agent acts as a service account, so a user deletion keeps it.
		const { registerServiceAccountUsage } = await import('./register-service-account-usage.js');
		registerServiceAccountUsage();

		// The knowledge module starts before this module. Register the sandbox for its files,
		// and listen to the changes it reports, such as a collection delete.
		const { registerKnowledgeAdapters } = await import('./register-knowledge-adapters.js');
		registerKnowledgeAdapters();

		// Registers the Gym, the default simulator of test chats. The instance AI module registers the
		// LLM mock. It serves the tools that the Gym does not support, and the chats that turn off the Gym.
		const { registerGymSimulationBackend } = await import(
			'./simulation/gym/register-gym-simulation-backend.js'
		);
		registerGymSimulationBackend();

		// In queue mode and multi-main, the mains share the worlds of test chats through Redis.
		const { shareTestChatWorldsInScaling } = await import(
			'./simulation/redis-simulation-world-store.js'
		);
		shareTestChatWorldsInScaling();

		// Imported for its `@OnLifecycleEvent` registration, which happens at
		// class-decoration time — nothing else references this service.
		await import('./agent-workflow-tool-resume.service.js');

		const { limitPlatformWebhookBodySize } = await import(
			'./integrations/platform-webhook-body-limit.js'
		);
		limitPlatformWebhookBodySize();

		await import('./agents-catalog.controller.js');
		await import('./agent-threads.controller.js');
		await import('./agent-attention-flags.controller.js');
		await import('./agent-wakeups.controller.js');
		await import('./agents.controller.js');
		await import('./agents-settings.controller.js');
		await import('./agents-config.controller.js');
		await import('./agents-skills.controller.js');
		await import('./agent-knowledge.controller.js');
		await import('./knowledge-collection-agents.controller.js');
		await import('./agent-memory.controller.js');
		await import('./agent-publish.controller.js');
		await import('./agent-chat.controller.js');
		await import('./agent-test-run.controller.js');
		await import('./system-agents/system-agent-chat.controller.js');
		await import('./agent-integrations.controller.js');
		await import('./approval/agent-hitl-channels.controller.js');
		await import('./integrations/platforms/webhook/webhook-channel.controller.js');
		await import('./agent-slack-integrations.controller.js');
		await import('./agent-teams-integrations.controller.js');
		await import('./agent-whatsapp-integrations.controller.js');
		await import('./agent-vector-stores.controller.js');
		await import('./agent-tasks.controller.js');
		await import('./agent-sandbox.controller.js');
		await import('./agents-list.controller.js');
		await import('./agent-mcp-access.controller.js');
		await import('./agent-trace-collection.controller.js');
		const { AgentsService } = await import('./agents.service.js');
		Container.get(AgentsService);

		const { AgentDependencyIndexListener } = await import('./agent-dependency-index.listener.js');
		Container.get(AgentDependencyIndexListener).init();

		const { AgentExecutionService } = await import('./agent-execution.service.js');
		Container.get(AgentExecutionService);

		// Loaded for its shutdown hook. Turns can run on every instance type.
		await import('./agent-shutdown-drain.service.js');

		// Registers itself with the execution service, so chat platform users
		// learn when their turn is interrupted.
		const { AgentInterruptedReplyNotifier } = await import(
			'./integrations/agent-interrupted-reply-notifier.service.js'
		);
		Container.get(AgentInterruptedReplyNotifier);

		const { registerUserDeletionHandler } = await import('./register-user-deletion-handler.js');
		registerUserDeletionHandler();

		// Share pickers show the project of each agent's service account.
		const { ServiceAccountProjects } = await import('@/services/service-account-projects.js');
		const { AgentServiceAccountService } = await import('./agent-service-account.service.js');
		Container.get(ServiceAccountProjects).register(Container.get(AgentServiceAccountService));

		// Register blob backends for agent execution logs.
		// The fs backend is always available; s3/az reuse the clients base-command
		// already initialized (initBinaryDataService runs before module init in
		// all commands), which exits the process when the configured execution
		// data backend cannot be reached — so a live process in s3/az mode always
		// has that location registered here.
		const { AgentExecutionLogStore } = await import('./execution-log/agent-execution-log-store.js');
		const { ExecutionDataJsonStore } = await import('@n8n/backend-services');
		const { registerAgentBlobByteStores } = await import('./register-blob-byte-stores.js');
		await registerAgentBlobByteStores({
			executionDataJsonStore: Container.get(ExecutionDataJsonStore),
			agentExecutionLogStore: Container.get(AgentExecutionLogStore),
		});

		const { registerFavoriteResolver } = await import('./register-favorite-resolver.js');
		registerFavoriteResolver();

		// Collaboration checks agent access on push messages through this lookup.
		const { AgentProjectLookupProxy } = await import('@n8n/backend-services');
		const { AgentRepository } = await import('./repositories/agent.repository.js');
		Container.get(AgentProjectLookupProxy).registerProvider(Container.get(AgentRepository));

		// Model usage shows agent names through this lookup: system agents too, archived agents too.
		const { AgentNameLookupProxy } = await import('@n8n/backend-services');
		const agentRepository = Container.get(AgentRepository);
		Container.get(AgentNameLookupProxy).registerProvider({
			findNamesByIds: async (agentIds) =>
				new Map((await agentRepository.findNamesByIds(agentIds)).map(({ id, name }) => [id, name])),
		});

		const { registerAgentUsageProvider } = await import('./register-agent-usage-provider.js');
		registerAgentUsageProvider();

		const { AgentHistoryRepository } = await import('./repositories/agent-history.repository.js');
		Container.get(AgentHistoryRepository);

		const { AgentBudgetSpendRepository } = await import(
			'./repositories/agent-budget-spend.repository.js'
		);
		Container.get(AgentBudgetSpendRepository);

		// Register the sandboxed runtime service (lazy — the V8 isolate is only
		// created on first use, so this import has negligible startup cost).
		const { AgentSecureRuntime } = await import('./runtime/agent-secure-runtime.js');
		Container.get(AgentSecureRuntime);

		// Populate the integration registry with supported chat platforms.
		// Adding a new platform is adding one subclass + one register() call.
		const { ChatIntegrationRegistry } = await import('./integrations/agent-chat-integration.js');
		const { SlackIntegration } = await import(
			'./integrations/platforms/slack/slack-integration.js'
		);
		const { TelegramIntegration } = await import(
			'./integrations/platforms/telegram/telegram-integration.js'
		);
		const { LinearIntegration } = await import(
			'./integrations/platforms/linear/linear-integration.js'
		);
		const { DiscordIntegration } = await import(
			'./integrations/platforms/discord/discord-integration.js'
		);
		const { WhatsAppIntegration } = await import(
			'./integrations/platforms/whatsapp/whatsapp-integration.js'
		);
		const { TeamsIntegration } = await import(
			'./integrations/platforms/teams/teams-integration.js'
		);
		const { N8nChatIntegration } = await import(
			'./integrations/platforms/n8n-chat/n8n-chat-integration.js'
		);
		const { WebhookIntegration } = await import(
			'./integrations/platforms/webhook/webhook-integration.js'
		);
		const registry = Container.get(ChatIntegrationRegistry);
		registry.register(Container.get(SlackIntegration));
		registry.register(Container.get(TelegramIntegration));
		registry.register(Container.get(LinearIntegration));
		registry.register(Container.get(DiscordIntegration));
		registry.register(Container.get(WhatsAppIntegration));
		registry.register(Container.get(TeamsIntegration));
		registry.register(Container.get(N8nChatIntegration));
		registry.register(Container.get(WebhookIntegration));

		// Resume Chat and Task services on startup so this main runs what its
		// current role calls for.
		//
		// Chat channels are reconciled on a loop rather than reconnected once:
		// startup is only the first pass, and every later pass is what lets a
		// channel that failed to start recover without a republish. Webhook-driven
		// platforms (Slack, Linear, Telegram in webhook mode) run on every main
		// because inbound webhooks are load-balanced; polling-driven ones
		// (Telegram in polling mode) are filtered to the leader via
		// `AgentChatIntegration.requiresLeader()`.
		//
		// Tasks remain leader-only by design — a cron firing on multiple
		// mains would run the agent twice for the same tick.
		const { AgentChannelReconciler } = await import(
			'./integrations/agent-channel-reconciler.service.js'
		);
		const channelReconciler = Container.get(AgentChannelReconciler);
		const logger = Container.get(Logger);
		const instanceSettings = Container.get(InstanceSettings);

		const { AgentClusterService } = await import('./agent-cluster.service.js');
		const { warnIfAgentFilesAreLocal } = await import('./agent-storage-check.js');
		warnIfAgentFilesAreLocal(
			Container.get(AgentClusterService),
			Container.get(BinaryDataConfig),
			logger,
		);

		if (instanceSettings.instanceType === 'main') {
			// Loaded for their pubsub and leader decorators, which the start command reads before
			// `ready()`.
			await import('./agent-task.service.js');
			await import('./agent-message-queue-consumer.service.js');
			await import('./background/agent-background-job.service.js');
			await import('./background/agent-wake.service.js');
			await import('./scheduling/agent-wakeup-timer.service.js');
		}

		// Only mains receive inbound platform events. The agent webhook route lives on
		// an agents controller, and webhook processes do not mount controllers, so
		// neither workers nor webhook processes can serve a channel. Holding channels
		// there would connect adapters nothing reads and publish misleading status rows.
		if (instanceSettings.instanceType === 'main') {
			channelReconciler.init();
		}

		// Durable scheduling for agent tasks runs on mains only. The handler is
		// registered before DurableScheduler starts, because module init precedes
		// its start() in the start command. A main with the flag off registers no
		// handler, so the executor never claims a leftover agent-task row. The
		// reconcile runs with the flag in either state: it backfills jobs when the
		// flag is on and removes them when it is off. It is awaited, so that the
		// executor cannot claim an occurrence of a job it is about to redefine or
		// remove.
		if (instanceSettings.instanceType === 'main') {
			const { AgentTaskJobRegistrar } = await import('./scheduling/agent-task-job-registrar.js');
			const registrar = Container.get(AgentTaskJobRegistrar);

			const { DurableScheduler } = await import('@/scheduling/durable-scheduler.js');
			const durableScheduler = Container.get(DurableScheduler);

			if (durableScheduler.isActive()) {
				const { AgentWakeupTimerTaskHandler } = await import(
					'./scheduling/agent-wakeup-timer-task-handler.js'
				);
				const wakeupTimerHandler = Container.get(AgentWakeupTimerTaskHandler);
				durableScheduler.registerTaskHandler(wakeupTimerHandler.taskType, wakeupTimerHandler);
			}

			if (registrar.isEnabled()) {
				const { AgentTaskTaskHandler } = await import('./scheduling/agent-task-task-handler.js');
				const agentTaskHandler = Container.get(AgentTaskTaskHandler);
				durableScheduler.registerTaskHandler(agentTaskHandler.taskType, agentTaskHandler);
			}

			try {
				await registrar.reconcileAll();
			} catch (error) {
				logger.error('[Agents] Failed to reconcile durable agent-task jobs on startup', {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	/**
	 * Take queued work only now. Other modules register their system agents in `init()`, and work
	 * of an agent without a provider is refused.
	 */
	async ready() {
		const { instanceType } = Container.get(InstanceSettings);
		if (instanceType === 'main') await this.startOnMain();
		if (instanceType === 'worker') await this.startOnWorker();
	}

	private async startOnMain() {
		const logger = Container.get(Logger);

		const { AgentMessageQueueConsumer } = await import('./agent-message-queue-consumer.service.js');
		// Open the agent queue before the first scan, so that the scan can send drain jobs.
		const { AgentQueueLifecycle } = await import('./queue/agent-queue-lifecycle.service.js');
		try {
			await Container.get(AgentQueueLifecycle).startOnMain();
		} catch (error) {
			logger.error('[Agents] Failed to open the agent queue. Mains run agent turns.', { error });
		}
		Container.get(AgentMessageQueueConsumer).start();

		// In-memory task crons are leader-only. Only the leader reconnects them on startup, after the
		// queue is open: before that, a task runs on this main although workers are available.
		if (Container.get(InstanceSettings).isLeader) {
			const { AgentTaskService } = await import('./agent-task.service.js');
			void Container.get(AgentTaskService)
				.reconnectAll()
				.catch((error) => {
					logger.error('[Agents] Failed to reconnect tasks on startup', {
						error: error instanceof Error ? error.message : String(error),
					});
				});
		} else {
			logger.debug('[Agents] Skipping task reconnect on startup — not leader');
		}

		const { AgentBackgroundJobService } = await import(
			'./background/agent-background-job.service.js'
		);

		const { AgentInterruptedExecutionSweeper } = await import(
			'./agent-interrupted-execution-sweeper.js'
		);
		void Container.get(AgentInterruptedExecutionSweeper)
			.sweep()
			.catch((error: unknown) => {
				logger.error('[Agents] Interrupted execution sweep failed', { error });
			});

		// A browser session and its captured secrets live in the memory of one process. A browser
		// task that waited for the user before this start cannot continue, so it fails now and
		// does not wait until it expires.
		const { needsCloudBrowserSession, CLOUD_BROWSER_RESTARTED_ERROR } = await import(
			'./cloud-browser/cloud-browser.constants.js'
		);
		void Container.get(AgentBackgroundJobService)
			.failSuspensionsOfEndedTools(needsCloudBrowserSession, CLOUD_BROWSER_RESTARTED_ERROR)
			.catch((error: unknown) => {
				logger.error('[Agents] Failed to end browser tasks that waited for the user', { error });
			});

		// With the durable scheduler, its handler from `init()` fires the wakeup timers.
		const { DurableScheduler } = await import('@/scheduling/durable-scheduler.js');
		if (Container.get(DurableScheduler).isActive()) return;
		const { AgentWakeupTimerService } = await import('./scheduling/agent-wakeup-timer.service.js');
		void Container.get(AgentWakeupTimerService).rearmPendingLocalTimers();
	}

	private async startOnWorker() {
		const { AgentQueueLifecycle } = await import('./queue/agent-queue-lifecycle.service.js');
		try {
			await Container.get(AgentQueueLifecycle).startOnWorker();
		} catch (error) {
			Container.get(Logger).error('[Agents] Failed to start running agent turns on this worker', {
				error,
			});
		}
	}

	async prometheusMetrics() {
		const { PrometheusAgentMetricsService } = await import('./agent-metrics.service.js');
		const { PrometheusLiveAgentMetricsService } = await import('./live-agent-metrics.service.js');
		return [PrometheusAgentMetricsService, PrometheusLiveAgentMetricsService];
	}

	async systemTasks() {
		const { AgentCheckpointPruningTask } = await import('./agent-checkpoint-pruning.task.js');
		const { AgentInterruptedExecutionSweepTask } = await import(
			'./agent-interrupted-execution-sweep.task.js'
		);
		const { AgentChannelMediaRetentionTask } = await import(
			'./agent-channel-media-retention.task.js'
		);

		const tasks: SystemTaskClass[] = [
			AgentCheckpointPruningTask,
			AgentInterruptedExecutionSweepTask,
			AgentChannelMediaRetentionTask,
		];

		// Like `telemetry-pulse`: make sure no job is scheduled when telemetry is off.
		if (Container.get(GlobalConfig).diagnostics.enabled) {
			const { AgentKnowledgeSnapshotTask } = await import('./agent-knowledge-snapshot.task.js');
			tasks.push(AgentKnowledgeSnapshotTask);
		}

		return tasks;
	}

	async settings() {
		const config = Container.get(AgentsConfig);
		const { AgentsSettingsService } = await import('./agents-settings.service.js');
		const { AiService } = await import('@/services/ai.service.js');
		const { SandboxSettingsService } = await import('@/services/sandbox-settings.service.js');
		const { KnowledgeAvailabilityService } = await import(
			'@/modules/knowledge/knowledge-availability.service.js'
		);
		const aiService = Container.get(AiService);
		const proxyEnabled = aiService.isProxyEnabled();
		const approvalsEnabled = await isHumanReviewEnabled(config);
		const modules: string[] = [...config.modules];
		if (approvalsEnabled) {
			if (!modules.includes(AGENT_APPROVAL_MODULE)) {
				modules.push(AGENT_APPROVAL_MODULE);
			}
			if (!modules.includes(LEGACY_AGENT_APPROVAL_MODULE)) {
				modules.push(LEGACY_AGENT_APPROVAL_MODULE);
			}
		}
		return {
			enabled: await Container.get(AgentsSettingsService).getEnabled(),
			modules,
			knowledgeBaseEnabled: Container.get(KnowledgeAvailabilityService).isFileKnowledgeEnabled(),
			sandboxEnabled: Container.get(SandboxSettingsService).isAgentSandboxEnabled(),
			sandboxEgressPolicy: config.sandboxEgressPolicy,
			proxyEnabled,
			serviceAccountsEnabled: config.serviceAccountsEnabled,
			// Collected traces go out through the proxy, so the setting is useless without it.
			traceCollectionAllowed: config.allowReportingTraces && proxyEnabled,
		};
	}

	async entities() {
		const { Agent } = await import('./entities/agent.entity.js');
		const { AgentChatAttachment } = await import('./entities/agent-chat-attachment.entity.js');
		const { AgentFileGrant } = await import('./entities/agent-file-grant.entity.js');
		const { AgentChatSubscription } = await import('./entities/agent-chat-subscription.entity.js');
		const { AgentChannelStatus } = await import('./entities/agent-channel-status.entity.js');
		const { AgentCheckpoint } = await import('./entities/agent-checkpoint.entity.js');
		const { AgentResourceEntity } = await import('./entities/agent-resource.entity.js');
		const { AgentThreadEntity } = await import('./entities/agent-thread.entity.js');
		const { AgentMessageEntity } = await import('./entities/agent-message.entity.js');
		const { AgentExecutionMessageLink } = await import(
			'./entities/agent-execution-message-link.entity.js'
		);
		const { AgentExecutionThread } = await import('./entities/agent-execution-thread.entity.js');
		const { AgentAttentionFlagEntity } = await import('./entities/agent-attention-flag.entity.js');
		const { AgentThreadGrant } = await import('./entities/agent-thread-grant.entity.js');
		const { AgentExecution } = await import('./entities/agent-execution.entity.js');
		const { AgentMessageQueue } = await import('./entities/agent-message-queue.entity.js');
		const { AgentBackgroundJob } = await import('./entities/agent-background-job.entity.js');
		const { AgentPlan } = await import('./entities/agent-plan.entity.js');
		const { AgentPlanHistory } = await import('./entities/agent-plan-history.entity.js');
		const { AgentPublishHistory } = await import('./entities/agent-publish-history.entity.js');
		const { AgentHistory } = await import('./entities/agent-history.entity.js');
		const { AgentCredentialDependency } = await import(
			'./entities/agent-credential-dependency.entity.js'
		);
		const { AgentWorkflowDependency } = await import(
			'./entities/agent-workflow-dependency.entity.js'
		);
		const { AgentTask } = await import('./entities/agent-task.entity.js');
		const { AgentWakeupTimer } = await import('./entities/agent-wakeup-timer.entity.js');
		const { AgentTaskRunLock } = await import('./entities/agent-task-run-lock.entity.js');
		const { AgentTurnRequest } = await import('./entities/agent-turn-request.entity.js');
		const { AgentBudgetSpend } = await import('./entities/agent-budget-spend.entity.js');
		const { AgentBudgetAppliedCall } = await import(
			'./entities/agent-budget-applied-call.entity.js'
		);
		const { AgentTaskSnapshot } = await import('./entities/agent-task-snapshot.entity.js');
		const { AgentObservationEntity } = await import('./entities/agent-observation.entity.js');
		const { AgentObservationCursorEntity } = await import(
			'./entities/agent-observation-cursor.entity.js'
		);
		const { AgentObservationLockEntity } = await import(
			'./entities/agent-observation-lock.entity.js'
		);
		const { AgentMemoryEntryEntity } = await import('./entities/agent-memory-entry.entity.js');
		const { AgentMemoryEntryCandidateEntity } = await import(
			'./entities/agent-memory-entry-candidate.entity.js'
		);
		const { AgentMemoryEntryLockEntity } = await import(
			'./entities/agent-memory-entry-lock.entity.js'
		);
		const { AgentMemoryEntrySourceEntity } = await import(
			'./entities/agent-memory-entry-source.entity.js'
		);
		const { AgentSkillDependency } = await import('./entities/agent-skill-dependency.entity.js');
		const { AgentVersionSkillDependency } = await import(
			'./entities/agent-version-skill-dependency.entity.js'
		);

		return [
			Agent,
			AgentChatAttachment,
			AgentFileGrant,
			AgentChatSubscription,
			AgentChannelStatus,
			AgentCheckpoint,
			AgentResourceEntity,
			AgentThreadEntity,
			AgentMessageEntity,
			AgentExecutionMessageLink,
			AgentExecutionThread,
			AgentAttentionFlagEntity,
			AgentThreadGrant,
			AgentExecution,
			AgentMessageQueue,
			AgentBackgroundJob,
			AgentPlan,
			AgentPlanHistory,
			AgentHistory,
			AgentPublishHistory,
			AgentCredentialDependency,
			AgentWorkflowDependency,
			AgentTask,
			AgentWakeupTimer,
			AgentTaskRunLock,
			AgentTurnRequest,
			AgentBudgetSpend,
			AgentBudgetAppliedCall,
			AgentTaskSnapshot,
			AgentObservationEntity,
			AgentObservationCursorEntity,
			AgentObservationLockEntity,
			AgentMemoryEntryEntity,
			AgentMemoryEntryCandidateEntity,
			AgentMemoryEntryLockEntity,
			AgentMemoryEntrySourceEntity,
			AgentSkillDependency,
			AgentVersionSkillDependency,
		];
	}

	async context() {
		const { AgentsService } = await import('./agents.service.js');

		return { agentsService: Container.get(AgentsService) };
	}
}
