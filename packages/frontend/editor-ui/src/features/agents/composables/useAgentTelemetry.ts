import { AGENTS_N8N_CHAT_FLAG, type AgentChatMode } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { InferTelemetryProps, TelemetryEventDef } from '@n8n/telemetry';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useRootStore } from '@n8n/stores/useRootStore';
import { usePostHog } from '@/app/stores/posthog.store';
import { useAgentsN8nChatFlag } from './useAgentsN8nChatFlag';
import type { AgentConfigFingerprint, AgentTelemetryStatus } from './agentTelemetry.utils';
import type { KnowledgeFileKind } from '@/features/agents/utils/knowledgeFile';

export type AgentCreateSource =
	| 'button'
	| 'dropdown'
	| 'card'
	| 'empty_state_blank'
	| 'empty_state_prompt'
	| 'empty_state_template'
	| 'command_bar';
export type N8nChatAgentSource = 'card' | 'library';
export type N8nChatHint = 'channel_chip' | 'new_chat_sidebar';
export type KnowledgeUploadClientFailureReason = Extract<
	InferTelemetryProps<typeof TELEMETRY_EVENT.AGENTS.USER_FAILED_AGENT_KNOWLEDGE_UPLOAD>,
	{ stage: 'client' }
>['reason'];
export type KnowledgeCollectionUploadClientFailureReason = Extract<
	InferTelemetryProps<typeof TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD>,
	{ stage: 'client' }
>['reason'];
/** Where the user creates a collection: the collections page, or the knowledge tab of an agent. */
export type KnowledgeCollectionTelemetrySource =
	| { source: 'settings' }
	| { source: 'agent'; agentId: string };
export type AgentSessionFilterName = InferTelemetryProps<
	typeof TELEMETRY_EVENT.AGENTS.USER_APPLIED_SESSION_FILTER
>['filter_names'][number];
export type AgentPreviewNewChatSource = InferTelemetryProps<
	typeof TELEMETRY_EVENT.AGENTS.USER_CLICKED_NEW_TEST_CHAT_ICON_FROM_TEST_PANEL
>['source'];
export type AgentPreviewMoreOption = InferTelemetryProps<
	typeof TELEMETRY_EVENT.AGENTS.USER_CLICKED_AN_OPTION_FROM_MORE_LIST
>['option'];
export type AgentSetupListItemName = InferTelemetryProps<
	typeof TELEMETRY_EVENT.AGENTS.USER_CLICKED_SETUP_LIST_ITEM
>['item_name'];

