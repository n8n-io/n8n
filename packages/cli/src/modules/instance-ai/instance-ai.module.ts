import { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { ModuleInterface, SystemTaskClass } from '@n8n/decorators';
import { BackendModule, ModuleMetadata, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

@BackendModule({ name: 'instance-ai', instanceTypes: ['main', 'worker', 'webhook'] })
export class InstanceAiModule implements ModuleInterface {
	/** Whether this main registered the n8n Assistant agent on the agents runtime. */
	private assistantAgentRegistered = false;

	private isMain(): boolean {
		return Container.get(InstanceSettings).instanceType === 'main';
	}

	async init() {
		await import('./self-healing/self-healing-trigger.service.js');

		// Workers and webhook processes only relay eligible failures to main.
		if (!this.isMain()) return;

		const { InstanceAiConfig } = await import('@n8n/config');
		if (Container.get(InstanceAiConfig).evalInstance) {
			// Services inject the overrides when they are first resolved, so set them
			// before anything resolves a service. Only an eval instance loads this code.
			const { AssistantTurnOverrides } = await import('./turn-setup/assistant-turn-overrides.js');
			const { EvalAssistantTurnOverrides } = await import(
				'./eval/eval-assistant-turn-overrides.js'
			);
			Container.set(AssistantTurnOverrides, Container.get(EvalAssistantTurnOverrides));
		}

		const { WorkflowMutationHooksProxy } = await import('@n8n/backend-services');
		const { SelfHealingConfigurationService } = await import(
			'./self-healing/self-healing-configuration.service.js'
		);

		// Clean up selections after transfers even when self-healing is disabled.
		Container.get(WorkflowMutationHooksProxy).registerProvider(
			Container.get(SelfHealingConfigurationService),
		);

		const { InstanceCredentialBroker } = await import(
			'@/credentials/instance-credential-broker.js'
		);
		const {
			InstanceAiSettingsService,
			INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
			INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
		} = await import('./instance-ai-settings.service.js');
		const { SandboxSettingsService } = await import('@/services/sandbox-settings.service.js');
		const settingsService = Container.get(InstanceAiSettingsService);
		const credentialBroker = Container.get(InstanceCredentialBroker);
		credentialBroker.registerUse(INSTANCE_AI_MODEL_CREDENTIAL_POLICY);
		Container.get(SandboxSettingsService).registerCredentialUses();
		credentialBroker.registerUse(INSTANCE_AI_SEARCH_CREDENTIAL_POLICY);
		await settingsService.loadFromDb();
		await this.refreshSandboxDependents();
		// Instantiating the setup telemetry service registers its settings-updated
		// listener. A setup finished by env vars only becomes observable at boot,
		// so the once-per-instance completion telemetry is also checked here.
		const { InstanceAiSetupTelemetryService } = await import(
			'./instance-ai-setup-telemetry.service.js'
		);
		await Container.get(InstanceAiSetupTelemetryService).recordSetupCompletedIfNeeded();
		// Instantiating it registers its listeners for the server start and settings saves.
		const { AssistantCloudBrowserTelemetryService } = await import(
			'./assistant-agent/assistant-cloud-browser-telemetry.service.js'
		);
		Container.get(AssistantCloudBrowserTelemetryService);
		await import('./instance-ai.controller.js');
		await import('./assistant.controller.js');
		await import('./assistant-usage/assistant-usage.controller.js');
		await import('./mcp/instance-ai-mcp-connection.controller.js');
		// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
		await import('./unpublished-workflows-reminder/unpublished-workflows-reminder.controller.js');
		// EOF Experiment cleanup
		if (Container.get(InstanceAiConfig).evalInstance) {
			await import('./eval/eval.controller.js');
		}
		// Status routes stay registered when suggestions are off, so their callers get an empty answer.
		await import('./self-healing/self-healing-status.controller.js');
		if (Container.get(InstanceAiConfig).workflowSuggestionsEnabled) {
			await import('./self-healing/self-healing-results.controller.js');
			await import('./self-healing/self-healing-configurations.controller.js');
			const { InboxSourceRegistry } = await import('../inbox/inbox-source.registry.js');
			const { SelfHealingResultService } = await import(
				'./self-healing/self-healing-result.service.js'
			);
			const results = Container.get(SelfHealingResultService);
			Container.get(InboxSourceRegistry).register({
				type: 'self_healing_result',
				isEnabled: async () => await results.isInboxAvailable(),
				list: async (user, query) => await results.listForInbox(user, query),
				count: async (user) => await results.countForInbox(user),
			});
			const { WorkflowSuggestionEventRelay } = await import(
				'./workflow-suggestions/workflow-suggestion-event-relay.service.js'
			);
			Container.get(WorkflowMutationHooksProxy).registerProvider(
				Container.get(WorkflowSuggestionEventRelay),
			);
			const { SelfHealingTelemetryEventRelay } = await import(
				'./self-healing/self-healing-telemetry.event-relay.js'
			);
			Container.get(SelfHealingTelemetryEventRelay).init();
			await this.registerSelfHealingAgent();
		}

		if (Container.get(InstanceAiConfig).assistantAgentEnabled) {
			await this.registerAssistantAgent();
		}

		await this.registerSimulationBackend();
		await this.registerTextDrafts();

		// Instantiating the relay registers its `user-deleted` listener, which
		// cleans up Instance AI data owned by the deleted user.
		const { InstanceAiEventRelay } = await import('./instance-ai-event-relay.service.js');
		Container.get(InstanceAiEventRelay);

		void this.reconcileInvestigations().catch((error: unknown) => {
			Container.get(Logger)
				.scoped('instance-ai')
				.error('Startup investigation reconciliation failed', { error });
		});
		void this.reconcileInterruptedRuns().catch((error: unknown) => {
			Container.get(Logger)
				.scoped('instance-ai')
				.error('Startup run reconciliation failed', { error });
		});

		if (process.env.E2E_TESTS === 'true' && process.env.NODE_ENV !== 'production') {
			await import('./instance-ai-test.controller.js');
		}
	}

	/** Serve the agent test chats whose simulator is the LLM mock. */
	private async registerSimulationBackend(): Promise<void> {
		if (!Container.get(ModuleRegistry).eligibleModules.includes('agents')) return;
		const { SimulationBackendRegistry } = await import(
			'@/modules/agents/simulation/simulation-backend-registry.js'
		);
		const { LlmMockSimulationBackend } = await import('./eval/llm-mock-simulation-backend.js');
		Container.get(SimulationBackendRegistry).register(Container.get(LlmMockSimulationBackend));
	}

	/**
	 * The settings of these modules contain the sandbox state, which the saved settings of this
	 * module change. Refresh the modules that started before this module.
	 */
	private async refreshSandboxDependents(): Promise<void> {
		const modules = Container.get(ModuleRegistry);
		for (const name of ['agents', 'knowledge'] as const) {
			if (modules.isActive(name)) await modules.refreshModuleSettings(name);
		}
	}

	/**
	 * Write the text drafts of custom MCP servers. The mcp-servers module can start after this
	 * module, so check that it will start, not that it is active.
	 */
	private async registerTextDrafts(): Promise<void> {
		if (!Container.get(ModuleRegistry).eligibleModules.includes('mcp-servers')) return;
		const { TextDraftAdapter } = await import('@/modules/mcp-servers/text-draft.adapter.js');
		const { AssistantTextDraftProvider } = await import('./assistant-text-draft.provider.js');
		Container.get(TextDraftAdapter).registerProvider(Container.get(AssistantTextDraftProvider));
	}

	private async registerSelfHealingAgent(): Promise<void> {
		// Do not use `isActive`: agents can start after Instance AI. A command can load only a subset of eligible modules.
		if (!Container.get(ModuleRegistry).eligibleModules.includes('agents')) return;
		if (!Container.get(ModuleMetadata).get('agents')) return;
		const { SystemAgentRegistrationService } = await import(
			'@/modules/agents/system-agents/system-agent-registration.service.js'
		);
		const { SelfHealingAgentProvider } = await import(
			'./self-healing/self-healing-agent.provider.js'
		);
		await Container.get(SystemAgentRegistrationService).register(
			Container.get(SelfHealingAgentProvider),
		);
	}

	/** Run the n8n Assistant as a system agent on the Agents runtime, next to its own runtime. */
	private async registerAssistantAgent(): Promise<void> {
		// The agents module can start after this module, so check that agents will start, not
		// that it is active. Registration needs only the agents tables.
		if (!Container.get(ModuleRegistry).eligibleModules.includes('agents')) {
			Container.get(Logger)
				.scoped('instance-ai')
				.warn('The Assistant agent needs the agents module, so it is not registered');
			return;
		}
		const { SystemAgentRegistrationService } = await import(
			'@/modules/agents/system-agents/system-agent-registration.service.js'
		);
		const { AssistantAgentProvider } = await import(
			'./assistant-agent/assistant-agent.provider.js'
		);
		await Container.get(SystemAgentRegistrationService).register(
			Container.get(AssistantAgentProvider),
		);
		const { InstanceAiCreditService } = await import('./instance-ai-credit.service.js');
		const { AssistantThreadCreditsService } = await import(
			'./assistant-agent/assistant-thread-credits.service.js'
		);
		Container.get(InstanceAiCreditService).useAgentThreadCredits(
			Container.get(AssistantThreadCreditsService),
		);
		// Its routes depend on the agents module, so they load only with the agent.
		await import('./assistant-agent/assistant-agent.controller.js');
		const { InstanceAiConfig } = await import('@n8n/config');
		if (Container.get(InstanceAiConfig).evalInstance) {
			await import('./eval/assistant-agent-eval.controller.js');
		}
		this.assistantAgentRegistered = true;
	}

	private async reconcileInterruptedRuns(): Promise<void> {
		const { InterruptedRunSweeper } = await import('./event-bus/interrupted-run-sweeper.js');
		const { InstanceAiService } = await import('./instance-ai.service.js');
		const sweeper = Container.get(InterruptedRunSweeper);
		sweeper.setResumeHost(Container.get(InstanceAiService));

		await sweeper.sweep();
	}

	private async reconcileInvestigations(): Promise<void> {
		const { SelfHealingInvestigationService } = await import(
			'./self-healing/self-healing-investigation.service.js'
		);
		await Container.get(SelfHealingInvestigationService).reconcile();
	}

	async prometheusMetrics() {
		const { PrometheusInstanceAiMetricsService } = await import('./instance-ai-metrics.service.js');
		return [PrometheusInstanceAiMetricsService];
	}

	async systemTasks() {
		if (!this.isMain()) return [];

		const { GlobalConfig, InstanceAiConfig } = await import('@n8n/config');
		const { SelfHealingReconciliationTask } = await import(
			'./self-healing/self-healing-reconciliation.task.js'
		);
		const config = Container.get(InstanceAiConfig);
		const tasks: SystemTaskClass[] = [SelfHealingReconciliationTask];

		// Like `telemetry-pulse`: make sure no job is scheduled when telemetry is off.
		if (config.workflowSuggestionsEnabled && Container.get(GlobalConfig).diagnostics.enabled) {
			const { SelfHealingConfigurationSnapshotTask } = await import(
				'./self-healing/self-healing-configuration-snapshot.task.js'
			);
			tasks.push(SelfHealingConfigurationSnapshotTask);
		}

		if (config.pruneInterval > 0) {
			const { InstanceAiCheckpointPruningTask } = await import(
				'./instance-ai-checkpoint-pruning.task.js'
			);
			tasks.push(InstanceAiCheckpointPruningTask);
		}

		// Also without the Assistant agent, so records from when it ran still expire.
		if (config.usageMaxAgeDays > 0) {
			const { AssistantUsagePruningTask } = await import(
				'./assistant-usage/assistant-usage-pruning.task.js'
			);
			tasks.push(AssistantUsagePruningTask);
		}

		// Loaded only with auto-provisioning on, so the Sigstore verifier loads only then.
		if (
			config.sandboxEnabled &&
			config.sandboxSharedVolumeEnabled &&
			config.sandboxSharedVolumeAutoProvisioning
		) {
			const { AssistantBundleProvisioningTask } = await import(
				'./sandbox/assistant-bundle-provisioning.task.js'
			);
			tasks.push(AssistantBundleProvisioningTask);
		}
		return tasks;
	}

	async settings() {
		if (!this.isMain()) return {};

		const { GlobalConfig } = await import('@n8n/config');
		const { InstanceAiService } = await import('./instance-ai.service.js');
		const { InstanceAiSettingsService } = await import('./instance-ai-settings.service.js');
		const globalConfig = Container.get(GlobalConfig);
		const service = Container.get(InstanceAiService);
		const settingsService = Container.get(InstanceAiSettingsService);
		const enabled = settingsService.isAgentEnabled();
		const mcpConnectionsAvailable = service.areMcpConnectionsAvailable();
		const browserUseEnabled = settingsService.isBrowserUseEnabled();
		const sandboxStatus = settingsService.getSandboxStatus();
		const setupCompleted = await settingsService.isSetupCompleted();
		return {
			enabled,
			mcpConnectionsAvailable,
			browserUseEnabled,
			cloudBrowserEnabled: settingsService.isCloudBrowserEnabled(),
			cloudBrowserSavedLoginsEnabled: settingsService.isCloudBrowserSavedLoginsEnabled(),
			proxyEnabled: service.isProxyEnabled(),
			cloudManaged: globalConfig.deployment.type === 'cloud',
			setupCompleted,
			sandboxEnabled: sandboxStatus.enabled,
			workflowBuilderAvailable: enabled && sandboxStatus.workflowBuilderAvailable,
			sandboxUnavailableReason: sandboxStatus.unavailableReason,
			runDebugEnabled: globalConfig.instanceAi.runDebugEnabled,
			workflowSuggestionsEnabled: globalConfig.instanceAi.workflowSuggestionsEnabled,
			assistantAgentEnabled: this.assistantAgentRegistered,
		};
	}

	async entities() {
		const { InstanceAiThread } = await import('./entities/instance-ai-thread.entity.js');
		const { InstanceAiMessage } = await import('./entities/instance-ai-message.entity.js');
		const { InstanceAiResource } = await import('./entities/instance-ai-resource.entity.js');
		const { InstanceAiCheckpoint } = await import('./entities/instance-ai-checkpoint.entity.js');
		const { InstanceAiPendingConfirmation } = await import(
			'./entities/instance-ai-pending-confirmation.entity.js'
		);
		const { InstanceAiObservation } = await import('./entities/instance-ai-observation.entity.js');
		const { InstanceAiObservationCursor } = await import(
			'./entities/instance-ai-observation-cursor.entity.js'
		);
		const { InstanceAiObservationLock } = await import(
			'./entities/instance-ai-observation-lock.entity.js'
		);
		const { InstanceAiMcpRegistryConnection } = await import(
			'./entities/instance-ai-mcp-registry-connection.entity.js'
		);
		const { InstanceAiThreadGrant } = await import('./entities/instance-ai-thread-grant.entity.js');
		const { InstanceAiThreadTabs } = await import('./entities/instance-ai-thread-tabs.entity.js');
		const { InstanceAiEventLogEntry } = await import(
			'./entities/instance-ai-event-log-entry.entity.js'
		);
		const { WorkflowSuggestion } = await import(
			'./workflow-suggestions/database/workflow-suggestion.entity.js'
		);
		const { WorkflowSuggestionActivity } = await import(
			'./workflow-suggestions/database/workflow-suggestion-activity.entity.js'
		);
		const { SelfHealingResult } = await import(
			'./self-healing/database/self-healing-result.entity.js'
		);
		const { SelfHealingInvestigation } = await import(
			'./self-healing/database/self-healing-investigation.entity.js'
		);

		const { SelfHealingConfiguration } = await import(
			'./self-healing/database/self-healing-configuration.entity.js'
		);

		const { SelfHealingConfigurationWorkflow } = await import(
			'./self-healing/database/self-healing-configuration-workflow.entity.js'
		);

		const { SelfHealingConfigurationReviewer } = await import(
			'./self-healing/database/self-healing-configuration-reviewer.entity.js'
		);
		const { AssistantUsageEvent } = await import(
			'./assistant-usage/database/assistant-usage-event.entity.js'
		);

		return [
			InstanceAiThread,
			InstanceAiMessage,
			InstanceAiResource,
			InstanceAiCheckpoint,
			InstanceAiPendingConfirmation,
			InstanceAiObservation,
			InstanceAiObservationCursor,
			InstanceAiObservationLock,
			InstanceAiMcpRegistryConnection,
			InstanceAiThreadGrant,
			InstanceAiThreadTabs,
			InstanceAiEventLogEntry,
			WorkflowSuggestion,
			WorkflowSuggestionActivity,
			SelfHealingResult,
			SelfHealingInvestigation,
			SelfHealingConfigurationReviewer,
			SelfHealingConfigurationWorkflow,
			SelfHealingConfiguration,
			AssistantUsageEvent,
		];
	}

	@OnShutdown()
	async shutdown() {
		if (!this.isMain()) return;

		if (this.assistantAgentRegistered) {
			// Before the service shutdown, whose final flush exports these trace roots.
			// A failure here must not stop the shutdown of the current Assistant runtime.
			try {
				const { AssistantTurnTracer } = await import('./assistant-agent/assistant-turn-trace.js');
				await Container.get(AssistantTurnTracer).finishOpenTraces();
			} catch (error) {
				Container.get(Logger)
					.scoped('instance-ai')
					.warn('Failed to close the Assistant agent traces at shutdown', { error });
			}
		}

		const { InstanceAiService } = await import('./instance-ai.service.js');
		await Container.get(InstanceAiService).shutdown();
	}
}
