import type { ComputedRef, InjectionKey } from 'vue';

import type { useArtifactLinks } from '@/features/ai/instanceAi/artifactLinks';
import type {
	ChatResource,
	ChatRestrictedType,
} from '@/features/ai/shared/components/ChatMarkdown/ChatMarkdown.utils';

/** Builds a chat attachment's download/thumbnail URL for the panel's channel. */
export type AgentAttachmentUrlBuilder = (attachmentId: string) => string;

/** Provided by `AgentChatPanel` so attachments don't need `projectId`/`agentId`/`channel` props. */
export const AGENT_ATTACHMENT_URL_KEY: InjectionKey<AgentAttachmentUrlBuilder> =
	Symbol('agentAttachmentUrl');

/**
 * Sub-agent id → name map from the n8n Chat agent route. Chat-only members lack
 * `agent:list`, so `useSubAgentNames` uses this instead of the project agent list.
 */
export const AGENT_SUB_AGENT_NAMES_KEY: InjectionKey<ComputedRef<Map<string, string>>> =
	Symbol('agentSubAgentNames');

/** Names a tool step, or gives `undefined` to keep the label of the chat. */
export type AgentToolStepLabeler = (toolName: string, input: unknown) => string | undefined;

/** Provided by a host, such as the Assistant, that has more specific tool labels. */
export const AGENT_TOOL_STEP_LABEL_KEY: InjectionKey<AgentToolStepLabeler> =
	Symbol('agentToolStepLabel');

/** Provided by `AgentChatPanel` so chat activity steps know which scheduled wakeups are still pending. */
export const AGENT_PENDING_WAKEUP_IDS_KEY: InjectionKey<ComputedRef<ReadonlySet<string>>> =
	Symbol('agentPendingWakeupIds');

/**
 * Whether the session timeline shows the cost of a turn in dollars. The Assistant
 * hides it when the instance pays with Assistant credits. Without it, the cost shows.
 */
export const SESSION_TIMELINE_SHOW_COST_KEY: InjectionKey<() => boolean> =
	Symbol('sessionTimelineShowCost');

export const SESSION_TIMELINE_FIX_ERRORS_KEY: InjectionKey<{
	isAvailable: ComputedRef<boolean>;
	fixErrors: () => void;
}> = Symbol('sessionTimelineFixErrors');

/**
 * The resources that a host, such as the Assistant, knows. With it, the chat markdown
 * links the names of these resources and opens their links in the host preview.
 */
export interface AgentChatMarkdownHost {
	/** Every resource that the thread saw, to resolve the links in a reply. */
	resources: () => readonly ChatResource[];
	/** The resources that the agent made or changed. Their names in a reply become links. */
	linkableResources: () => readonly ChatResource[];
	/** The types that a policy blocks. A mention of one in a reply gets the restriction marker. */
	restrictedTypes?: () => readonly ChatRestrictedType[];
	artifactLinks: Pick<
		ReturnType<typeof useArtifactLinks>,
		'artifactHref' | 'routerPathHref' | 'toRouterPath'
	>;
}

export const AGENT_CHAT_MARKDOWN_HOST_KEY: InjectionKey<AgentChatMarkdownHost> =
	Symbol('agentChatMarkdownHost');