export function useAgentTelemetry() {
	const telemetry = useTelemetry();
	const rootStore = useRootStore();
	const isAgentsN8nChatFlag = useAgentsN8nChatFlag();

	const common = () => ({ push_ref: rootStore.pushRef });

	// Reports `null` when the user has no flag value for this experiment.
	function currentN8nChatVariant(): string | null {
		const variant = usePostHog().getVariant(AGENTS_N8N_CHAT_FLAG);
		return typeof variant === 'string' ? variant : null;
	}

	// Telemetry is best-effort: every track call is wrapped so a RudderStack
	// failure can never surface to a caller (and never takes down a critical
	// path like publish or save).
	function safeTrack<T extends TelemetryEventDef>(event: T, props: InferTelemetryProps<T>) {
		try {
			telemetry.track(event, props);
		} catch {
			// Swallow — telemetry must not break user-facing flows.
		}
	}

	function trackClickedAgentsTab(params: {
		agentId: string;
		name: InferTelemetryProps<typeof TELEMETRY_EVENT.AGENTS.USER_CLICKED_AGENTS_TAB>['name'];
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_AGENTS_TAB, {
			agent_id: params.agentId,
			name: params.name,
			...common(),
		});
	}

	function trackClickedKnowledgeUpload(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_KNOWLEDGE_UPLOAD, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackClickedTraceItem(params: {
		agentId: string;
		itemType: InferTelemetryProps<
			typeof TELEMETRY_EVENT.AGENTS.USER_CLICKED_TRACE_ITEM
		>['item_type'];
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_TRACE_ITEM, {
			agent_id: params.agentId,
			item_type: params.itemType,
			...common(),
		});
	}

	function trackAppliedSessionFilter(params: {
		agentId: string;
		filterNames: InferTelemetryProps<
			typeof TELEMETRY_EVENT.AGENTS.USER_APPLIED_SESSION_FILTER
		>['filter_names'];
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_APPLIED_SESSION_FILTER, {
			agent_id: params.agentId,
			filter_names: params.filterNames,
			...common(),
		});
	}

	function trackClickedNewTestChat(params: { agentId: string; source: AgentPreviewNewChatSource }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_NEW_TEST_CHAT_ICON_FROM_TEST_PANEL, {
			agent_id: params.agentId,
			source: params.source,
			...common(),
		});
	}

	function trackClickedPreviewMoreOptions(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_MORE_OPTIONS_FROM_TEST_PANEL, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackClickedPreviewMoreOption(params: {
		agentId: string;
		option: AgentPreviewMoreOption;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_AN_OPTION_FROM_MORE_LIST, {
			agent_id: params.agentId,
			option: params.option,
			...common(),
		});
	}

	function trackClickedNewAgent(source: AgentCreateSource, agentId: string, templateId?: string) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_NEW_AGENT, {
			source,
			agent_id: agentId,
			...(templateId ? { template_id: templateId } : {}),
			...common(),
		});
	}

	function trackSubmittedMessage(params: {
		agentId: string;
		status: AgentTelemetryStatus;
		agentConfig: AgentConfigFingerprint;
		chatMode?: AgentChatMode;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_SUBMITTED_MESSAGE_TO_AGENT, {
			agent_id: params.agentId,
			mode: 'test', // Constant dimension kept for warehouse-schema stability.
			...(params.chatMode ? { chat_mode: params.chatMode } : {}),
			status: params.status,
			agent_config: params.agentConfig,
			...common(),
		});
	}

	function trackAddedTrigger(params: {
		agentId: string;
		triggerType: string;
		triggers: string[];
		configVersion: string;
		status: AgentTelemetryStatus;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_ADDED_TRIGGER_TO_AGENT, {
			agent_id: params.agentId,
			trigger_type: params.triggerType,
			triggers: params.triggers,
			config_version: params.configVersion,
			status: params.status,
			...common(),
		});
	}

	function trackRemovedTrigger(params: {
		agentId: string;
		triggerType: string;
		triggers: string[];
		configVersion: string;
		status: AgentTelemetryStatus;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_REMOVED_TRIGGER_FROM_AGENT, {
			agent_id: params.agentId,
			trigger_type: params.triggerType,
			triggers: params.triggers,
			config_version: params.configVersion,
			status: params.status,
			...common(),
		});
	}

	function trackOpenedToolFromList(params: { agentId: string; toolType: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_OPENED_AGENT_TOOL, {
			agent_id: params.agentId,
			tool_type: params.toolType,
			...common(),
		});
	}

	function trackOpenedSkillFromList(params: { agentId: string; skillId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_OPENED_AGENT_SKILL, {
			agent_id: params.agentId,
			skill_id: params.skillId,
			...common(),
		});
	}

	function trackOpenedAddSkillModal(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_OPENED_ADD_SKILL_MODAL, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackRevertedChangesOnAgent(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_REVERTED_CHANGES_ON_AGENT, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackClickedTraceDetailsFromTestPanel(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_TRACE_DETAILS_FROM_TEST_PANEL, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackGeneratedTestScenarios(params: { agentId: string; isRegenerate: boolean }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_GENERATED_TEST_SCENARIOS, {
			agent_id: params.agentId,
			is_regenerate: params.isRegenerate,
			...common(),
		});
	}

	function trackSelectedTestScenario(params: { agentId: string; scenarioIndex: number }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_SELECTED_TEST_SCENARIO, {
			agent_id: params.agentId,
			scenario_index: params.scenarioIndex,
			...common(),
		});
	}

	function trackClickedFinishSetup(params: { agentId?: string } = {}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_FINISH_SETUP, {
			...(params.agentId ? { agent_id: params.agentId } : {}),
			...common(),
		});
	}

	function trackClickedSetupListItem(params: {
		agentId?: string;
		itemName: AgentSetupListItemName;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_SETUP_LIST_ITEM, {
			...(params.agentId ? { agent_id: params.agentId } : {}),
			item_name: params.itemName,
			...common(),
		});
	}

	function trackImportedSkill(params: {
		agentId: string;
		source: 'skill_file' | 'folder';
		status: 'success' | 'error';
		referenceCount?: number;
		error?: string;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_IMPORTED_AGENT_SKILL, {
			agent_id: params.agentId,
			source: params.source,
			status: params.status,
			reference_count: params.referenceCount ?? 0,
			...(params.error ? { error: params.error } : {}),
			...common(),
		});
	}

	function trackStartedChannelSetup(params: { agentId: string; channelType: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_STARTED_AGENT_CHANNEL_SETUP, {
			agent_id: params.agentId,
			channel_type: params.channelType,
			...common(),
		});
	}

	function trackClosedChannelSetup(params: {
		agentId: string;
		channelType: string;
		completed: boolean;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLOSED_AGENT_CHANNEL_SETUP, {
			agent_id: params.agentId,
			channel_type: params.channelType,
			completed: params.completed,
			...common(),
		});
	}

	function trackFailedToConnectChannel(params: {
		agentId: string;
		channelType: string;
		stage: 'persist' | 'before_save' | 'connect';
		conflict: boolean;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_FAILED_TO_CONNECT_AGENT_CHANNEL, {
			agent_id: params.agentId,
			channel_type: params.channelType,
			stage: params.stage,
			conflict: params.conflict,
			...common(),
		});
	}

	function trackCheckedTeamsCredential(params: {
		agentId: string;
		trigger: 'auto' | 'recheck';
		status: 'ok' | 'failed';
		reason?: InferTelemetryProps<
			typeof TELEMETRY_EVENT.AGENTS.USER_CHECKED_TEAMS_CHANNEL_CREDENTIAL
		>['reason'];
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CHECKED_TEAMS_CHANNEL_CREDENTIAL, {
			agent_id: params.agentId,
			trigger: params.trigger,
			status: params.status,
			...(params.reason ? { reason: params.reason } : {}),
			...common(),
		});
	}

	function trackCheckedWhatsAppCredential(params: {
		agentId: string;
		trigger: 'auto' | 'recheck';
		status: 'ok' | 'failed';
		reason?: InferTelemetryProps<
			typeof TELEMETRY_EVENT.AGENTS.USER_CHECKED_WHATSAPP_CHANNEL_CREDENTIAL
		>['reason'];
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CHECKED_WHATSAPP_CHANNEL_CREDENTIAL, {
			agent_id: params.agentId,
			trigger: params.trigger,
			status: params.status,
			...(params.reason ? { reason: params.reason } : {}),
			...common(),
		});
	}

	function trackClickedWhatsAppLink(params: {
		agentId: string;
		target: InferTelemetryProps<
			typeof TELEMETRY_EVENT.AGENTS.USER_CLICKED_WHATSAPP_CHANNEL_LINK
		>['target'];
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_WHATSAPP_CHANNEL_LINK, {
			agent_id: params.agentId,
			target: params.target,
			...common(),
		});
	}

	function trackClickedDeployToAzure(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_DEPLOY_TO_AZURE_FOR_TEAMS_CHANNEL, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackDownloadedTeamsAppPackage(params: {
		agentId: string;
		status: 'success' | 'error';
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_DOWNLOADED_TEAMS_APP_PACKAGE, {
			agent_id: params.agentId,
			status: params.status,
			...common(),
		});
	}

	function trackDuplicatedAgent(params: {
		sourceAgentId: string;
		agentId: string;
		projectId: string;
	}) {
		try {
			telemetry.track('User duplicated agent', {
				source_agent_id: params.sourceAgentId,
				agent_id: params.agentId,
				project_id: params.projectId,
				...common(),
			});
		} catch {
			// Swallow — telemetry must not break user-facing flows.
		}
	}

	function trackViewedN8nChatHint(params: { hint: N8nChatHint; agentId?: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_VIEWED_N8N_CHAT_HINT, {
			hint: params.hint,
			...(params.agentId ? { agent_id: params.agentId } : {}),
			variant: currentN8nChatVariant(),
			...common(),
		});
	}

	function trackDismissedN8nChatHint(params: { hint: N8nChatHint; agentId?: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_DISMISSED_N8N_CHAT_HINT, {
			hint: params.hint,
			...(params.agentId ? { agent_id: params.agentId } : {}),
			variant: currentN8nChatVariant(),
			...common(),
		});
	}

	function trackSelectedN8nChatAgent(params: { agentId: string; source: N8nChatAgentSource }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_SELECTED_N8N_CHAT_AGENT, {
			agent_id: params.agentId,
			source: params.source,
			variant: currentN8nChatVariant(),
			...common(),
		});
	}

	function trackSentMessageToN8nChatAgent(params: {
		agentId: string;
		threadId: string;
		isNewThread: boolean;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_SENT_MESSAGE_TO_N8N_CHAT_AGENT, {
			agent_id: params.agentId,
			thread_id: params.threadId,
			is_new_thread: params.isNewThread,
			variant: currentN8nChatVariant(),
			...common(),
		});
	}

	// No-op with the flag off, so sidebar callers don't need their own flag check.
	function trackClickedSidebarItem(
		params: { item: 'new_chat' } | { item: 'chat'; chatType: 'assistant' | 'agent' },
	) {
		if (!isAgentsN8nChatFlag.value) return;
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_N8N_CHAT_SIDEBAR_ITEM, {
			...(params.item === 'new_chat'
				? { item: 'new_chat' as const }
				: { item: 'chat' as const, chat_type: params.chatType }),
			variant: currentN8nChatVariant(),
			...common(),
		});
	}

	function trackOpenedKnowledgeTab(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_OPENED_AGENT_KNOWLEDGE_TAB, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackStartedAddingKnowledge(
		params: { agentId: string } & ({ kind: 'file'; fileCount: number } | { kind: 'vector_store' }),
	) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_STARTED_ADDING_AGENT_KNOWLEDGE, {
			agent_id: params.agentId,
			kind: params.kind,
			...(params.kind === 'file' ? { file_count: params.fileCount } : {}),
			...common(),
		});
	}

	function trackOpenedKnowledgeFile(params: {
		source: 'agent' | 'collection' | 'mcp_server';
		fileType: KnowledgeFileKind;
		truncated: boolean;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_OPENED_KNOWLEDGE_FILE, {
			source: params.source,
			file_type: params.fileType,
			truncated: params.truncated,
			...common(),
		});
	}

	/** Server rejections are sent by the backend, so the editor reports only its own checks. */
	function trackFailedKnowledgeUpload(params: {
		agentId: string;
		reason: KnowledgeUploadClientFailureReason;
		fileCount: number;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_FAILED_AGENT_KNOWLEDGE_UPLOAD, {
			stage: 'client',
			agent_id: params.agentId,
			file_count: params.fileCount,
			reason: params.reason,
			...common(),
		});
	}

	function trackViewedKnowledgeCollections(params: { collectionCount: number }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_VIEWED_KNOWLEDGE_COLLECTIONS, {
			collection_count: params.collectionCount,
			...common(),
		});
	}

	function trackToggledKnowledgeCollections(params: { state: boolean }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_TOGGLED_KNOWLEDGE_COLLECTIONS, {
			state: params.state,
			...common(),
		});
	}

	function trackStartedCreatingKnowledgeCollection(source: KnowledgeCollectionTelemetrySource) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_STARTED_CREATING_KNOWLEDGE_COLLECTION, {
			source: source.source,
			...(source.source === 'agent' ? { agent_id: source.agentId } : {}),
			...common(),
		});
	}

	function trackCreatedKnowledgeCollection(
		params: { collectionId: string; projectId: string } & KnowledgeCollectionTelemetrySource,
	) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CREATED_KNOWLEDGE_COLLECTION, {
			collection_id: params.collectionId,
			project_id: params.projectId,
			source: params.source,
			...(params.source === 'agent' ? { agent_id: params.agentId } : {}),
			...common(),
		});
	}

	/** Server rejections are sent by the backend, so the editor reports only its own checks. */
	function trackFailedKnowledgeCollectionUpload(params: {
		collectionId: string;
		reason: KnowledgeCollectionUploadClientFailureReason;
		fileCount: number;
	}) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD, {
			stage: 'client',
			collection_id: params.collectionId,
			file_count: params.fileCount,
			reason: params.reason,
			...common(),
		});
	}

	function trackHeldActionsShown(params: { agentId: string; actionCount: number }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.AGENT_HELD_ACTIONS_SHOWN, {
			agent_id: params.agentId,
			action_count: params.actionCount,
			...common(),
		});
	}

	function trackOpenedHeldActionPreview(params: { agentId: string }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_OPENED_HELD_ACTION_PREVIEW, {
			agent_id: params.agentId,
			...common(),
		});
	}

	function trackClickedRunHeldActions(params: { agentId: string; actionCount: number }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_CLICKED_RUN_HELD_AGENT_ACTIONS, {
			agent_id: params.agentId,
			action_count: params.actionCount,
			...common(),
		});
	}

	function trackStartedNewTestRun(params: { agentId: string; hadMessages: boolean }) {
		safeTrack(TELEMETRY_EVENT.AGENTS.USER_STARTED_NEW_AGENT_TEST_RUN, {
			agent_id: params.agentId,
			had_messages: params.hadMessages,
			...common(),
		});
	}

	return {
		safeTrack,
		trackHeldActionsShown,
		trackOpenedHeldActionPreview,
		trackClickedRunHeldActions,
		trackStartedNewTestRun,
		trackClickedAgentsTab,
		trackClickedKnowledgeUpload,
		trackClickedTraceItem,
		trackAppliedSessionFilter,
		trackClickedNewTestChat,
		trackClickedPreviewMoreOptions,
		trackClickedPreviewMoreOption,
		trackClickedNewAgent,
		trackSubmittedMessage,
		trackAddedTrigger,
		trackRemovedTrigger,
		trackOpenedToolFromList,
		trackOpenedSkillFromList,
		trackOpenedAddSkillModal,
		trackRevertedChangesOnAgent,
		trackClickedTraceDetailsFromTestPanel,
		trackGeneratedTestScenarios,
		trackSelectedTestScenario,
		trackClickedFinishSetup,
		trackClickedSetupListItem,
		trackImportedSkill,
		trackDuplicatedAgent,
		trackViewedN8nChatHint,
		trackDismissedN8nChatHint,
		trackStartedChannelSetup,
		trackClosedChannelSetup,
		trackFailedToConnectChannel,
		trackCheckedTeamsCredential,
		trackCheckedWhatsAppCredential,
		trackClickedWhatsAppLink,
		trackClickedDeployToAzure,
		trackDownloadedTeamsAppPackage,
		trackSelectedN8nChatAgent,
		trackSentMessageToN8nChatAgent,
		trackClickedSidebarItem,
		trackOpenedKnowledgeTab,
		trackStartedAddingKnowledge,
		trackOpenedKnowledgeFile,
		trackFailedKnowledgeUpload,
		trackViewedKnowledgeCollections,
		trackToggledKnowledgeCollections,
		trackStartedCreatingKnowledgeCollection,
		trackCreatedKnowledgeCollection,
		trackFailedKnowledgeCollectionUpload,
	};
}
