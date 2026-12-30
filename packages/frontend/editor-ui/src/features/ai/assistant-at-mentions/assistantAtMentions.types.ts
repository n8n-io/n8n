import type { Ref } from 'vue';
import type { InstanceAiResourceAttachment } from '@n8n/api-types';

import type { ArtifactOrigin } from '@/features/ai/instanceAi/useResourceRegistry';

export type AssistantMentionKind = 'workflow' | 'node' | 'group' | 'agent' | 'gateway_action';

export type AssistantMentionSourceId = 'artifacts' | 'workflows' | 'agents';

export type AssistantMentionTriggerSource = 'typed' | 'button';

/**
 * Why the picker closed. `selected` is the only outcome that is not a dismissal.
 * `closed_menu` covers Escape, a click outside and focus loss, which the menu
 * reports as one close; `unavailable` is mentions turning off while the picker
 * was open, e.g. a send starting or the project changing.
 */
export type AssistantMentionCloseReason =
	| 'selected'
	| 'closed_menu'
	| 'deleted_trigger'
	| 'moved_caret'
	| 'unavailable';

export interface AssistantMentionCloseInfo {
	source: AssistantMentionTriggerSource;
	reason: AssistantMentionCloseReason;
}

/** What the picker showed when it closed. Counts cover top-level rows only. */
export interface AssistantMentionPickerOpenMetrics {
	mode: 'browse' | 'search';
	queryLength: number;
	resultCount: number;
	ambiguousResultCount: number;
	submenuOpenCount: number;
}

interface AssistantMentionItemBase {
	key: string;
	source: AssistantMentionSourceId;
	label: string;
	breadcrumbs: string[];
	entityId: string;
	description?: string;
	hasChildren?: boolean;
	children?: AssistantMentionItem[];
}

/** A workflow, or a node or canvas group inside one. */
export interface AssistantWorkflowMentionItem extends AssistantMentionItemBase {
	kind: 'workflow' | 'node' | 'group';
	workflowId: string;
	workflowName: string;
	groupId?: string;
	groupName?: string;
	nodeTypeName?: string;
	nodeTypeVersion?: number;
	nodeCount?: number;
}

/** An agent of the project. `entityId` is the agent id. */
export interface AssistantAgentMentionItem extends AssistantMentionItemBase {
	kind: 'agent';
	projectId: string;
}

export type AssistantMentionItem = AssistantWorkflowMentionItem | AssistantAgentMentionItem;

export interface AssistantMentionBrowseSection {
	id: AssistantMentionSourceId;
	items: AssistantMentionItem[];
}

export interface MentionSourceProvider {
	id: AssistantMentionSourceId;
	revision?: Readonly<Ref<number>>;
	browse(): Promise<AssistantMentionItem[]>;
	search(query: string): Promise<AssistantMentionItem[]>;
}

export interface WorkflowArtifactReference {
	id: string;
	name: string;
	/** How the artifact entered the thread. Telemetry only; absent when the host does not know. */
	origin?: ArtifactOrigin;
}

export interface WorkflowArtifactIndexNode {
	id: string;
	name: string;
	type: string;
	typeVersion: number;
}

export interface WorkflowArtifactIndexGroup {
	id: string;
	name: string;
	nodeIds: string[];
}

export interface WorkflowArtifactIndex {
	workflowId: string;
	workflowName: string;
	versionId: string;
	nodes: WorkflowArtifactIndexNode[];
	groups: WorkflowArtifactIndexGroup[];
	nodesById: Map<string, WorkflowArtifactIndexNode>;
	groupsById: Map<string, WorkflowArtifactIndexGroup>;
	nodeIdToGroupId: Map<string, string>;
}

export type WorkflowArtifactIndexStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface WorkflowArtifactIndexEntry {
	status: WorkflowArtifactIndexStatus;
	source?: 'active' | 'fetched';
	index?: WorkflowArtifactIndex;
	error?: unknown;
}

/** Where in the picker the user made a pick. Telemetry only. */
export interface AssistantMentionPickMetrics {
	mode: 'browse' | 'search';
	resultPosition: number;
	queryLength: number;
}

export interface AssistantMentionSelection {
	item: AssistantMentionItem;
	attachment: InstanceAiResourceAttachment;
	truncated: boolean;
	telemetry?: AssistantMentionPickMetrics;
}

/**
 * Mentions attached to a message, by kind plus a total. Keyed by `AssistantMentionKind`
 * so a new kind must be counted here too, and sent to telemetry as one object.
 */
export type AssistantMentionCounts = Record<AssistantMentionKind, number> & { total: number };

export const EMPTY_ASSISTANT_MENTION_COUNTS: AssistantMentionCounts = {
	total: 0,
	workflow: 0,
	node: 0,
	group: 0,
	agent: 0,
	gateway_action: 0,
};
