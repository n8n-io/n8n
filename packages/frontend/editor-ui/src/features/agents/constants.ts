export {
	AGENTS_LIST_VIEW,
	AGENT_BUILDER_VIEW,
	AGENT_PREVIEW_VIEW,
	AGENT_VIEW,
	AGENT_SESSIONS_LIST_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
	PROJECT_AGENTS,
} from '@n8n/frontend-constants/agents';

export const AGENTS_MODULE_NAME = 'agents';
export const AGENTS_SETTINGS_VIEW = 'AgentsSettings';

export const AGENT_MIN_PANEL_WIDTH = 320;
export const AGENT_MAX_PANEL_WIDTH = 720;
export const AGENT_DEFAULT_PANEL_WIDTH = 480;
export const AGENT_DEFAULT_PANEL_WIDTH_RATIO = 0.3;

/** The shared "chat with a published agent over n8n Chat" screen. */
export const AGENT_N8N_CHAT_VIEW = 'AgentN8nChatView';

/** The "browse agents available over n8n Chat" library screen. */
export const AGENT_N8N_CHAT_LIBRARY_VIEW = 'AgentN8nChatLibraryView';

/**
 * n8n Chat agent search cap for the library view. Matches the backend filter
 * (`agentListFilterSchema.query` `.max(128)`, `@n8n/api-types`), so a longer
 * search term never reaches the API.
 */
export const AGENT_N8N_CHAT_SEARCH_MAX_LENGTH = 128;

export const AGENT_TOOLS_MODAL_KEY = 'agentToolsModal';
export const AGENT_TOOL_CONFIG_MODAL_KEY = 'agentToolConfigModal';
export const AGENT_GUARDRAIL_MODAL_KEY = 'agentGuardrailModal';
export const AGENT_SKILL_MODAL_KEY = 'agentSkillModal';
export const AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY = 'agentKnowledgeFileViewerModal';
export const AGENT_TASK_MODAL_KEY = 'agentTaskModal';
export const AGENT_SUB_AGENTS_MODAL_KEY = 'agentSubAgentsModal';
export const AGENT_VECTOR_STORES_MODAL_KEY = 'agentVectorStoresModal';

// The route names of the model comparison pages. Only this feature links to them.
export const AGENT_MODEL_COMPARISON_LIST_VIEW = 'AgentModelComparisonListView';
export const AGENT_MODEL_COMPARISON_REPORT_VIEW = 'AgentModelComparisonReportView';

/** The repeats of a comparison. The backend checks the same limits. */
export const COMPARISON_REPEATS = { min: 1, max: 5, default: 3 } as const;
export const AGENT_JSON_IMPORT_MODAL_KEY = 'agentJsonImportModal';
export const AGENT_CONFIRMATION_MODAL_KEY = 'agentConfirmation';
export const AGENT_VERSION_METADATA_MODAL_KEY = 'agentVersionMetadata';
export const AGENT_UNPUBLISHED_WORKFLOWS_MODAL_KEY = 'agentUnpublishedWorkflows';
export const AGENT_DUPLICATE_MODAL_KEY = 'agentDuplicateModal';
export const AGENT_DESCRIPTION_MODAL_KEY = 'agentDescriptionModal';

/** One-time n8n Chat hint popovers: set to `'true'` once the user dismisses the hint. */
export const N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS = {
	channel_chip: 'N8N_AGENTS_N8N_CHAT_HINT_CHANNEL_CHIP_DISMISSED',
	new_chat_sidebar: 'N8N_AGENTS_N8N_CHAT_HINT_NEW_CHAT_SIDEBAR_DISMISSED',
} as const;

export const AGENT_EPISODIC_MEMORY_CREDENTIAL_TYPE = 'openAiApi';

/** Synthetic tree key for the combined "Agent" panel (name/model/credential/instructions). */
export const AGENT_SECTION_KEY = '__agent';
/** Synthetic tree key for the advanced panel (reasoning/concurrency/approval). */
export const ADVANCED_SECTION_KEY = '__advanced';
/** Synthetic tree key for the full raw config.json view. */
export const CONFIG_JSON_SECTION_KEY = '__config_json';
/** Synthetic tree key for the agent executions tab. */
export const EXECUTIONS_SECTION_KEY = '__executions';
/** The Quality tab of the agent builder (`?section=quality`). */
export const QUALITY_SECTION_KEY = 'quality';
/** The comparison that the Quality tab shows (`?section=quality&comparison=<id>`). */
export const COMPARISON_QUERY_PARAM = 'comparison';
/** On the Sessions tab: show only the examples. */
export const EXAMPLES_QUERY_PARAM = 'examples';

/**
 * Rows read in one page of an agent's eval cases. Set to the row route's own ceiling
 * (`MAX_ITEMS_PER_PAGE`), which is the most this view can read without paging — so a
 * dataset is fully editable up to that size. Generation caps a dataset at 20, but
 * cases can also be added by hand or by attaching a table, and a row past this page
 * would otherwise be invisible *and* uneditable while still counting toward the run.
 * The card says so explicitly when the server's total exceeds what it loaded.
 */
export const AGENT_EVAL_CASES_PAGE_SIZE = 250;

/** Agent n8n Chat threads fetched for the sidebar's "recent chats" list. */
export const AGENT_N8N_CHAT_RECENT_THREADS_LIMIT = 10;

/** Rows in the recent-chats lists: the sidebar and the "Chat history" dropdown. */
export const RECENT_CHATS_LIMIT = 5;

/** Page size for the agent side of the "All chats" view's infinite scroll. */
export const AGENT_N8N_CHAT_HISTORY_PAGE_SIZE = 30;

export {
	CHAT_MESSAGE_ROLE,
	CHAT_MESSAGE_STATUS,
	HOST_EVENT_PLACEMENT,
	TOOL_CALL_STATE,
	type ChatMessageRole,
	type ChatMessageStatus,
	type ToolCallState,
} from '@/features/ai/shared/agentsChat/constants';

/** Query-string key the builder uses to deep-link into a chat session. */
export const CONTINUE_SESSION_ID_PARAM = 'continueSessionId';
export const NEW_SESSION_PARAM = 'newSession';
export const OPEN_PREVIEW_PARAM = 'openPreview';
/** Query-string key holding the embedded n8n Assistant panel's active thread id. */
export const ASSISTANT_THREAD_PARAM = 'assistantThread';

/**
 * History-state key for the agent id minted at the click. Carried to the
 * builder so the "clicked" and "created" telemetry events share a join key
 * even though no agent exists yet. Kept out of the URL so a hand-authored
 * query cannot force the builder to adopt an arbitrary id.
 */
export const PENDING_AGENT_ID_STATE = 'instanceAiPendingAgentId';

/**
 * History-state key for the empty-state starter (typed prompt or template id)
 * that the builder sends as the assistant's first message. Kept beside the
 * pending agent id, and out of the URL, for the same reason.
 */
export const PENDING_AGENT_STARTER_STATE = 'instanceAiPendingAgentStarter';

export const PENDING_ASSISTANT_HANDOFF_STATE = 'agentBuilderPendingAssistantHandoff';

/**
 * History-state key that asks the builder to open and scroll to the budget
 * ("Monthly usage") disclosure, for deep links from budget notices.
 */
export const PENDING_BUDGET_FOCUS_STATE = 'agentBuilderPendingBudgetFocus';

/** The channel modal row and view type of scheduled tasks. It is not a channel platform. */
export const AGENT_SCHEDULE_VIEW_TYPE = 'schedule';
