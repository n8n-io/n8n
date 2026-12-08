import type {
	AgentPersonalisation,
	McpToolPermission,
	McpToolPermissions,
	WorkflowReviewVersionSnapshot,
} from '@n8n/api-types';
import type { DatatableColumn, DialogSize } from '@n8n/design-system';
import type {
	INode,
	INodeParameters,
	INodeProperties,
	INodeTypeDescription,
	IWorkflowSettings,
	NodeParameterValueType,
} from 'n8n-workflow';

/**
 * UI a module renders but does not own.
 *
 * Each id names one shell-hosted component with a fixed contract. The union is
 * closed on purpose: this is not a generic slot system, and adding an id is a
 * reviewed change to the module contract, not a local decision.
 *
 * `project-filter` — a project picker. The project list, the permissions that
 * decide between local and remote search, and the search itself all live in
 * `features/collaboration/projects`, which sits above the module layer. A module
 * that needs to filter by project renders this instead of importing any of it.
 * `workflow-diff` renders plain workflow snapshots with the editor canvas.
 * `workflow-diff-placeholder` is the inert frame of `workflow-diff`, shown while a diff loads or
 * when it cannot show. The default slot holds the message over the frame. The `sourceLabel` and
 * `targetLabel` slots hold the panel labels.
 * `code-diff` renders a line diff of two texts in the editor theme.
 * `promotion-changes` lists what a promotion review changes. It loads the changes itself, so
 * the module needs no knowledge of the promotion types. The promotions module provides it, and
 * the shell registers it for the inbox module.
 * `promotion-issues` lists the dependencies that a promotion review leaves out. It loads them
 * itself, like `promotion-changes`.
 * `project-header` is the overview/project page header with the project tabs, which a
 * resource list page renders above its list.
 * `insights-summary` is the weekly insights summary of the overview pages. It loads the summary
 * itself and renders nothing when insights are not available to the user.
 * `resources-list-layout` is the shared resource list page (search, sort, pagination, empty
 * state). It takes the props and slots of the shell's `ResourcesListLayout`.
 * `node-type-icon` is the icon of a node type. It takes `SlotNodeTypeIconProps`.
 * `credential-type-icon` is the icon of a credential type. It takes `SlotCredentialTypeIconProps`.
 * `agent-modal-multi-step` is the two-step dialog shell used by the Agent Builder (select step
 * followed by configure step, with a back button and footer). It takes `SlotAgentModalMultiStepProps`.
 * It emits `update:open` and `back`. Its slots are the default slot (the step body),
 * `headerActions`, `footerLeft` and `footerActions`.
 * `tools-connection-modal` is the searchable picker list with an optional top Create row used by
 * the Agent Builder. It takes `SlotToolsConnectionModalProps`. With `embedded` and
 * `showConnectActions`, it emits `connect` and `open-detail` with the item, and `create` with the
 * active category. Its `row-footer` slot gets `{ item }` under each row. The contract test in
 * `ToolsConnectionModal.test.ts` keeps these names in sync.
 * `parameter-input-list` is the parameter form of the node details view. It takes
 * `SlotParameterInputListProps` and emits `valueChanged` with a `SlotParameterValueChange`. It
 * reads and writes the node that the `workflowDocument` capability sets, so a module that
 * renders it calls that capability with `{ provide: true }` in the same component.
 * `save-button` is the save button of the shell's editors, with its saving and saved states. It
 * takes `SlotSaveButtonProps` and emits `click`.
 * `assistant-usage` is the n8n Assistant usage of the instance: filters, totals, charts and users.
 * It loads the usage itself. Render it only when the `assistantUsageAvailable` capability is true.
 * `mcp-tool-permissions` sets Allow, Ask first or Block for the read and the write tools of an MCP
 * server, and for each tool. It takes `SlotMcpToolPermissionsProps` and emits
 * `update:modelValue` with the new `McpToolPermissions`.
 */
export type ModuleComponentSlot =
	| 'project-filter'
	| 'workflow-diff'
	| 'workflow-diff-placeholder'
	| 'code-diff'
	| 'promotion-changes'
	| 'promotion-issues'
	| 'project-header'
	| 'insights-summary'
	| 'resources-list-layout'
	| 'node-type-icon'
	| 'credential-type-icon'
	| 'agent-modal-multi-step'
	| 'tools-connection-modal'
	| 'node-tool-settings'
	| 'parameter-input-list'
	| 'save-button'
	| 'assistant-usage'
	| 'mcp-tool-permissions';

/**
 * The `v-model` value of the `project-filter` slot. `null` means "all projects".
 *
 * Deliberately narrow: `id` is all a consumer needs, and the host keeps the full
 * project object. A consumer writes only `null` (to clear); every non-null value
 * originates in the host.
 */
export type SlotProjectSelection = { id: string } | null;

