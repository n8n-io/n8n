import type { PubSubCommandMap, PubSubWorkerResponseMap } from '@n8n/decorators';

import type { COMMAND_PUBSUB_CHANNEL, WORKER_RESPONSE_PUBSUB_CHANNEL } from './pubsub.constants';

/** Flatten an intersection type for display. */
type Resolve<T> = { [K in keyof T]: T[K] };

export namespace PubSub {
	// ----------------------------------
	//             channels
	// ----------------------------------

	/** Pubsub channel used by scaling mode. */
	export type Channel = typeof COMMAND_PUBSUB_CHANNEL | typeof WORKER_RESPONSE_PUBSUB_CHANNEL;

	/** Handler function for every message received via a pubsub channel. */
	export type HandlerFn = (msg: string) => void;

	// ----------------------------------
	//            commands
	// ----------------------------------

	type _ToCommand<CommandKey extends keyof PubSubCommandMap> = {
		command: CommandKey;

		/** Host ID of the sender, added during publishing. */
		senderId?: string;

		/** Host IDs of the receivers. */
		targets?: string[];

		/** Whether the command should be sent to the sender as well. */
		selfSend?: boolean;

		/** Whether the command should be debounced when received. */
		debounce?: boolean;
	} & (PubSubCommandMap[CommandKey] extends never
		? { payload?: never } // some commands carry no payload
		: { payload: PubSubCommandMap[CommandKey] });

	type ToCommand<CommandKey extends keyof PubSubCommandMap> = Resolve<_ToCommand<CommandKey>>;

