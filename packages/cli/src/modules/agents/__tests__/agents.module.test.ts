import { N8N_CHAT_INTEGRATION_TYPE } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { AgentsConfig, GlobalConfig, setHumanReviewFlagResolver } from '@n8n/config';
import { Container } from '@n8n/di';
import { BinaryDataConfig, InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { AiService } from '@/services/ai.service';
import { FolderContentService } from '@/services/folder-content.service';
import {
	AgentNameLookupProxy,
	AgentProjectLookupProxy,
	ExecutionRetentionService,
	FavoriteResourceResolverRegistry,
	WorkflowProjectService,
	ExecutionDataJsonStore,
} from '@n8n/backend-services';
import { SandboxSettingsService } from '@/services/sandbox-settings.service';
import { ServiceAccountProjects } from '@/services/service-account-projects';
import { AgentUsageProviderProxy } from '@/modules/workflow-index/agent-usage-provider-proxy.service';
import { KnowledgeSandboxProviderProxy } from '@/modules/knowledge/knowledge-sandbox-provider-proxy';
import { SkillUsageProxy } from '@/modules/skills';
import { ServiceAccountUsageProxy } from '@/services/service-account-usage-proxy.service';

import { AgentFolderService } from '../agent-folder.service';
import { AgentChannelMediaRetentionTask } from '../agent-channel-media-retention.task';
import { AgentClusterService } from '../agent-cluster.service';
import { AgentKnowledgeSnapshotTask } from '../agent-knowledge-snapshot.task';
import { AgentCheckpointPruningTask } from '../agent-checkpoint-pruning.task';
import { AgentMessageQueueConsumer } from '../agent-message-queue-consumer.service';
import { AgentBackgroundJobService } from '../background/agent-background-job.service';
import { AgentInterruptedExecutionSweeper } from '../agent-interrupted-execution-sweeper';
import { AgentWakeupTimerService } from '../scheduling/agent-wakeup-timer.service';
import { AgentQueueLifecycle } from '../queue/agent-queue-lifecycle.service';
import { DurableScheduler } from '@/scheduling/durable-scheduler';
import { AgentInterruptedExecutionSweepTask } from '../agent-interrupted-execution-sweep.task';
import { AgentServiceAccountService } from '../agent-service-account.service';
import { AgentsSettingsService } from '../agents-settings.service';
import { AgentsModule } from '../agents.module';
import { AgentDependencyIndexListener } from '../agent-dependency-index.listener';
import { AgentExecutionService } from '../agent-execution.service';
import { AgentTaskService } from '../agent-task.service';
import { AgentsService } from '../agents.service';
import { AgentChannelReconciler } from '../integrations/agent-channel-reconciler.service';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { AgentInterruptedReplyNotifier } from '../integrations/agent-interrupted-reply-notifier.service';
import { DiscordIntegration } from '../integrations/platforms/discord/discord-integration';
import { LinearIntegration } from '../integrations/platforms/linear/linear-integration';
import { N8nChatIntegration } from '../integrations/platforms/n8n-chat/n8n-chat-integration';
import { SlackIntegration } from '../integrations/platforms/slack/slack-integration';
import { TelegramIntegration } from '../integrations/platforms/telegram/telegram-integration';
import { WhatsAppIntegration } from '../integrations/platforms/whatsapp/whatsapp-integration';
import { AgentExecutionLogStore } from '../execution-log/agent-execution-log-store';
import { AgentBudgetSpendRepository } from '../repositories/agent-budget-spend.repository';
import { AgentHistoryRepository } from '../repositories/agent-history.repository';
import { AgentCredentialDependencyRepository } from '../repositories/agent-credential-dependency.repository';
import { AgentWorkflowDependencyRepository } from '../repositories/agent-workflow-dependency.repository';
import { AgentSkillUsage } from '../agent-skill-usage';
import { AgentServiceAccountUsage } from '../agent-service-account-usage';
import { AgentKnowledgeChangeListener } from '../knowledge-change.listener';
import { AgentKnowledgeSandboxProvider } from '../knowledge-sandbox-provider.adapter';
import { AgentRepository } from '../repositories/agent.repository';
import { AgentSecureRuntime } from '../runtime/agent-secure-runtime';
import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';
import { testCluster } from './test-utils/cluster';

// Module startup must not load the collector before Prometheus starts.
vi.mock('../agent-metrics.service', () => {
	throw new Error('Unexpected import of the Agent metrics collector');
});

/**
 * Stubs every dependency `AgentsModule.init()` resolves via `Container.get`,
 * so the real `init()` can run end to end. `instanceType: 'worker'` and
 * `isLeader: false` keep the leader-only / main-only branches (interrupted-
 * execution sweeper, channel reconciler start, task reconnect, durable
 * scheduler) from running, which keeps the mocking surface to what always
 * executes.
 */
function setUpContainerForInit() {
	const executionRetention = mock<ExecutionRetentionService>();
	const workflowProjects = mock<WorkflowProjectService>();
	Container.set(ExecutionRetentionService, executionRetention);
	Container.set(WorkflowProjectService, workflowProjects);
	Container.set(FolderContentService, mock<FolderContentService>());
	Container.set(AgentFolderService, mock<AgentFolderService>());
	Container.set(SandboxSettingsService, mock<SandboxSettingsService>());
	Container.set(AgentsService, mock<AgentsService>());
	Container.set(AgentDependencyIndexListener, mock<AgentDependencyIndexListener>());
	Container.set(AgentExecutionService, mock<AgentExecutionService>());
	Container.set(AgentInterruptedReplyNotifier, mock<AgentInterruptedReplyNotifier>());
	Container.set(AgentExecutionLogStore, mock<AgentExecutionLogStore>());
	Container.set(ExecutionDataJsonStore, mock<ExecutionDataJsonStore>());
	Container.set(AgentHistoryRepository, mock<AgentHistoryRepository>());
	Container.set(AgentBudgetSpendRepository, mock<AgentBudgetSpendRepository>());
	Container.set(AgentSecureRuntime, mock<AgentSecureRuntime>());

	Container.set(AgentRepository, mock<AgentRepository>());
	Container.set(SkillUsageProxy, mock<SkillUsageProxy>());
	Container.set(AgentSkillUsage, mock<AgentSkillUsage>());
	const serviceAccountUsageProxy = mock<ServiceAccountUsageProxy>();
	const serviceAccountUsage = mock<AgentServiceAccountUsage>();
	Container.set(ServiceAccountUsageProxy, serviceAccountUsageProxy);
	Container.set(AgentServiceAccountUsage, serviceAccountUsage);
	const knowledgeSandboxProviderProxy = mock<KnowledgeSandboxProviderProxy>();
	const knowledgeSandboxProvider = mock<AgentKnowledgeSandboxProvider>();
	Container.set(KnowledgeSandboxProviderProxy, knowledgeSandboxProviderProxy);
	Container.set(AgentKnowledgeSandboxProvider, knowledgeSandboxProvider);
	const knowledgeChangeListener = mock<AgentKnowledgeChangeListener>();
	Container.set(AgentKnowledgeChangeListener, knowledgeChangeListener);
	Container.set(FavoriteResourceResolverRegistry, mock<FavoriteResourceResolverRegistry>());
	Container.set(AgentCredentialDependencyRepository, mock<AgentCredentialDependencyRepository>());
	Container.set(AgentWorkflowDependencyRepository, mock<AgentWorkflowDependencyRepository>());
	Container.set(AgentUsageProviderProxy, mock<AgentUsageProviderProxy>());
	const serviceAccountProjects = mock<ServiceAccountProjects>();
	const agentServiceAccountService = mock<AgentServiceAccountService>();
	Container.set(ServiceAccountProjects, serviceAccountProjects);
	Container.set(AgentServiceAccountService, agentServiceAccountService);

	// The real registry — this is what the test asserts against.
	const registry = new ChatIntegrationRegistry();
	Container.set(ChatIntegrationRegistry, registry);

	const slackIntegration = mock<SlackIntegration>({ type: 'slack' });
	const telegramIntegration = mock<TelegramIntegration>({ type: 'telegram' });
	const linearIntegration = mock<LinearIntegration>({ type: 'linear' });
	const discordIntegration = mock<DiscordIntegration>({ type: 'discord' });
	const whatsAppIntegration = mock<WhatsAppIntegration>({ type: 'whatsapp' });
	const n8nChatIntegration = mock<N8nChatIntegration>({ type: N8N_CHAT_INTEGRATION_TYPE });
	Container.set(SlackIntegration, slackIntegration);
	Container.set(TelegramIntegration, telegramIntegration);
	Container.set(LinearIntegration, linearIntegration);
	Container.set(DiscordIntegration, discordIntegration);
	Container.set(WhatsAppIntegration, whatsAppIntegration);
	Container.set(N8nChatIntegration, n8nChatIntegration);

	Container.set(AgentChannelReconciler, mock<AgentChannelReconciler>());
	Container.set(AgentTaskService, mock<AgentTaskService>());
	Container.set(Logger, mock<Logger>());
	Container.set(AgentClusterService, testCluster({ instanceType: 'worker', isLeader: false }));
	Container.set(BinaryDataConfig, mock<BinaryDataConfig>({ mode: 'database' }));
	Container.set(
		InstanceSettings,
		mock<InstanceSettings>({ instanceType: 'worker', isLeader: false }),
	);

	return {
		executionRetention,
		workflowProjects,
		serviceAccountProjects,
		agentServiceAccountService,
		registry,
		slackIntegration,
		telegramIntegration,
		linearIntegration,
		discordIntegration,
		whatsAppIntegration,
		n8nChatIntegration,
		knowledgeSandboxProviderProxy,
		knowledgeSandboxProvider,
		knowledgeChangeListener,
		serviceAccountUsageProxy,
		serviceAccountUsage,
	};
}

describe('AgentsModule', () => {
	let module: AgentsModule;

	beforeEach(() => {
		Container.reset();
		setHumanReviewFlagResolver(undefined);
		Container.set(
			AgentsSettingsService,
			mock<AgentsSettingsService>({ getEnabled: async () => true }),
		);
		module = new AgentsModule();
	});

	afterEach(() => {
		setHumanReviewFlagResolver(undefined);
	});

	describe('systemTasks()', () => {
		it('registers the pruning, sweep, media retention and knowledge snapshot tasks', async () => {
			Container.set(GlobalConfig, mock<GlobalConfig>({ diagnostics: { enabled: true } }));

			await expect(module.systemTasks()).resolves.toEqual([
				AgentCheckpointPruningTask,
				AgentInterruptedExecutionSweepTask,
				AgentChannelMediaRetentionTask,
				AgentKnowledgeSnapshotTask,
			]);
		});

		it('leaves out the knowledge snapshot task when telemetry is off', async () => {
			Container.set(GlobalConfig, mock<GlobalConfig>({ diagnostics: { enabled: false } }));

			await expect(module.systemTasks()).resolves.toEqual([
				AgentCheckpointPruningTask,
				AgentInterruptedExecutionSweepTask,
				AgentChannelMediaRetentionTask,
			]);
		});
	});

	describe('settings()', () => {
		it.each([
			{
				isSandboxEnabled: true,
				isKnowledgeActive: true,
				proxyEnabled: false,
				knowledgeBaseEnabled: true,
				sandboxEgressPolicy: 'disabled' as const,
			},
			{
				isSandboxEnabled: false,
				isKnowledgeActive: true,
				proxyEnabled: true,
				knowledgeBaseEnabled: false,
				sandboxEgressPolicy: 'opt-in' as const,
			},
			{
				isSandboxEnabled: true,
				isKnowledgeActive: false,
				proxyEnabled: true,
				knowledgeBaseEnabled: false,
				sandboxEgressPolicy: 'opt-out' as const,
			},
		])(
			'reports knowledgeBaseEnabled=$knowledgeBaseEnabled, sandboxEnabled=$isSandboxEnabled, sandboxEgressPolicy=$sandboxEgressPolicy for sandbox=$isSandboxEnabled and knowledge module=$isKnowledgeActive, independent of proxy=$proxyEnabled',
			async ({
				isSandboxEnabled,
				isKnowledgeActive,
				proxyEnabled,
				knowledgeBaseEnabled,
				sandboxEgressPolicy,
			}) => {
				Container.set(AgentsConfig, mock<AgentsConfig>({ modules: [], sandboxEgressPolicy }));
				Container.set(
					KnowledgeAvailabilityService,
					makeKnowledgeAvailabilityService({ isSandboxEnabled, isKnowledgeActive }),
				);
				Container.set(
					SandboxSettingsService,
					mock<SandboxSettingsService>({ isAgentSandboxEnabled: () => isSandboxEnabled }),
				);
				Container.set(AiService, mock<AiService>({ isProxyEnabled: () => proxyEnabled }));

				const settings = await module.settings();

				expect(settings.knowledgeBaseEnabled).toBe(knowledgeBaseEnabled);
				expect(settings.sandboxEnabled).toBe(isSandboxEnabled);
				expect(settings.sandboxEgressPolicy).toBe(sandboxEgressPolicy);
				expect(settings.proxyEnabled).toBe(proxyEnabled);
			},
		);

		it.each([true, false])('reports serviceAccountsEnabled=%s from the config', async (value) => {
			Container.set(
				AgentsConfig,
				mock<AgentsConfig>({ modules: [], serviceAccountsEnabled: value }),
			);
			Container.set(
				KnowledgeAvailabilityService,
				makeKnowledgeAvailabilityService({ isSandboxEnabled: false, isKnowledgeActive: false }),
			);
			Container.set(
				SandboxSettingsService,
				mock<SandboxSettingsService>({ isAgentSandboxEnabled: () => false }),
			);
			Container.set(AiService, mock<AiService>({ isProxyEnabled: () => false }));

			const settings = await module.settings();

			expect(settings.serviceAccountsEnabled).toBe(value);
		});

		it.each([
			{ allowReportingTraces: true, proxyEnabled: true, expected: true },
			{ allowReportingTraces: true, proxyEnabled: false, expected: false },
			{ allowReportingTraces: false, proxyEnabled: true, expected: false },
		])(
			'reports traceCollectionAllowed=$expected for allowReportingTraces=$allowReportingTraces and proxy=$proxyEnabled',
			async ({ allowReportingTraces, proxyEnabled, expected }) => {
				Container.set(AgentsConfig, mock<AgentsConfig>({ modules: [], allowReportingTraces }));
				Container.set(
					KnowledgeAvailabilityService,
					makeKnowledgeAvailabilityService({ isSandboxEnabled: false, isKnowledgeActive: false }),
				);
				Container.set(
					SandboxSettingsService,
					mock<SandboxSettingsService>({ isAgentSandboxEnabled: () => false }),
				);
				Container.set(AiService, mock<AiService>({ isProxyEnabled: () => proxyEnabled }));

				const settings = await module.settings();

				expect(settings.traceCollectionAllowed).toBe(expected);
			},
		);

		function stubSettingsDependencies(config: Partial<AgentsConfig>) {
			Container.set(AgentsConfig, mock<AgentsConfig>(config));
			Container.set(
				KnowledgeAvailabilityService,
				makeKnowledgeAvailabilityService({ isSandboxEnabled: false, isKnowledgeActive: false }),
			);
			Container.set(
				SandboxSettingsService,
				mock<SandboxSettingsService>({ isAgentSandboxEnabled: () => false }),
			);
			Container.set(AiService, mock<AiService>({ isProxyEnabled: () => false }));
		}

		it('publishes approval and human-review when the instance flag is on', async () => {
			stubSettingsDependencies({ modules: [], humanReviewEnabled: false });
			setHumanReviewFlagResolver(async () => true);

			const settings = await module.settings();

			expect(settings.modules).toEqual(['approval', 'human-review']);
		});

		it('publishes no approval modules when the instance flag is off', async () => {
			stubSettingsDependencies({ modules: [], humanReviewEnabled: false });
			setHumanReviewFlagResolver(async () => false);

			const settings = await module.settings();

			expect(settings.modules).toEqual([]);
		});

		it('publishes both tokens when the env var enables approval and the flag is off', async () => {
			stubSettingsDependencies({ modules: ['approval'], humanReviewEnabled: true });
			setHumanReviewFlagResolver(async () => false);

			const settings = await module.settings();

			expect(settings.modules).toEqual(['approval', 'human-review']);
		});

		it('publishes no approval modules when the flag resolver rejects', async () => {
			stubSettingsDependencies({ modules: [], humanReviewEnabled: false });
			setHumanReviewFlagResolver(async () => {
				throw new Error('PostHog unavailable');
			});

			const settings = await module.settings();

			expect(settings.modules).toEqual([]);
		});
	});

	describe('init()', () => {
		it('registers WhatsApp in the chat integration registry, alongside every other platform', async () => {
			const {
				registry,
				slackIntegration,
				telegramIntegration,
				linearIntegration,
				discordIntegration,
				whatsAppIntegration,
				n8nChatIntegration,
			} = setUpContainerForInit();

			await module.init();

			expect(registry.get('whatsapp')).toBe(whatsAppIntegration);
			// WhatsApp is wired in the same call, the same way, as its siblings —
			// not as a special case.
			expect(registry.get('slack')).toBe(slackIntegration);
			expect(registry.get('telegram')).toBe(telegramIntegration);
			expect(registry.get('linear')).toBe(linearIntegration);
			expect(registry.get('discord')).toBe(discordIntegration);
			expect(registry.get(N8N_CHAT_INTEGRATION_TYPE)).toBe(n8nChatIntegration);
		});

		it('registers the agent repository as the agent project lookup for collaboration', async () => {
			setUpContainerForInit();
			const agentRepository = Container.get(AgentRepository);
			vi.mocked(agentRepository.getProjectIdById).mockResolvedValue('project-1');

			await module.init();

			await expect(
				Container.get(AgentProjectLookupProxy).getProjectIdById('agent-1'),
			).resolves.toBe('project-1');
			expect(agentRepository.getProjectIdById).toHaveBeenCalledWith('agent-1');
		});

		it('registers the agent repository as the agent name lookup', async () => {
			setUpContainerForInit();
			const agentRepository = Container.get(AgentRepository);
			vi.mocked(agentRepository.findNamesByIds).mockResolvedValue([
				{ id: 'agent-1', name: 'Support agent' },
			]);

			await module.init();

			await expect(
				Container.get(AgentNameLookupProxy).findNamesByIds(['agent-1', 'agent-gone']),
			).resolves.toEqual(new Map([['agent-1', 'Support agent']]));
			expect(agentRepository.findNamesByIds).toHaveBeenCalledWith(['agent-1', 'agent-gone']);
		});

		it('registers the agent service accounts with the share pickers', async () => {
			const { serviceAccountProjects, agentServiceAccountService } = setUpContainerForInit();

			await module.init();

			expect(serviceAccountProjects.register).toHaveBeenCalledWith(agentServiceAccountService);
		});

		it('registers the knowledge sandbox provider and listens to knowledge changes', async () => {
			const { knowledgeSandboxProviderProxy, knowledgeSandboxProvider, knowledgeChangeListener } =
				setUpContainerForInit();

			await module.init();

			expect(knowledgeSandboxProviderProxy.register).toHaveBeenCalledWith(knowledgeSandboxProvider);
			expect(knowledgeChangeListener.init).toHaveBeenCalledOnce();
		});

		it('tells core which agent acts as a service account', async () => {
			const { serviceAccountUsageProxy, serviceAccountUsage } = setUpContainerForInit();

			await module.init();

			expect(serviceAccountUsageProxy.register).toHaveBeenCalledWith(serviceAccountUsage);
		});

		it('registers the approval retention and private owner policies', async () => {
			const { executionRetention, workflowProjects } = setUpContainerForInit();

			await module.init();

			expect(executionRetention.register).toHaveBeenCalledWith(
				'agent-approvals',
				expect.any(Function),
			);
			expect(workflowProjects.registerPrivateOwner).toHaveBeenCalledWith(
				'agent-approvals',
				expect.any(Function),
			);
		});
	});

	describe('ready()', () => {
		function setUpContainerForReady(
			instanceType: InstanceSettings['instanceType'],
			{ isLeader = false } = {},
		) {
			const queue = mock<AgentQueueLifecycle>();
			const consumer = mock<AgentMessageQueueConsumer>();
			const jobs = mock<AgentBackgroundJobService>();
			const sweeper = mock<AgentInterruptedExecutionSweeper>();
			const timers = mock<AgentWakeupTimerService>();
			const scheduler = mock<DurableScheduler>();
			const tasks = mock<AgentTaskService>();
			tasks.reconnectAll.mockResolvedValue();
			jobs.failSuspensionsOfEndedTools.mockResolvedValue();
			sweeper.sweep.mockResolvedValue();
			timers.rearmPendingLocalTimers.mockResolvedValue();
			scheduler.isActive.mockReturnValue(false);
			Container.set(Logger, mock<Logger>());
			Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType, isLeader }));
			Container.set(AgentTaskService, tasks);
			Container.set(AgentQueueLifecycle, queue);
			Container.set(AgentMessageQueueConsumer, consumer);
			Container.set(AgentBackgroundJobService, jobs);
			Container.set(AgentInterruptedExecutionSweeper, sweeper);
			Container.set(AgentWakeupTimerService, timers);
			Container.set(DurableScheduler, scheduler);
			return { queue, consumer, jobs, sweeper, timers, scheduler, tasks };
		}

		it('takes queued work on a main, after it opens the queue', async () => {
			const { queue, consumer, jobs, sweeper, timers } = setUpContainerForReady('main');

			await module.ready();

			expect(queue.startOnMain).toHaveBeenCalledBefore(consumer.start);
			expect(consumer.start).toHaveBeenCalledOnce();
			expect(jobs.failSuspensionsOfEndedTools).toHaveBeenCalledOnce();
			expect(sweeper.sweep).toHaveBeenCalledOnce();
			expect(timers.rearmPendingLocalTimers).toHaveBeenCalledOnce();
			expect(queue.startOnWorker).not.toHaveBeenCalled();
		});

		it('reconnects the task schedules on the leader, after it opens the queue', async () => {
			const { queue, tasks } = setUpContainerForReady('main', { isLeader: true });

			await module.ready();

			expect(queue.startOnMain).toHaveBeenCalledBefore(tasks.reconnectAll);
			expect(tasks.reconnectAll).toHaveBeenCalledOnce();
		});

		it('does not reconnect the task schedules on a follower', async () => {
			const { tasks } = setUpContainerForReady('main');

			await module.ready();

			expect(tasks.reconnectAll).not.toHaveBeenCalled();
		});

		it('leaves the wakeup timers to the durable scheduler when it is active', async () => {
			const { timers, scheduler } = setUpContainerForReady('main');
			scheduler.isActive.mockReturnValue(true);

			await module.ready();

			expect(timers.rearmPendingLocalTimers).not.toHaveBeenCalled();
		});

		it('opens only the worker queue on a worker', async () => {
			const { queue, consumer } = setUpContainerForReady('worker');

			await module.ready();

			expect(queue.startOnWorker).toHaveBeenCalledOnce();
			expect(queue.startOnMain).not.toHaveBeenCalled();
			expect(consumer.start).not.toHaveBeenCalled();
		});
	});
});