/** Plain snapshots keep the editor canvas types inside the shell. */
export type SlotWorkflowDiffSnapshot = Pick<
	WorkflowReviewVersionSnapshot,
	'nodes' | 'connections'
> &
	Partial<Pick<WorkflowReviewVersionSnapshot, 'versionId' | 'createdAt' | 'nodeGroups'>> & {
		/** The workflow name on this side, when it differs from `workflowName`. */
		workflowName?: string;
		settings?: IWorkflowSettings;
		tags?: Array<{ id: string; name: string }>;
		isArchived?: boolean;
	};

export type SlotWorkflowDiffProps = {
	workflowId: string;
	workflowName: string;
	sourceSnapshot?: SlotWorkflowDiffSnapshot;
	targetSnapshot?: SlotWorkflowDiffSnapshot;
	sourceLabel?: string;
	targetLabel?: string;
	showFullscreenButton?: boolean;
	/** The canvases take scroll and zoom only after a click, so the page around them still scrolls. */
	requireCanvasFocus?: boolean;
	canvasIdPrefix?: string;
	hideTitle?: boolean;
};

export type SlotWorkflowDiffPlaceholderProps = {
	hideIllustration?: boolean;
};

export type SlotCodeDiffProps = {
	oldString: string;
	newString: string;
};

export type SlotPromotionChangesProps = {
	reviewId: string;
};

/**
 * The same review as `promotion-changes`. This is no alias of its props, because the Vue compiler
 * cannot resolve an alias of an imported type.
 */
export type SlotPromotionIssuesProps = {
	reviewId: string;
};

export type SlotNodeTypeIconProps = {
	nodeType: INodeTypeDescription | null;
	size?: number;
	circle?: boolean;
};

export type SlotParameterInputListProps = {
	parameters: INodeProperties[];
	nodeValues: INodeParameters;
	path?: string;
	hideDelete?: boolean;
	isReadOnly?: boolean;
};

/** Structurally the shell's `IUpdateInformation`. The `parameter-input-list` slot emits it as `valueChanged`. */
export type SlotParameterValueChange = {
	name: string;
	key?: string;
	value: NodeParameterValueType;
	node?: string;
	oldValue?: string | number;
	type?: 'optionsOrderChanged';
};

export type SlotSaveButtonProps = {
	saved: boolean;
	isSaving?: boolean;
	disabled?: boolean;
	/** Replaces the default "Saving" label while `isSaving` is true. */
	savingLabel?: string;
};

export type SlotCredentialTypeIconProps = {
	credentialTypeName: string;
	size?: number;
};

export type SlotNodeToolSettingsProps = {
	initialNode: INode;
	existingToolNames?: string[];
	projectId?: string;
	parameterIssues?: Record<string, string[]>;
	fromAiDisabledParameters?: string[];
	/** Parameters that the form does not show, for example the tool filter of an MCP client. */
	hiddenParameters?: string[];
	/** Parameters that show no issue, for example a required field that the user has not filled yet. */
	hiddenIssuesParameters?: string[];
	readOnly?: boolean;
};

/** A tool of an MCP server. `id` is the key of the tool in `McpToolPermissions.tools`. */
export type SlotMcpToolPermissionsTool = {
	id: string;
	name: string;
	description?: string;
	/** A tool without a category counts as a write tool. */
	category?: 'read' | 'write';
};

export type SlotMcpToolPermissionsProps = {
	modelValue: McpToolPermissions;
	availableTools: SlotMcpToolPermissionsTool[];
	/** The MCP server in the text of the confirmation to allow all write tools. */
	serverTitle: string;
	/** The editor is disabled until the status is `connected`. */
	status: 'none' | 'connecting' | 'connected' | 'disconnected';
	actor?: 'assistant' | 'agent';
	/** Permissions that the editor does not offer, for example `require_approval`. */
	excludePermissions?: McpToolPermission[];
	/** Tools that the server added since the user last saved. They get a "New" badge. */
	newToolIds?: string[];
};

export type SlotNodeToolSettingsInstance = {
	getNode: () => INode | null;
	handleChangeName: (name: string) => void;
};

/**
 * What the `promotion-changes` slot shows, emitted as `state`. Approve sends the head commit of
 * the changes that the reviewer saw, so it waits for `ready`.
 */
export type PromotionChangesState =
	| { status: 'loading' }
	| {
			status: 'ready';
			headCommitSha: string;
			/** How many issues the review has. A host shows the `promotion-issues` slot above 0. */
			issueCount?: number;
	  }
	| { status: 'unavailable' };

/** The create action shown as the main button of the `project-header` slot. */
export type SlotProjectHeaderMainButton =
	| 'workflow'
	| 'credential'
	| 'dataTable'
	| 'variable'
	| 'agent'
	| 'app'
	| 'mcpServer'
	| 'selfHealing';

export type SlotProjectHeaderProps = {
	hasActiveCallouts?: boolean;
	mainButton?: SlotProjectHeaderMainButton;
};

