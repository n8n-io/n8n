import type {
	AgentPersonalisation,
	McpToolPermissions,
	NodeTypeAvailability,
} from '@n8n/api-types';
import type { Component, InjectionKey, Ref } from 'vue';

export type ConnectionItemKind =
	| 'node'
	| 'workflow'
	| 'mcp-server'
	| 'agent'
	| 'data-store'
	| 'service'
	| 'skill'
	| 'collection';

export type ToolIconSource =
	| { type: 'file'; src: string }
	| { type: 'icon'; name: string; color?: string }
	| { type: 'avatar'; personalisation: AgentPersonalisation };

/** The subset of `ToolIconSource` that `N8nNodeIcon` can render; avatar sources need their own tile. */
export type NodeIconSource = Extract<ToolIconSource, { type: 'file' } | { type: 'icon' }>;

/** The host can supply a node icon when the item has no explicit icon. */
export const TOOL_NODE_ICON_RESOLVER_KEY: InjectionKey<
	(name: string) => NodeIconSource | undefined
> = Symbol('tool-node-icon-resolver');

/**
 * Renderer for `{ type: 'avatar' }` icon sources. The consumer that passes
 * avatar items injects the component at its mount site.
 */
export const TOOL_ICON_AVATAR_RENDERER_KEY = Symbol(
	'tool-icon-avatar-renderer',
) as InjectionKey<Component | null>;

/** The host supplies the policy explanation for restricted tools. */
export const TOOL_RESTRICTION_RENDERER_KEY: InjectionKey<Component> = Symbol(
	'tool-restriction-renderer',
);

export interface ToolCredentialRef {
	authType: string;
	displayName?: string;
	credentialId?: string;
	required?: boolean;
	/** Gateway credits: no stored credential. `credentialId` is `AI_GATEWAY_MANAGED_TAG` when selected. */
	aiGateway?: boolean;
}

/**
 * `none` means no connection has been created. `disconnected` is reserved for
 * an existing connection that is currently unavailable.
 */
export type ToolConnectionStatus = 'none' | 'connecting' | 'connected' | 'disconnected';

export type ToolConnectionFailureReason = 'server_unavailable' | 'authentication' | 'unknown';

/** Whether a connection exists or is currently being established. */
export function hasToolConnection(status: ToolConnectionStatus): boolean {
	return status !== 'none';
}

export interface BaseConnectionItem {
	id: string;
	title: string;
	description?: string;
	iconSource?: ToolIconSource;
	status: ToolConnectionStatus;
	connectionFailureReason?: ToolConnectionFailureReason;
	credentials?: ToolCredentialRef[];
	longDescription?: string;
	/** Tab this item belongs to. Falls back to `CATEGORY_BY_KIND` when unset. */
	category?: ToolCategoryKey;
	/** Reviewed and approved by n8n. Drives the shield badge, install state irrelevant. */
	verified?: boolean;
	/** Backed by n8n Connect (AI Gateway): credentials are managed, shows a "Free credits" pill. */
	freeCredits?: boolean;
	/** Not yet installed: swaps the Connect action for an Install one. */
	communityPreview?: boolean;
	installing?: boolean;
	/** Non-admin cannot install; the action is disabled with a contact-admin tooltip. */
	installDisabled?: boolean;
	/**
	 * Row is visible but not selectable. Used to surface incompatible items
	 * (e.g. a workflow with a Wait node) at the bottom of a category so the user
	 * can see why they're missing instead of the row simply being absent.
	 */
	disabled?: boolean;
	/** Human-readable explanation shown as a tooltip when `disabled` is true. */
	disabledReason?: string;
}

export interface NodeConnectionItem extends BaseConnectionItem {
	kind: 'node';
	nodeTypeName: string;
	/** Set when a node type policy blocks this type. */
	restriction?: NodeTypeAvailability;
}

export interface WorkflowConnectionItem extends BaseConnectionItem {
	kind: 'workflow';
	workflowId: string;
	/** Short caveat shown next to the title, e.g. the workflow is not published. */
	warning?: string;
}