	namespace Commands {
		export type ReloadLicense = ToCommand<'reload-license'>;
		export type ReloadOIDCConfiguration = ToCommand<'reload-oidc-config'>;
		export type ReloadSamlConfiguration = ToCommand<'reload-saml-config'>;
		export type ReloadOAuthSigningKeys = ToCommand<'reload-oauth-signing-keys'>;
		export type ReloadCredentialsOverwrites = ToCommand<'reload-overwrite-credentials'>;
		export type RestartEventBus = ToCommand<'restart-event-bus'>;
		export type ReloadExternalSecretsProviders = ToCommand<'reload-external-secrets-providers'>;
		export type CommunityPackageInstall = ToCommand<'community-package-install'>;
		export type CommunityPackageUpdate = ToCommand<'community-package-update'>;
		export type CommunityPackageUninstall = ToCommand<'community-package-uninstall'>;
		export type GetWorkerId = ToCommand<'get-worker-id'>;
		export type GetWorkerStatus = ToCommand<'get-worker-status'>;
		export type StopExecution = ToCommand<'stop-execution'>;
		export type AddWebhooksTriggersAndPollers = ToCommand<'add-webhooks-triggers-and-pollers'>;
		export type RemoveTriggersAndPollers = ToCommand<'remove-triggers-and-pollers'>;
		export type DisplayWorkflowActivation = ToCommand<'display-workflow-activation'>;
		export type DisplayWorkflowDeactivation = ToCommand<'display-workflow-deactivation'>;
		export type DisplayWorkflowActivationError = ToCommand<'display-workflow-activation-error'>;
		export type DisplayWorkflowPublicationStatus = ToCommand<'display-workflow-publication-status'>;
		export type WorkflowPublishWakeUp = ToCommand<'workflow-publish-wake-up'>;
		export type RelayExecutionLifecycleEvent = ToCommand<'relay-execution-lifecycle-event'>;
		export type ClosePushConnections = ToCommand<'close-push-connections'>;
		export type RelayAgentExecutionUpdate = ToCommand<'relay-agent-execution-update'>;
		export type RelayAgentQueuedChat = ToCommand<'relay-agent-queued-chat'>;
		export type CancelAgentChatExecution = ToCommand<'cancel-agent-chat-execution'>;
		export type CancelAgentChatForeground = ToCommand<'cancel-agent-chat-foreground'>;
		export type StopAgentSession = ToCommand<'stop-agent-session'>;
		export type RelayAgentMessageQueueUpdate = ToCommand<'relay-agent-message-queue-update'>;
		export type RelayAgentBackgroundJobsUpdate = ToCommand<'relay-agent-background-tasks-update'>;
		export type RelayAgentThreadTitleUpdate = ToCommand<'relay-agent-thread-title-update'>;
		export type RelayAgentUpdate = ToCommand<'relay-agent-update'>;
		export type ResumeAgentWorkflowTool = ToCommand<'resume-agent-workflow-tool'>;
		export type CancelAgentBackgroundJob = ToCommand<'cancel-agent-background-job'>;
		export type WakeAgentBackgroundJob = ToCommand<'wake-agent-background-job'>;
		export type AgentQueueAvailable = ToCommand<'agent-queue-available'>;
		export type ResetAgentTestRun = ToCommand<'reset-agent-test-run'>;
		export type RelayChatStreamEvent = ToCommand<'relay-chat-stream-event'>;
		export type RelayInstanceAiEvent = ToCommand<'relay-instance-ai-event'>;
		export type RelayInstanceAiTaskControl = ToCommand<'relay-instance-ai-task-control'>;
		export type RelayChatHumanMessage = ToCommand<'relay-chat-human-message'>;
		export type RelayChatMessageEdit = ToCommand<'relay-chat-message-edit'>;
		export type ClearTestWebhooks = ToCommand<'clear-test-webhooks'>;
		export type ReloadSsoProvisioningConfiguration =
			ToCommand<'reload-sso-provisioning-configuration'>;
		export type ReloadSourceControlConfiguration = ToCommand<'reload-source-control-config'>;
		export type ReloadMcpRegistry = ToCommand<'reload-mcp-registry'>;
		export type ReloadOtelConfig = ToCommand<'reload-otel-config'>;
		export type ReloadPublicApiRateLimitSettings =
			ToCommand<'reload-public-api-rate-limit-settings'>;
		export type ReloadInstanceAiSettings = ToCommand<'reload-instance-ai-settings'>;
		export type SelfHealingFailure = ToCommand<'self-healing-failure'>;
		export type ReloadAgentsSettings = ToCommand<'reload-agents-settings'>;
		export type ReloadMcpSettings = ToCommand<'reload-mcp-settings'>;
		export type ReloadMcpServersSettings = ToCommand<'reload-mcp-servers-settings'>;
		export type ReloadSkillSyncSettings = ToCommand<'reload-skill-sync-settings'>;
		export type ReloadKnowledgeCollectionsSettings =
			ToCommand<'reload-knowledge-collections-settings'>;
		export type ReloadAiPreferenceSettings = ToCommand<'reload-ai-preference-settings'>;
		export type CancelTestRun = ToCommand<'cancel-test-run'>;
		export type CancelCollection = ToCommand<'cancel-collection'>;
		export type AgentChatIntegrationChanged = ToCommand<'agent-chat-integration-changed'>;
		export type AgentChatSubscriptionChanged = ToCommand<'agent-chat-subscription-changed'>;
		export type AgentChatLeaderChannelRequest = ToCommand<'agent-chat-leader-channel-request'>;
		export type AgentChatLeaderChannelResult = ToCommand<'agent-chat-leader-channel-result'>;
		export type AgentTasksChanged = ToCommand<'agent-tasks-changed'>;
		export type AgentWakeupChanged = ToCommand<'agent-wakeup-changed'>;
		export type RedactionFloorChanged = ToCommand<'redaction-floor-changed'>;
		export type ReloadTypeAvailabilityPolicies = ToCommand<'reload-type-availability-policies'>;
		export type ReloadSoftExcludedNodes = ToCommand<'reload-soft-excluded-nodes'>;
		export type ReloadExecutionLimits = ToCommand<'reload-execution-limits'>;
		export type PromotionEnvironmentChanged = ToCommand<'promotion-environment-changed'>;
	}