/** The search and filter values of the `resources-list-layout` slot. */
export type SlotResourcesListFilters = {
	search: string;
	homeProject: string;
	[key: string]: boolean | string | string[];
};

/** The list whose page size and sort the `resources-list-layout` slot persists. */
export type SlotResourcesListTabKey =
	| 'workflows'
	| 'credentials'
	| 'dataTable'
	| 'agents'
	| 'apps'
	| 'mcpServers';

export type SlotResourcesListLayoutProps<ResourceType> = {
	resourceKey: string;
	displayName?: (resource: ResourceType) => string;
	resources: ResourceType[];
	disabled: boolean;
	initialize?: () => Promise<void>;
	filters?: SlotResourcesListFilters;
	additionalFiltersHandler?: (
		resource: ResourceType,
		filters: SlotResourcesListFilters,
		matches: boolean,
	) => boolean;
	shareable?: boolean;
	sortFns?: Record<string, (a: ResourceType, b: ResourceType) => number>;
	sortOptions?: string[];
	type?: 'datatable' | 'list-full' | 'list-paginated';
	typeProps: { itemSize: number } | { columns: DatatableColumn[] };
	loading: boolean;
	customPageSize?: number;
	availablePageSizeOptions?: number[];
	totalItems?: number;
	resourcesRefreshing?: boolean;
	// Set to true if sorting and filtering is done outside of the component
	dontPerformSortingAndFiltering?: boolean;
	hasEmptyState?: boolean;
	uiConfig?: { searchEnabled: boolean; showFiltersDropdown: boolean; sortEnabled: boolean };
	tabKey?: SlotResourcesListTabKey;
	persistKeyExclusions?: string[];
};

export type SlotAgentModalMultiStepProps = {
	open: boolean;
	step: string;
	title: string;
	editableTitle?: boolean;
	titlePlaceholder?: string;
	titleMaxLength?: number;
	titleError?: string;
	showBack?: boolean;
	showFooter?: boolean;
	showCancel?: boolean;
	cancelLabel?: string;
	headerDivider?: boolean;
	headerDividerTone?: 'default' | 'warning';
	bodyFlush?: boolean;
	fixedSize?: boolean;
	stableHeight?: boolean;
	busy?: boolean;
	size?: DialogSize;
	stacked?: boolean;
	trapFocus?: boolean;
	disableOutsidePointerEvents?: boolean;
};

export type SlotToolCategoryKey =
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

export type SlotToolConnectionStatus = 'none' | 'connecting' | 'connected' | 'disconnected';

export type SlotBaseToolConnectionItem = {
	id: string;
	title: string;
	description?: string;
	status: SlotToolConnectionStatus;
	category?: SlotToolCategoryKey;
	disabled?: boolean;
	disabledReason?: string;
};

export type SlotWorkflowConnectionItem = SlotBaseToolConnectionItem & {
	kind: 'workflow';
	workflowId: string;
	/** Short caveat shown next to the title, such as "Not published". */
	warning?: string;
};

export type SlotAgentConnectionItem = SlotBaseToolConnectionItem & {
	kind: 'agent';
	agentId: string;
	iconSource?: { type: 'avatar'; personalisation: AgentPersonalisation };
};

export type SlotSkillConnectionItem = SlotBaseToolConnectionItem & {
	kind: 'skill';
	skillId: string;
	attached: boolean;
	attaching?: boolean;
};

export type SlotNodeConnectionItem = SlotBaseToolConnectionItem & {
	kind: 'node';
	nodeTypeName: string;
};

export type SlotToolConnectionItem =
	| SlotWorkflowConnectionItem
	| SlotAgentConnectionItem
	| SlotSkillConnectionItem
	| SlotNodeConnectionItem;

export type SlotToolsConnectionCreateAction = {
	category?: SlotToolCategoryKey;
	label: string;
	description?: string;
	testId?: string;
};

export type SlotToolsConnectionModalProps = {
	open?: boolean;
	items: SlotToolConnectionItem[];
	categories: SlotToolCategoryKey[];
	hideEmptyCategories?: boolean;
	iconlessRows?: boolean;
	keepItemOrder?: boolean;
	title?: string;
	searchPlaceholder?: string;
	size?: DialogSize;
	createAction?: SlotToolsConnectionCreateAction;
	createActionLoading?: boolean;
	loading?: boolean;
	emptyMessage?: string;
	noResultsMessage?: string;
	embedded?: boolean;
	showConnectActions?: boolean;
	groupSearchResults?: boolean;
	persistentScrollbar?: boolean;
	connectLabel?: (item: SlotToolConnectionItem) => string;
	connectAriaLabel?: (item: SlotToolConnectionItem) => string;
	connectedLabel?: (item: SlotToolConnectionItem) => string;
	categoryLabels?: Partial<Record<SlotToolCategoryKey, string>>;
};