export interface McpServerTool {
	id: string;
	name: string;
	description?: string;
	/** Partitions tools into READ TOOLS / WRITE TOOLS chips in the detail view. */
	category?: 'read' | 'write';
}

export interface PublisherInfo {
	name: string;
	url?: string;
}

export type McpToolSettings = McpToolPermissions & {
	connectionTimeoutMs?: number;
};

export type ToolConnectionSettings = McpToolSettings;

export interface McpServerConnectionItem extends BaseConnectionItem {
	kind: 'mcp-server';
	availableTools: McpServerTool[];
	isOfficial?: boolean;
	settings?: McpToolSettings;
	publisher?: PublisherInfo;
	version?: string;
	docsUrl?: string;
}

export interface AgentConnectionItem extends BaseConnectionItem {
	kind: 'agent';
	agentId: string;
}

export interface DataStoreConnectionItem extends BaseConnectionItem {
	kind: 'data-store';
	dataStoreId: string;
}

export interface ServiceConnectionItem extends BaseConnectionItem {
	kind: 'service';
	serviceId: string;
}

export interface SkillConnectionItem extends BaseConnectionItem {
	kind: 'skill';
	skillId: string;
	attached: boolean;
	attaching?: boolean;
}

/** A knowledge collection. The row adds it, or shows it as added with a Remove action. */
export interface CollectionConnectionItem extends BaseConnectionItem {
	kind: 'collection';
	collectionId: string;
	attached: boolean;
	/** A short line about the contents, such as "3 files", shown before the action. */
	summary: string;
}

export type ToolConnectionItem =
	| NodeConnectionItem
	| WorkflowConnectionItem
	| McpServerConnectionItem
	| AgentConnectionItem
	| DataStoreConnectionItem
	| ServiceConnectionItem
	| SkillConnectionItem
	| CollectionConnectionItem;

/**
 * One tab in the modal. Consumers declare the subset they support. `data` has
 * no supplier yet and is reserved for folding the vector-store picker in later.
 */
export type ToolCategoryKey =
	| 'all'
	| 'connected'
	| 'built-in'
	| 'mcp'
	| 'ai'
	| 'n8n'
	| 'n8n-connect'
	| 'app-action'
	| 'community'
	| 'workflows'
	| 'agents'
	| 'project'
	| 'global'
	| 'data'
	| 'recommended';

/** Used when an item carries no explicit `category`. */
export const CATEGORY_BY_KIND: Record<ConnectionItemKind, ToolCategoryKey> = {
	node: 'app-action',
	workflow: 'workflows',
	'mcp-server': 'mcp',
	service: 'built-in',
	agent: 'agents',
	'data-store': 'data',
	skill: 'project',
	collection: 'project',
};

/**
 * A type alias, not an interface: N8nRecycleScroller requires an implicit
 * index signature, which interfaces do not get.
 */
export type FlattenedRow = {
	key: string;
	item: ToolConnectionItem;
};

export interface PickableCredential {
	id: string;
	name: string;
	type: string;
}

/**
 * Read-only credentials lookup + create/edit triggers. Injected by each
 * consumer at the modal mount site so the shared module doesn't import
 * editor-ui stores (which would break Storybook's dev-server bundling).
 */
export interface ToolConnectionCredentialAdapter {
	getCredentialsByType: (authType: string) => readonly PickableCredential[];
	openNewCredential: (
		authType: string,
		item: ToolConnectionItem,
		credentialTypes?: readonly string[],
	) => void;
	openExistingCredential: (credentialId: string) => void;
}

export const TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY = Symbol(
	'tool-connection-credential-adapter',
) as InjectionKey<ToolConnectionCredentialAdapter | null>;

/**
 * i18n key for the credits pill on gateway-backed rows: "Free credits" until an
 * allowance is used up, then "n8n credits". Injected by the consumer (from
 * `aiGateway.store`) so the shared module stays free of editor-ui stores; rows
 * without `freeCredits` never read it.
 */
export type CreditsLabelKey = 'generic.freeCredits' | 'generic.n8nCredits';

export const TOOL_CONNECTION_CREDITS_LABEL_KEY = Symbol(
	'tool-connection-credits-label',
) as InjectionKey<Ref<CreditsLabelKey> | null>;