	/** Command sent via the `n8n.commands` pubsub channel. */
	export type Command =
		| Commands.ReloadLicense
		| Commands.RestartEventBus
		| Commands.ReloadExternalSecretsProviders
		| Commands.CommunityPackageInstall
		| Commands.CommunityPackageUpdate
		| Commands.CommunityPackageUninstall
		| Commands.GetWorkerId
		| Commands.GetWorkerStatus
		| Commands.StopExecution
		| Commands.AddWebhooksTriggersAndPollers
		| Commands.RemoveTriggersAndPollers
		| Commands.DisplayWorkflowActivation
		| Commands.DisplayWorkflowDeactivation
		| Commands.DisplayWorkflowActivationError
		| Commands.DisplayWorkflowPublicationStatus
		| Commands.WorkflowPublishWakeUp
		| Commands.RelayExecutionLifecycleEvent
		| Commands.ClosePushConnections
		| Commands.RelayAgentExecutionUpdate
		| Commands.RelayAgentQueuedChat
		| Commands.CancelAgentChatExecution
		| Commands.CancelAgentChatForeground
		| Commands.StopAgentSession
		| Commands.RelayAgentMessageQueueUpdate
		| Commands.RelayAgentBackgroundJobsUpdate
		| Commands.RelayAgentThreadTitleUpdate
		| Commands.RelayAgentUpdate
		| Commands.ResumeAgentWorkflowTool
		| Commands.CancelAgentBackgroundJob
		| Commands.WakeAgentBackgroundJob
		| Commands.AgentQueueAvailable
		| Commands.ResetAgentTestRun
		| Commands.RelayChatStreamEvent
		| Commands.RelayInstanceAiEvent
		| Commands.RelayInstanceAiTaskControl
		| Commands.RelayChatHumanMessage
		| Commands.RelayChatMessageEdit
		| Commands.ClearTestWebhooks
		| Commands.ReloadOIDCConfiguration
		| Commands.ReloadSamlConfiguration
		| Commands.ReloadOAuthSigningKeys
		| Commands.ReloadCredentialsOverwrites
		| Commands.ReloadSsoProvisioningConfiguration
		| Commands.ReloadSourceControlConfiguration
		| Commands.ReloadMcpRegistry
		| Commands.ReloadOtelConfig
		| Commands.ReloadPublicApiRateLimitSettings
		| Commands.ReloadInstanceAiSettings
		| Commands.SelfHealingFailure
		| Commands.ReloadAgentsSettings
		| Commands.ReloadMcpSettings
		| Commands.ReloadMcpServersSettings
		| Commands.ReloadSkillSyncSettings
		| Commands.ReloadKnowledgeCollectionsSettings
		| Commands.ReloadAiPreferenceSettings
		| Commands.CancelTestRun
		| Commands.CancelCollection
		| Commands.AgentChatIntegrationChanged
		| Commands.AgentChatSubscriptionChanged
		| Commands.AgentChatLeaderChannelRequest
		| Commands.AgentChatLeaderChannelResult
		| Commands.AgentTasksChanged
		| Commands.AgentWakeupChanged
		| Commands.RedactionFloorChanged
		| Commands.ReloadTypeAvailabilityPolicies
		| Commands.ReloadSoftExcludedNodes
		| Commands.ReloadExecutionLimits
		| Commands.PromotionEnvironmentChanged;

	// ----------------------------------
	//         worker responses
	// ----------------------------------

	type _ToWorkerResponse<WorkerResponseKey extends keyof PubSubWorkerResponseMap> = {
		/** ID of worker sending the response. */
		senderId: string;

		/** IDs of processes to send the response to. */
		targets?: string[];

		/** Content of worker response. */
		response: WorkerResponseKey;

		/** Whether the worker response should be debounced when received. */
		debounce?: boolean;
	} & (PubSubWorkerResponseMap[WorkerResponseKey] extends never
		? { payload?: never } // some responses carry no payload
		: { payload: PubSubWorkerResponseMap[WorkerResponseKey] });

	type ToWorkerResponse<WorkerResponseKey extends keyof PubSubWorkerResponseMap> = Resolve<
		_ToWorkerResponse<WorkerResponseKey>
	>;

	/** Response sent via the `n8n.worker-response` pubsub channel. */
	export type WorkerResponse = ToWorkerResponse<'response-to-get-worker-status'>;
}
