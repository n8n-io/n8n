<script lang="ts" setup>
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import Draggable from '@/app/components/Draggable.vue';
import EmptySharedSectionActionBox from '@/features/core/folders/components/EmptySharedSectionActionBox.vue';
import FolderHeaderPath from '@/features/core/folders/components/FolderHeaderPath.vue';
import FolderCard from '@/features/core/folders/components/FolderCard.vue';
import {
	FOLDER_LIST_ITEM_ACTIONS,
	MCP_ACCESS_ACTIONS,
} from '@/features/core/folders/folders.constants';
import ResourcesListEmptyState from '@/app/components/layouts/ResourcesListEmptyState.vue';
import ResourcesListLoadingState from '@/app/components/layouts/ResourcesListLoadingState.vue';
import ResourcesListLayout from '@/app/components/layouts/ResourcesListLayout.vue';
import {
	RESOURCE_LIST_COLUMN_WIDTH,
	RESOURCE_LIST_SORT_OPTIONS,
	type ResourceListColumn,
	useResourceListColumns,
} from '@/app/components/layouts/resourceListColumns';
import { useOpenWorkflowInAssistantStore } from '@/experiments/openWorkflowInAssistant/stores/openWorkflowInAssistant.store';
import ProjectHeader from '@/features/collaboration/projects/components/ProjectHeader.vue';
import WorkflowCard from '@/app/components/WorkflowCard.vue';
// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import UnpublishedWorkflowsReminderCardHighlight from '@/experiments/unpublishedWorkflowsReminder/components/UnpublishedWorkflowsReminderCardHighlight.vue';
// EOF Experiment cleanup
import WorkflowTagsDropdown from '@/features/shared/tags/components/WorkflowTagsDropdown.vue';
import { useAutoScrollOnDrag } from '@/app/composables/useAutoScrollOnDrag';
import { getDebounceTime, useDebounce } from '@n8n/composables/useDebounce';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { type BatchRange, useLoadMoreBatches } from '@/app/composables/useLoadMoreBatches';
import type {
	DragTarget,
	DropTarget,
	FolderListItem,
	WorkflowListEventMap,
} from '@/features/core/folders/folders.types';
import { useDependencies } from '@/app/composables/useDependencies';
import { isSelfHealingEnabled } from '@/features/collaboration/projects/projects.utils';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';
import { useFolders } from '@/features/core/folders/composables/useFolders';
import { useMessage } from '@/app/composables/useMessage';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { hasPermission } from '@/app/utils/rbac/permissions';
import {
	DEBOUNCE_TIME,
	DEFAULT_WORKFLOW_PAGE_SIZE,
	EnterpriseEditionFeature,
	MODAL_CONFIRM,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { COMMUNITY_PLUS_ENROLLMENT_MODAL } from '@/features/settings/usage/usage.constants';
import { useAITemplatesStarterCollectionStore } from '@/experiments/aiTemplatesStarterCollection/stores/aiTemplatesStarterCollection.store';
import SuggestedWorkflowCard from '@/experiments/personalizedTemplates/components/SuggestedWorkflowCard.vue';
import SuggestedWorkflows from '@/experiments/personalizedTemplates/components/SuggestedWorkflows.vue';
import { usePersonalizedTemplatesStore } from '@/experiments/personalizedTemplates/stores/personalizedTemplates.store';
import { useReadyToRunWorkflowsStore } from '@/experiments/readyToRunWorkflows/stores/readyToRunWorkflows.store';
import TemplateRecommendationV2 from '@/experiments/templateRecoV2/components/TemplateRecommendationV2.vue';
import TemplateRecommendationV3 from '@/experiments/personalizedTemplatesV3/components/TemplateRecommendationV3.vue';
import { usePersonalizedTemplatesV2Store } from '@/experiments/templateRecoV2/stores/templateRecoV2.store';
import { usePersonalizedTemplatesV3Store } from '@/experiments/personalizedTemplatesV3/stores/personalizedTemplatesV3.store';
import { useTrialIntroModalStore } from '@/experiments/trialIntroModal/stores/trialIntroModal.store';
import EmptyStateLayout from '@/app/components/layouts/EmptyStateLayout.vue';
import { useReadyToRunStore } from '@/features/workflows/readyToRun/stores/readyToRun.store';
import { useEmptyStateDetection } from '@/features/workflows/readyToRun/composables/useEmptyStateDetection';
import { useAgentListStore } from '@/features/agents/agentList.store';
import AgentCard from '@/features/agents/components/AgentCard.vue';
import ResourceScopeMenu from '@/app/components/forms/ResourceScopeMenu.vue';
import {
	parseResourceOwnership,
	type ResourceOwnership,
} from '@/app/components/forms/resourceOwnership';
import AgentFolderDialog, {
	type AgentFolderAction,
} from '@/features/agents/components/AgentFolderDialog.vue';
import { useRootStore } from '@n8n/stores/useRootStore';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import { useCreateAgent } from '@/features/agents/composables/useCreateAgent';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import type { AgentListItem } from '@/features/agents/agent.types';
import type { AgentListRowResource } from '@/features/agents/types';
import {
	listAgentsPage,
	listAgentsPageGlobal,
	type ListAgentsOptions,
	type ListAgentsSortBy,
} from '@/features/agents/composables/useAgentApi';
import { InsightsSummary, useInsightsStore } from '@n8n/frontend-module-insights';
import { useWorkflowsEmptyState } from '@/features/workflows/composables/useWorkflowsEmptyState';
import type {
	BaseFilters,
	FolderResource,
	Resource,
	SortingAndPaginationUpdates,
	UserAction,
	WorkflowListItem,
	WorkflowListResource,
	WorkflowResource,
} from '@/Interface';
import { useFoldersStore } from '@/features/core/folders/folders.store';
import { foldersEventBus } from '@/features/core/folders/folders.eventBus';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { WORKFLOW_CARD_MCP_TOGGLE_EXPERIMENT } from '@/app/constants/experiments';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { promotionEventBus } from '@n8n/frontend-module-promotions';
import { useTagsStore } from '@/features/shared/tags/tags.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useUsageStore } from '@/features/settings/usage/usage.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useEnvironmentsStore } from '@/features/settings/environments.ee/environments.store';
import { useDataTableStore } from '@/features/core/dataTable/dataTable.store';
import {
	MCP_SETTINGS_VIEW,
	useMCPStore,
	type ToggleWorkflowsMcpAccessResponse,
} from '@n8n/frontend-module-mcp';
import {
	useTypeAvailabilityPoliciesStore,
	WontExecuteCallout,
	WontExecuteFilter,
} from '@n8n/frontend-module-type-availability-policies';
import {
	parseExecutionBlockCauses,
	type WorkflowExecutionBlockCause,
	type WorkflowExecutionBlockCounts,
} from '@n8n/api-types';
import {
	type Project,
	type ProjectSharingData,
	ProjectTypes,
} from '@/features/collaboration/projects/projects.types';
import type { DropdownMenuItemProps, PathItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { createEventBus } from '@n8n/utils/event-bus';
import debounce from 'lodash/debounce';
import isEqual from 'lodash/isEqual';
import { type IUser, PROJECT_ROOT } from 'n8n-workflow';
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { type LocationQueryRaw, type RouteLocationRaw, useRoute, useRouter } from 'vue-router';

import {
	N8nEmptyState,
	N8nButton,
	N8nCallout,
	N8nCard,
	N8nCheckbox,
	N8nDropdownMenu,
	N8nIcon,
	N8nIconButton,
	N8nInfoTip,
	N8nInputLabel,
	N8nLink,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';

const SEARCH_DEBOUNCE_TIME = getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH);
const FILTERS_DEBOUNCE_TIME = 100;

interface Filters extends BaseFilters {
	status: string | boolean;
	showArchived: boolean;
	/** On Overview: All, Mine (my Personal project) or Shared with me. */
	ownership: ResourceOwnership;
	tags: string[];
	executionBlockedBy: WorkflowExecutionBlockCause[];
}

const StatusFilter = {
	ALL: '',
	ACTIVE: 'active',
	DEACTIVATED: 'deactivated',
};

/** Maps sort values from the ResourcesListLayout component to values expected by workflows endpoint */
const WORKFLOWS_SORT_MAP = {
	lastUpdated: 'updatedAt:desc',
	updatedAsc: 'updatedAt:asc',
	lastCreated: 'createdAt:desc',
	createdAsc: 'createdAt:asc',
	nameAsc: 'name:asc',
	nameDesc: 'name:desc',
} as const;

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const message = useMessage();
const toast = useToast();
const folderHelpers = useFolders();

const sourceControlStore = useSourceControlStore();
const usersStore = useUsersStore();
const workflowsStore = useWorkflowsStore();
const workflowsListStore = useWorkflowsListStore();
const credentialsStore = useCredentialsStore();
const environmentsStore = useEnvironmentsStore();
const dataTableStore = useDataTableStore();
const mcpStore = useMCPStore();
const settingsStore = useSettingsStore();
const projectsStore = useProjectsStore();
const telemetry = useTelemetry();
const uiStore = useUIStore();
const tagsStore = useTagsStore();
const foldersStore = useFoldersStore();
const favoritesStore = useFavoritesStore();
const posthogStore = usePostHog();
const usageStore = useUsageStore();
const insightsStore = useInsightsStore();
const aiStarterTemplatesStore = useAITemplatesStarterCollectionStore();
const personalizedTemplatesStore = usePersonalizedTemplatesStore();
const readyToRunWorkflowsStore = useReadyToRunWorkflowsStore();
const personalizedTemplatesV2Store = usePersonalizedTemplatesV2Store();
const personalizedTemplatesV3Store = usePersonalizedTemplatesV3Store();
const readyToRunStore = useReadyToRunStore();
const agentListStore = useAgentListStore();
const rootStore = useRootStore();
const trialIntroModalStore = useTrialIntroModalStore();
const typeAvailabilityPoliciesStore = useTypeAvailabilityPoliciesStore();

const documentTitle = useDocumentTitle();
const { callDebounced } = useDebounce();
const projectPages = useProjectPages();
const { next: nextFetch } = useLatestFetch();
const { fetchDependencyCounts } = useDependencies();
const { fetchWorkflowStatuses } = useSelfHealingStatus();
const { readOnlyEnv, projectPermissions } = useWorkflowsEmptyState();
const { hasKnownInstanceContent } = useEmptyStateDetection();
const emptinessResolved = ref(false);
// The shared page counts only shared workflows, so it never shows onboarding.
const isOnboardingPage = computed(
	() => projectPages.isOverviewSubPage && !projectPages.isSharedSubPage,
);

// Pinia state persists across in-app navigation, so any already-known content
// keeps the chrome instant; only a hard page load starts with unknown counts.
const deferChromeForOnboarding = computed(
	() => isOnboardingPage.value && !hasKnownInstanceContent.value && !emptinessResolved.value,
);

// We render component in a loading state until initialization is done
// This will prevent any additional workflow fetches while initializing
const loading = ref(true);
const breadcrumbsLoading = ref(false);
const filters = ref<Filters>({
	search: '',
	homeProject: '',
	status: StatusFilter.ALL,
	showArchived: false,
	ownership: '',
	tags: [],
	executionBlockedBy: [],
});

const workflowListEventBus = createEventBus<WorkflowListEventMap>();

type BreadcrumbAction = UserAction<IUser> & {
	children?: BreadcrumbAction[];
	tooltip?: string;
	suppressCloseAutoFocus?: boolean;
};

type McpAccessScope = {
	type: 'folder' | 'project';
	id: string;
	name: string;
};

type ResourcesListLayoutExpose = {
	getScrollContainer?: () => HTMLElement | null;
};

const resourcesListLayoutRef = useTemplateRef('resourcesListLayout');

const workflowsAndFolders = ref<WorkflowListResource[]>([]);

const batches = useLoadMoreBatches(DEFAULT_WORKFLOW_PAGE_SIZE);
const currentSort = ref('updatedAt:desc');

const currentFolderId = ref<string | null>(null);

const showCardsBadge = ref(false);

/**
 * Folder actions
 * These can appear on the list header, and then they are applied to current folder
 * or on each folder card, and then they are applied to the clicked folder
 * 'onlyAvailableOn' is used to specify where the action should be available, if not specified it will be available on both
 */
const folderActions = computed<
	Array<BreadcrumbAction & { onlyAvailableOn?: 'mainBreadcrumbs' | 'card' }>
>(() => [
	{
		label: i18n.baseText('generic.open'),
		value: FOLDER_LIST_ITEM_ACTIONS.OPEN,
		disabled: false,
		onlyAvailableOn: 'card',
	},
	{
		label: i18n.baseText('folders.actions.create'),
		value: FOLDER_LIST_ITEM_ACTIONS.CREATE,
		disabled: readOnlyEnv.value || !hasPermissionToCreateFolders.value,
	},
	{
		label: i18n.baseText('folders.actions.create.workflow'),
		value: FOLDER_LIST_ITEM_ACTIONS.CREATE_WORKFLOW,
		disabled: readOnlyEnv.value || !hasPermissionToCreateWorkflows.value,
	},
	{
		label:
			currentFolder.value && favoritesStore.isFavorite(currentFolder.value.id, 'folder')
				? i18n.baseText('favorites.remove')
				: i18n.baseText('favorites.add'),
		value: FOLDER_LIST_ITEM_ACTIONS.TOGGLE_FAVORITE,
		disabled: false,
		onlyAvailableOn: 'mainBreadcrumbs' as const,
	},
	{
		label: i18n.baseText('generic.rename'),
		value: FOLDER_LIST_ITEM_ACTIONS.RENAME,
		disabled: readOnlyEnv.value || !hasPermissionToUpdateFolders.value,
		// Focus moves to the name input; returning it to the trigger blurs and ends the edit.
		suppressCloseAutoFocus: true,
	},
	{
		label: i18n.baseText('folders.actions.moveToFolder'),
		value: FOLDER_LIST_ITEM_ACTIONS.MOVE,
		disabled: readOnlyEnv.value || !hasPermissionToUpdateFolders.value,
	},
	{
		label: i18n.baseText('generic.delete'),
		value: FOLDER_LIST_ITEM_ACTIONS.DELETE,
		disabled: readOnlyEnv.value || !hasPermissionToDeleteFolders.value,
	},
]);

const folderCardActions = computed(
	(): Array<UserAction<IUser>> =>
		folderActions.value.filter(
			(action) => !action.onlyAvailableOn || action.onlyAvailableOn === 'card',
		),
);

const mainBreadcrumbsActions = computed((): BreadcrumbAction[] =>
	folderActions.value.filter(
		(action) => !action.onlyAvailableOn || action.onlyAvailableOn === 'mainBreadcrumbs',
	),
);

const isShareable = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing],
);

const foldersEnabled = computed(() => {
	return settingsStore.isFoldersFeatureEnabled;
});

const mcpModuleActive = computed(() => settingsStore.isModuleActive('mcp'));

const mcpEnabled = computed(() => {
	return mcpModuleActive.value && settingsStore.moduleSettings.mcp?.mcpAccessEnabled;
});

const canManageInstanceMcp = computed(() =>
	hasPermission(['rbac'], { rbac: { scope: ['mcp:manage'] } }),
);

const isWorkflowCardMcpToggleEnabled = computed(() =>
	posthogStore.isVariantEnabled(
		WORKFLOW_CARD_MCP_TOGGLE_EXPERIMENT.name,
		WORKFLOW_CARD_MCP_TOGGLE_EXPERIMENT.variant,
	),
);

const resourceListColumns = useResourceListColumns();
const openWorkflowInAssistantStore = useOpenWorkflowInAssistantStore();

const listColumns = computed<ResourceListColumn[]>(() => [
	resourceListColumns.name(),
	...(showCardsBadge.value ? [resourceListColumns.location()] : []),
	resourceListColumns.updated(),
	resourceListColumns.created(),
	...(isWorkflowCardMcpToggleEnabled.value && mcpModuleActive.value
		? [
				{
					key: 'mcp',
					label: i18n.baseText('resourcesList.column.mcp'),
					width: RESOURCE_LIST_COLUMN_WIDTH.narrow,
					priority: 2 as const,
				},
			]
		: []),
	resourceListColumns.dependencies(),
	// Experiment cleanup: the second button belongs to openWorkflowInAssistant.
	resourceListColumns.actions(openWorkflowInAssistantStore.showsOptedOutCardButton ? 2 : 1),
]);

const showFolders = computed(() => {
	return foldersEnabled.value && !projectPages.isOverviewSubPage && !projectPages.isSharedSubPage;
});

const currentFolder = computed(() => {
	return currentFolderId.value ? foldersStore.breadcrumbsCache[currentFolderId.value] : null;
});

// Inside a folder, the page header shows the path to the folder and holds its actions
const showMainBreadcrumbs = computed(() => {
	return showFolders.value && !!currentFolderId.value && currentFolder.value !== null;
});

const folderRoute = (folderId: string): RouteLocationRaw => ({
	name: VIEWS.PROJECTS_FOLDERS,
	params: { projectId: currentBreadcrumbsProject.value?.id, folderId },
});

const projectRootRoute = computed<RouteLocationRaw>(() => ({
	name: VIEWS.PROJECTS_WORKFLOWS,
	params: { projectId: currentBreadcrumbsProject.value?.id },
}));

const isDragging = computed(() => {
	return foldersStore.draggedElement !== null;
});

const isDragNDropEnabled = computed(() => {
	return !readOnlyEnv.value && hasPermissionToUpdateFolders.value;
});

const listScrollContainer = computed<HTMLElement | null>(() => {
	const component = resourcesListLayoutRef.value as ResourcesListLayoutExpose | null;
	return component?.getScrollContainer?.() ?? null;
});

const isAutoScrollActive = computed(() => isDragging.value && isDragNDropEnabled.value);

useAutoScrollOnDrag({
	isActive: isAutoScrollActive,
	container: listScrollContainer,
});

const hasPermissionToCreateFolders = computed(() => {
	const project = currentProject.value ?? projectsStore.personalProject;
	if (!project) return false;
	return getResourcePermissions(project.scopes).folder.create === true;
});

const hasPermissionToUpdateFolders = computed(() => {
	const project = currentProject.value ?? projectsStore.personalProject;
	if (!project) return false;
	return getResourcePermissions(project.scopes).folder.update === true;
});

const hasPermissionToDeleteFolders = computed(() => {
	const project = currentProject.value ?? projectsStore.personalProject;
	if (!project) return false;
	return getResourcePermissions(project.scopes).folder.delete === true;
});

const hasPermissionToCreateWorkflows = computed(() => {
	if (!currentProject.value) return false;
	return getResourcePermissions(currentProject.value.scopes).workflow.create === true;
});

const hasPermissionToUpdateWorkflows = computed(() => {
	const project = currentProject.value ?? projectsStore.personalProject;
	if (!project) return false;
	return getResourcePermissions(project.scopes).workflow.update === true;
});

const currentProject = computed(() => projectsStore.currentProject);

const { createAgent } = useCreateAgent();
const emptyStateAgentProjectId = computed(
	() => currentProject.value?.id ?? projectsStore.personalProject?.id,
);
const { canCreate: canCreateAgentFromEmptyState } = useAgentPermissions(emptyStateAgentProjectId);
const showEmptyStateAgentButton = computed(
	() => settingsStore.isAgentsEnabled && !readOnlyEnv.value && canCreateAgentFromEmptyState.value,
);
const onEmptyStateCreateAgent = () => {
	if (!emptyStateAgentProjectId.value) return;
	createAgent(
		'empty_state_blank',
		emptyStateAgentProjectId.value,
		undefined,
		currentFolderId.value ?? undefined,
	);
};

const currentBreadcrumbsProject = computed(
	() => currentProject.value ?? projectsStore.personalProject,
);

const currentBreadcrumbsProjectName = computed(() => {
	const project = currentBreadcrumbsProject.value;
	if (!project) return undefined;

	return project.type === ProjectTypes.Personal
		? i18n.baseText('projects.menu.personal')
		: project.name;
});

const projectRootBreadcrumbsActions = computed<Array<UserAction<IUser>>>(() => {
	const project = currentBreadcrumbsProject.value;
	if (!project) return [];

	const actions: Array<UserAction<IUser>> = [
		{
			label: i18n.baseText('folders.actions.create'),
			value: FOLDER_LIST_ITEM_ACTIONS.CREATE,
			disabled: readOnlyEnv.value || !hasPermissionToCreateFolders.value,
		},
	];

	if (project.type !== ProjectTypes.Personal) {
		actions.push({
			label: favoritesStore.isFavorite(project.id, 'project')
				? i18n.baseText('favorites.remove')
				: i18n.baseText('favorites.add'),
			value: FOLDER_LIST_ITEM_ACTIONS.TOGGLE_FAVORITE,
			disabled: false,
		});
	}

	return actions;
});

const mcpAccessScope = computed<McpAccessScope | null>(() => {
	if (currentFolderId.value) {
		if (!currentFolder.value) return null;

		return {
			type: 'folder' as const,
			id: currentFolder.value.id,
			name: currentFolder.value.name,
		};
	}

	const project = currentBreadcrumbsProject.value;
	const name = currentBreadcrumbsProjectName.value;

	if (!project?.id || !name) return null;

	return {
		type: 'project' as const,
		id: project.id,
		name,
	};
});

const showMcpAccessActions = computed(
	() =>
		mcpModuleActive.value &&
		mcpAccessScope.value !== null &&
		!projectPages.isOverviewSubPage &&
		!projectPages.isSharedSubPage &&
		!readOnlyEnv.value &&
		hasPermissionToUpdateWorkflows.value,
);

const settingsLink = computed(() => router.resolve({ name: MCP_SETTINGS_VIEW }).href);

const mcpAccessBreadcrumbsAction = computed<BreadcrumbAction | null>(() => {
	if (!showMcpAccessActions.value || !mcpAccessScope.value) return null;

	return {
		label: i18n.baseText('resourceActions.mcpAccess.manage'),
		value: MCP_ACCESS_ACTIONS.MANAGE,
		disabled: false,
		children: [
			{
				label: i18n.baseText('resourceActions.mcpAccess.enable'),
				value: MCP_ACCESS_ACTIONS.ENABLE,
				disabled: false,
				tooltip: i18n.baseText('resourceActions.mcpAccess.enable.tooltip', {
					interpolate: { scopeName: mcpAccessScope.value.name },
				}),
			},
			{
				label: i18n.baseText('resourceActions.mcpAccess.disable'),
				value: MCP_ACCESS_ACTIONS.DISABLE,
				disabled: false,
				tooltip: i18n.baseText('resourceActions.mcpAccess.disable.tooltip', {
					interpolate: { scopeName: mcpAccessScope.value.name },
				}),
			},
		],
	};
});

type HeaderMenuItem = DropdownMenuItemProps<string>;

// The header menu shows an icon on each action, like the project actions in it.
const HEADER_MENU_ICONS: Record<string, string> = {
	[FOLDER_LIST_ITEM_ACTIONS.CREATE]: 'folder-plus',
	[FOLDER_LIST_ITEM_ACTIONS.CREATE_WORKFLOW]: 'workflow',
	[FOLDER_LIST_ITEM_ACTIONS.RENAME]: 'pen',
	[FOLDER_LIST_ITEM_ACTIONS.MOVE]: 'arrow-corner-up-right',
	[FOLDER_LIST_ITEM_ACTIONS.CHOWN]: 'user',
	[FOLDER_LIST_ITEM_ACTIONS.TAGS]: 'tag',
	[FOLDER_LIST_ITEM_ACTIONS.DELETE]: 'trash-2',
	[MCP_ACCESS_ACTIONS.MANAGE]: 'mcp',
};

function headerMenuIcon(value: string): HeaderMenuItem['icon'] {
	if (value === FOLDER_LIST_ITEM_ACTIONS.TOGGLE_FAVORITE) {
		const isFavorite = currentFolder.value
			? favoritesStore.isFavorite(currentFolder.value.id, 'folder')
			: false;
		return { type: 'icon', value: isFavorite ? 'star-filled' : 'star' };
	}
	const icon = HEADER_MENU_ICONS[value];
	return icon ? ({ type: 'icon', value: icon } as HeaderMenuItem['icon']) : undefined;
}

function toHeaderMenuItem(action: BreadcrumbAction): HeaderMenuItem {
	return {
		id: action.value,
		icon: headerMenuIcon(action.value),
		testId: `action-${action.value}`,
		label: action.label,
		disabled: action.disabled,
		children: action.children?.map(toHeaderMenuItem),
		hoverTooltip: action.tooltip,
		suppressCloseAutoFocus: action.suppressCloseAutoFocus,
	};
}

// The header's "…" menu adds the actions of the open folder. At the project root the header
// holds the project actions itself, so the page adds only the MCP access action.
const projectHeaderMenuItems = computed<HeaderMenuItem[]>(() => {
	if (showMainBreadcrumbs.value) return breadcrumbsActions.value.map(toHeaderMenuItem);
	const mcpAction = mcpAccessBreadcrumbsAction.value;
	if (currentFolderId.value || !mcpAction) return [];
	return [toHeaderMenuItem(mcpAction)];
});

const breadcrumbsActions = computed<BreadcrumbAction[]>(() => {
	const actions = currentFolder.value
		? mainBreadcrumbsActions.value
		: projectRootBreadcrumbsActions.value;
	const mcpAction = mcpAccessBreadcrumbsAction.value;

	return mcpAction ? [...actions, mcpAction] : actions;
});

const personalProject = computed<Project | null>(() => {
	return projectsStore.personalProject;
});

/** Agents shown in the Automations list next to the workflows. */
const agentItems = ref<AgentListItem[]>([]);
/**
 * The API returns at most this many agents in one request. The list total counts only the
 * agents in `agentItems`: with more agents than this, a total from the server count would stay
 * above the loaded rows, and the list would keep asking for more.
 */
const AGENTS_IN_LIST_LIMIT = 250;

const compareBySort = (a: { name: string; updatedAt: string; createdAt: string }, b: typeof a) => {
	const [field, direction] = currentSort.value.split(':');
	const sign = direction === 'asc' ? 1 : -1;
	if (field === 'name') return sign * a.name.localeCompare(b.name);
	const key = field === 'createdAt' ? 'createdAt' : 'updatedAt';
	return sign * (new Date(a[key]).getTime() - new Date(b[key]).getTime());
};

const workflowListResources = computed<Resource[]>(() => {
	const resources: Resource[] = (workflowsAndFolders.value || []).map((resource) => {
		if (resource.resource === 'folder') {
			return {
				resourceType: 'folder',
				id: resource.id,
				name: resource.name,
				createdAt: resource.createdAt.toString(),
				updatedAt: resource.updatedAt.toString(),
				homeProject: resource.homeProject,
				workflowCount: resource.workflowCount,
				subFolderCount: resource.subFolderCount,
				parentFolder: resource.parentFolder,
			} satisfies FolderResource;
		} else {
			return {
				resourceType: 'workflow',
				id: resource.id,
				name: resource.name,
				description: resource.description,
				active: resource.active ?? false,
				activeVersionId: resource.activeVersionId,
				isArchived: resource.isArchived,
				updatedAt: resource.updatedAt.toString(),
				createdAt: resource.createdAt.toString(),
				homeProject: resource.homeProject,
				scopes: resource.scopes,
				sharedWithProjects: resource.sharedWithProjects,
				readOnly: !getResourcePermissions(resource.scopes).workflow.update,
				tags: resource.tags,
				parentFolder: resource.parentFolder,
				settings: resource.settings,
				hasResolvableCredentials: resource.hasResolvableCredentials,
				publicationStatus: resource.publicationStatus,
			} satisfies WorkflowResource;
		}
	});
	if (agentItems.value.length === 0) return resources;

	// Folders stay first. Agents and workflows are merged in the current sort order.
	const folders = resources.filter((resource) => resource.resourceType === 'folder');
	const agents: AgentListRowResource[] = agentItems.value.map((agent) => ({
		...agent,
		resourceType: 'agent',
	}));
	const items = [
		...resources.filter((resource) => resource.resourceType !== 'folder'),
		...agents,
	] as Array<Resource & { name: string; updatedAt: string; createdAt: string }>;
	return [...folders, ...items.sort(compareBySort)];
});

const statusFilterOptions = computed(() => [
	{
		label: i18n.baseText('workflows.filters.status.all'),
		value: StatusFilter.ALL,
	},
	{
		label: i18n.baseText('workflows.filters.status.active'),
		value: StatusFilter.ACTIVE,
	},
	{
		label: i18n.baseText('workflows.filters.status.deactivated'),
		value: StatusFilter.DEACTIVATED,
	},
]);

const showReadyToRunWorkflowsCallout = computed(() => {
	const isEnabled = readyToRunWorkflowsStore.isFeatureEnabled;
	const isDismissed = readyToRunWorkflowsStore.isCalloutDismissed;

	return (
		isEnabled &&
		!isDismissed &&
		!loading.value &&
		!readOnlyEnv.value &&
		(projectPages.isOverviewSubPage ||
			(hasPermissionToCreateFolders.value && hasPermissionToCreateWorkflows.value))
	);
});

// When the module is off, the backend returns no workflows for this filter.
const isWontExecuteFilterActive = computed(
	() => typeAvailabilityPoliciesStore.isEnabled && filters.value.executionBlockedBy.length > 0,
);

// The cause counts of the page on screen. Every page fetch writes the store, a stale one too,
// so the view copies them behind the same check as the page.
const executionBlockedCounts = ref<WorkflowExecutionBlockCounts | undefined>();

// With no match, the empty filtered list already says so; a warning would be a false alarm.
const showWontExecuteCallout = computed(
	() =>
		isWontExecuteFilterActive.value && !loading.value && workflowsListStore.totalWorkflowCount > 0,
);

// The callout explains the filter and can clear it, so the list's "may be hidden" tip is not needed.
// The callout hides while the list loads. The tip stays hidden then too, so it does not flash.
const wontExecuteCalloutFilters = computed(() =>
	isWontExecuteFilterActive.value && (loading.value || workflowsListStore.totalWorkflowCount > 0)
		? ['executionBlockedBy']
		: [],
);

const hasFilters = computed(() => {
	return !!(
		filters.value.search ||
		filters.value.status !== StatusFilter.ALL ||
		filters.value.showArchived ||
		filters.value.ownership ||
		filters.value.tags.length ||
		isWontExecuteFilterActive.value
	);
});

// When there are no visible results but the project contains archived workflows,
// inform the user how to reveal them
const showArchivedOnlyHint = computed(() => {
	return (
		// Only a finished load can tell that everything here is archived. While the list
		// loads, no rows are known yet but the stored count already is.
		!loading.value &&
		foldersStore.workflowsCountLoaded &&
		workflowsAndFolders.value.length === 0 &&
		!hasFilters.value &&
		!filters.value.showArchived &&
		foldersStore.totalWorkflowCount > 0
	);
});

const isSelfHostedDeployment = computed(() => settingsStore.deploymentType === 'default');

const canUserRegisterCommunityPlus = computed(
	() => getResourcePermissions(usersStore.currentUser?.globalScopes).community.register,
);

const showRegisteredCommunityCTA = computed(
	() => isSelfHostedDeployment.value && !foldersEnabled.value && canUserRegisterCommunityPlus.value,
);

const showAIStarterCollectionCallout = computed(() => {
	return (
		!loading.value &&
		aiStarterTemplatesStore.isFeatureEnabled &&
		!aiStarterTemplatesStore.calloutDismissed &&
		!readOnlyEnv.value &&
		// We want to show the callout only if the user has permissions to create folders and workflows
		// but also on the overview page
		(projectPages.isOverviewSubPage ||
			(hasPermissionToCreateFolders.value && hasPermissionToCreateWorkflows.value))
	);
});

const showPersonalizedTemplates = computed(
	() => !loading.value && personalizedTemplatesStore.isFeatureEnabled(),
);

const shouldUseSimplifiedLayout = computed(() => {
	const simplifiedLayoutVisible = readyToRunStore.getSimplifiedLayoutVisibility(route);
	return !loading.value && simplifiedLayoutVisible;
});

const hasActiveCallouts = computed(() => {
	return (
		showAIStarterCollectionCallout.value ||
		showPersonalizedTemplates.value ||
		showReadyToRunWorkflowsCallout.value
	);
});

/**
 * WATCHERS, STORE SUBSCRIPTIONS AND EVENT BUS HANDLERS
 */

const visibleWorkflowIds = computed(() =>
	workflowsAndFolders.value
		.filter((r) => r.resource === 'workflow' || r.resource === undefined)
		.map((r) => r.id),
);

watch(
	[() => isSelfHealingEnabled(), visibleWorkflowIds],
	([enabled, workflowIds]) => {
		if (enabled && workflowIds.length > 0) {
			void fetchWorkflowStatuses(workflowIds);
		}
	},
	{ immediate: true },
);

watch([() => route.params?.projectId, () => route.name], async () => {
	loading.value = true;
	// Re-resolve emptiness for the new surface; while chrome is deferred the
	// layout is unmounted, so its own watcher can't drive the refetch.
	emptinessResolved.value = false;
	if (deferChromeForOnboarding.value) {
		void initialize();
	}
});

// On the shared page, count only shared workflows, so the empty state and archived hint are correct.
const fetchTotalCount = async (folderId = currentFolderId.value) =>
	await foldersStore.fetchTotalWorkflowsAndFoldersCount(
		route.params.projectId as string | undefined,
		folderId ?? undefined,
		projectPages.isSharedSubPage,
	);

let isClearingSearchOnFolderChange = false;

watch(
	() => route.params?.folderId,
	async (newVal) => {
		currentFolderId.value = newVal as string;
		filters.value.search = '';
		// A route-name change can run initialize() before the URL drops the old
		// search term. Stop it from restoring that term from the stale URL.
		isClearingSearchOnFolderChange = true;
		try {
			await saveFiltersOnQueryString();
		} finally {
			isClearingSearchOnFolderChange = false;
		}
		await Promise.all([fetchWorkflows(), fetchTotalCount()]);
	},
);

sourceControlStore.$onAction(({ name, after }) => {
	if (name !== 'pullWorkfolder') return;
	after(async () => await initialize());
});

/** The project header leaves the page when the package removed this project. */
async function onPromotionApplied() {
	await initialize();
}

const refreshWorkflows = async () => {
	await Promise.all([fetchWorkflows(), fetchTotalCount()]);
};

const onFolderCreated = async (payload: { projectId: string }) => {
	if (currentBreadcrumbsProject.value?.id !== payload.projectId) return;
	await refreshWorkflows();
};

const onFolderDeleted = async (payload: {
	folderId: string;
	workflowCount: number;
	folderCount: number;
}) => {
	const folderInfo = foldersStore.getCachedFolder(payload.folderId);
	foldersStore.deleteFoldersFromCache([payload.folderId, folderInfo?.parentFolder ?? '']);

	const nextFolderId =
		currentFolderId.value === payload.folderId
			? (folderInfo?.parentFolder ?? null)
			: currentFolderId.value;
	await fetchTotalCount(nextFolderId);

	// If the deleted folder is the current folder, navigate to the parent folder
	if (currentFolderId.value === payload.folderId) {
		void router.push({
			name: VIEWS.PROJECTS_FOLDERS,
			params: { projectId: route.params.projectId, folderId: folderInfo?.parentFolder ?? '' },
		});
	} else {
		await fetchWorkflows();
	}
	telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_DELETED_FOLDER, {
		resource_type: 'workflow',
		folder_id: payload.folderId,
		deleted_sub_folders: payload.folderCount,
		deleted_sub_workflows: payload.workflowCount,
	});
};

// The weekly summary shows only on the Overview workflows list.
const showInsights = computed(() => {
	return (
		projectPages.isOverviewSubPage &&
		!projectPages.isSharedSubPage &&
		insightsStore.isSummaryEnabled &&
		(workflowListResources.value.length > 0 ||
			(!personalizedTemplatesV2Store.isFeatureEnabled() &&
				!personalizedTemplatesV3Store.isFeatureEnabled()))
	);
});

const showTemplateRecommendationV2 = computed(() => {
	return personalizedTemplatesV2Store.isFeatureEnabled() && !loading.value;
});

const showTemplateRecommendationV3 = computed(() => {
	return personalizedTemplatesV3Store.isFeatureEnabled() && !loading.value;
});

/**
 * LIFE-CYCLE HOOKS
 */

onMounted(async () => {
	documentTitle.set(i18n.baseText('workflows.heading'));

	void usersStore.showPersonalizationSurvey();

	// ResourcesListLayout's own onMounted fetch can't run while chrome is
	// deferred (it isn't mounted), so trigger it here or the skeleton never resolves.
	if (deferChromeForOnboarding.value) {
		void initialize();
	}

	workflowListEventBus.on('resource-moved', fetchWorkflows);
	workflowListEventBus.on('workflow-duplicated', fetchWorkflows);
	workflowListEventBus.on('folder-deleted', onFolderDeleted);
	workflowListEventBus.on('folder-moved', moveFolder);
	workflowListEventBus.on('folder-transferred', onFolderTransferred);
	workflowListEventBus.on('workflow-moved', onWorkflowMoved);
	workflowListEventBus.on('workflow-transferred', onWorkflowTransferred);
	foldersEventBus.on('folder-created', onFolderCreated);
	promotionEventBus.on('applied', onPromotionApplied);
});

onBeforeUnmount(() => {
	promotionEventBus.off('applied', onPromotionApplied);
	workflowListEventBus.off('resource-moved', fetchWorkflows);
	workflowListEventBus.off('workflow-duplicated', fetchWorkflows);
	workflowListEventBus.off('folder-deleted', onFolderDeleted);
	workflowListEventBus.off('folder-moved', moveFolder);
	workflowListEventBus.off('folder-transferred', onFolderTransferred);
	workflowListEventBus.off('workflow-moved', onWorkflowMoved);
	workflowListEventBus.off('workflow-transferred', onWorkflowTransferred);
	foldersEventBus.off('folder-created', onFolderCreated);
});

/**
 * METHODS
 */

// Main component fetch methods
const isInitializing = ref(false);
let initializeQueued = false;

const fetchEmptyStateData = async () => {
	const variablesEnabled =
		settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables];
	const dataTablesEnabled = settingsStore.isDataTableFeatureEnabled;

	try {
		await Promise.all([
			credentialsStore.fetchAllCredentials(),
			variablesEnabled ? environmentsStore.fetchAllVariables() : Promise.resolve(),
			dataTablesEnabled ? dataTableStore.fetchDataTables('', 1, 1) : Promise.resolve(),
			settingsStore.isAgentsEnabled ? agentListStore.fetchTotalCount() : Promise.resolve(),
		]);
	} catch (error) {
		toast.showError(error, i18n.baseText('workflows.list.error.fetching.emptyStateData'));
	}
};

const initialize = async () => {
	if (isInitializing.value) {
		// A route change landed mid-fetch; re-run once the current pass settles
		// so the new route isn't resolved with the old route's data.
		initializeQueued = true;
		return;
	}
	isInitializing.value = true;
	try {
		loading.value = true;
		await setFiltersFromQueryString();

		currentFolderId.value = route.params.folderId as string | null;

		// Fetched in parallel to avoid a second round-trip on first run
		const emptinessUnknown = isOnboardingPage.value && !hasKnownInstanceContent.value;

		await Promise.all([
			fetchWorkflows(),
			workflowsListStore.fetchActiveWorkflows(),
			usageStore.getLicenseInfo(),
			fetchTotalCount(),
			...(emptinessUnknown ? [fetchEmptyStateData()] : []),
		]);

		// Stale case: stores showed content but the fresh workflow count is 0,
		// so the remaining counts are still needed to pick the right state.
		if (!emptinessUnknown && foldersStore.totalWorkflowCount === 0 && isOnboardingPage.value) {
			loading.value = true;
			await fetchEmptyStateData();
		}

		breadcrumbsLoading.value = false;
	} finally {
		loading.value = false;
		isInitializing.value = false;
		emptinessResolved.value = true;
		if (initializeQueued) {
			initializeQueued = false;
			void initialize();
		}
	}
};

/** The project, filters and sort of the current list */
const getWorkflowsListQuery = () => {
	const routeProjectId = route.params?.projectId as string | undefined;
	const homeProjectFilter = filters.value.homeProject || undefined;
	const parentFolder = (route.params?.folderId as string) || undefined;

	const tags = filters.value.tags.length
		? filters.value.tags.map((tagId) => tagsStore.tagsById[tagId]?.name)
		: [];

	const activeFilter =
		filters.value.status === StatusFilter.ALL
			? undefined
			: filters.value.status === StatusFilter.ACTIVE;

	const archivedFilter = filters.value.showArchived ? undefined : false;

	const executionBlockedBy = isWontExecuteFilterActive.value
		? filters.value.executionBlockedBy
		: undefined;

	return {
		projectId:
			routeProjectId ??
			(projectPages.isOverviewSubPage && filters.value.ownership === 'mine'
				? personalProject.value?.id
				: homeProjectFilter),
		sortBy: currentSort.value,
		filters: {
			query: filters.value.search || undefined,
			active: activeFilter,
			isArchived: archivedFilter,
			tags: tags.length ? tags : undefined,
			executionBlockedBy,
			parentFolderId: getParentFolderId(parentFolder),
		},
		// Only fetch folders if showFolders is enabled and there are not tags or active filter applied.
		// The folder query ignores these filters, so folders would stay in the list and in the count.
		includeFolders:
			showFolders.value && !tags.length && activeFilter === undefined && !executionBlockedBy,
		onlySharedWithMe:
			projectPages.isSharedSubPage ||
			(projectPages.isOverviewSubPage && filters.value.ownership === 'sharedWithMe'),
	};
};

/** Fetches the batch after the loaded rows */
const fetchWorkflowsBatch = async (range: BatchRange) => {
	const query = getWorkflowsListQuery();
	const { data } = await workflowsListStore.fetchWorkflowsRange(
		query.projectId,
		range,
		query.sortBy,
		query.filters,
		query.includeFolders,
		query.onlySharedWithMe,
	);
	return data;
};

const onResourcesFetched = (resources: WorkflowListResource[]) => {
	foldersStore.cacheFolders(
		resources
			.filter((resource) => resource.resource === 'folder')
			.map((r) => ({ id: r.id, name: r.name, parentFolder: r.parentFolder?.id })),
	);

	// Async-fetch dependency counts for visible workflows (fire-and-forget)
	// in the overview page we don't have a resource type
	const workflowIds = resources
		.filter((r) => r.resource === 'workflow' || r.resource === undefined)
		.map((r) => r.id);
	if (workflowIds.length > 0) {
		void fetchDependencyCounts(workflowIds, 'workflow');
	}
};

/**
 * Fetches:
 * - All loaded batches of workflows and folders
 * - Total count of workflows and folders in the current project
 * - Path to the current folder (if not cached)
 */
// The scope menu sets the ownership and project filters together. A new filters object reaches
// the list layout, which reports the change and refetches.
const onScopeChange = (scope: { ownership: ResourceOwnership; homeProject: string }) => {
	filters.value = { ...filters.value, ...scope };
};

// Home shows the scope menu when there is more than one scope to pick: the user has team
// projects, or a link opened the shared items.
const showScopeMenu = computed(
	() =>
		projectPages.isOverviewSubPage &&
		(projectsStore.myProjects.some((project) => project.type === ProjectTypes.Team) ||
			filters.value.ownership !== ''),
);

watch(
	() => filters.value.homeProject,
	(homeProject) => {
		if (homeProject && filters.value.ownership) {
			filters.value = { ...filters.value, ownership: '' };
		}
	},
);

/** Fetches the agents for the current project and folder. Agents ignore the workflow-only filters. */
const fetchAgentsForList = async (): Promise<{ count: number; data: AgentListItem[] }> => {
	const query = getWorkflowsListQuery();
	const hasWorkflowOnlyFilters =
		filters.value.tags.length > 0 ||
		filters.value.status !== StatusFilter.ALL ||
		isWontExecuteFilterActive.value;
	// Agents cannot be shared with a user, so the "Shared with me" filter shows no agents.
	if (
		!settingsStore.isAgentsEnabled ||
		projectPages.isSharedSubPage ||
		filters.value.ownership === 'sharedWithMe' ||
		hasWorkflowOnlyFilters
	) {
		return { count: 0, data: [] };
	}

	const folderId = (route.params?.folderId as string) || null;
	const search = filters.value.search || undefined;
	const folderFilter = !showFolders.value
		? {}
		: search
			? folderId
				? { parentFolderId: folderId, includeDescendants: true }
				: {}
			: { parentFolderId: folderId };
	const options: ListAgentsOptions = {
		offset: 0,
		limit: AGENTS_IN_LIST_LIMIT,
		sortBy: currentSort.value as ListAgentsSortBy,
		filter: {
			...folderFilter,
			...(search ? { query: search } : {}),
			...(filters.value.showArchived ? { includeArchived: true } : {}),
		},
	};

	try {
		return query.projectId
			? await listAgentsPage(rootStore.restApiContext, query.projectId, options)
			: await listAgentsPageGlobal(rootStore.restApiContext, options);
	} catch {
		return { count: 0, data: [] };
	}
};

const agentFolderAction = ref<AgentFolderAction | null>(null);
const agentFolderProjectId = ref('');

const openAgentMove = (agent: AgentListItem) => {
	agentFolderProjectId.value = agent.projectId;
	agentFolderAction.value = {
		mode: 'moveAgent',
		id: agent.id,
		name: agent.name,
		parentFolderId: agent.parentFolderId,
	};
};

const onSelectAgent = (agent: AgentListItem) => {
	void router.push({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: agent.projectId, agentId: agent.id },
	});
};

const fetchWorkflows = async () => {
	const isCurrent = nextFetch();
	const [firstRange, ...moreRanges] = batches.startRefresh();

	// We debounce here so that fast enough fetches don't trigger
	// the placeholder graphics for a few milliseconds, which would cause a flicker
	const delayedLoading = debounce(() => {
		loading.value = true;
	}, 300);

	const routeProjectId = route.params?.projectId as string | undefined;
	const parentFolder = (route.params?.folderId as string) || undefined;

	try {
		const query = getWorkflowsListQuery();
		// The first range is the first page; the server caps the rows of one request.
		const agentsPromise = fetchAgentsForList();
		const [firstPage, ...morePages] = await Promise.all([
			workflowsListStore.fetchWorkflowsPage(
				query.projectId,
				1,
				firstRange.take,
				query.sortBy,
				query.filters,
				query.includeFolders,
				query.onlySharedWithMe,
			),
			...moreRanges.map(fetchWorkflowsBatch),
		]);
		const fetchedResources = [...firstPage, ...morePages.flat()];

		if (!isCurrent()) return [];
		executionBlockedCounts.value = workflowsListStore.executionBlockedCounts;

		onResourcesFetched(fetchedResources);

		// This is for the case when user lands straight on a folder page
		const isCurrentFolderCached = foldersStore.breadcrumbsCache[parentFolder ?? ''] !== undefined;
		const needToFetchFolderPath = parentFolder && !isCurrentFolderCached && routeProjectId;

		if (needToFetchFolderPath) {
			breadcrumbsLoading.value = true;
			await foldersStore.getFolderPath(routeProjectId, parentFolder);
			breadcrumbsLoading.value = false;
		}

		const agentsPage = await agentsPromise;
		if (!isCurrent()) return [];
		agentItems.value = agentsPage.data;
		workflowsAndFolders.value = fetchedResources;

		// Toggle ownership cards visibility only after we have fetched the workflows
		showCardsBadge.value =
			projectPages.isOverviewSubPage ||
			projectPages.isSharedSubPage ||
			filters.value.search !== '' ||
			filters.value.tags.length > 0 ||
			isWontExecuteFilterActive.value;

		return fetchedResources;
	} catch (error) {
		if (!isCurrent()) return [];
		toast.showError(error, i18n.baseText('workflows.list.error.fetching'));
		// redirect to the project page if the folder is not found
		void router.push({ name: VIEWS.PROJECTS_FOLDERS, params: { projectId: routeProjectId } });
		return [];
	} finally {
		batches.endRefresh();
		delayedLoading.cancel();
		if (isCurrent()) {
			loading.value = false;
			if (breadcrumbsLoading.value) {
				breadcrumbsLoading.value = false;
			}
		}
	}
};

const loadMoreWorkflows = async () => {
	try {
		await batches.loadMore(
			workflowsAndFolders.value.length,
			fetchWorkflowsBatch,
			(fetchedResources) => {
				// A row can move between batches if it changed since the last request
				const loadedKeys = new Set(workflowsAndFolders.value.map((r) => `${r.resource}:${r.id}`));
				const newResources = fetchedResources.filter(
					(r) => !loadedKeys.has(`${r.resource}:${r.id}`),
				);
				if (newResources.length === 0) return false;
				workflowsAndFolders.value = [...workflowsAndFolders.value, ...newResources];
				onResourcesFetched(newResources);
				return true;
			},
		);
	} catch (error) {
		toast.showError(error, i18n.baseText('resourcesList.loadMore.error'));
	}
};

/**
 * Get parent folder id for filtering requests
 */
const getParentFolderId = (routeId?: string) => {
	// If parentFolder is defined in route, use it
	if (routeId !== null && routeId !== undefined) {
		return routeId;
	}

	// If we're on overview/shared page or searching, don't filter by parent folder
	if (projectPages.isOverviewSubPage || projectPages.isSharedSubPage || filters?.value.search) {
		return undefined;
	}

	// If filtering by tags or by execution blockers, search across all folders
	if (filters.value.tags.length > 0 || isWontExecuteFilterActive.value) {
		return undefined;
	}

	// Default: 0 will only show one level of folders
	return PROJECT_ROOT;
};

// Filter and sort methods
const onFiltersUpdated = async () => {
	batches.reset();
	void saveFiltersOnQueryString();
	if (!loading.value) {
		await callDebounced(fetchWorkflows, { debounceTime: FILTERS_DEBOUNCE_TIME, trailing: true });
	}
};

const onSearchUpdated = async (search: string) => {
	batches.reset();
	void saveFiltersOnQueryString();
	if (search) {
		await callDebounced(fetchWorkflows, { debounceTime: SEARCH_DEBOUNCE_TIME, trailing: true });
	} else {
		// No need to debounce when clearing search
		await fetchWorkflows();
	}
};

const setPaginationAndSort = async (payload: SortingAndPaginationUpdates) => {
	if (payload.sort) {
		batches.reset();
		currentSort.value =
			WORKFLOWS_SORT_MAP[payload.sort as keyof typeof WORKFLOWS_SORT_MAP] ?? 'updatedAt:desc';
	}
	// Don't fetch workflows if we are loading
	// This will prevent unnecessary API calls when changing sort and pagination from url/local storage
	// when switching between projects
	if (!loading.value) {
		await callDebounced(fetchWorkflows, { debounceTime: FILTERS_DEBOUNCE_TIME, trailing: true });
	}
};

const onClickTag = async (tagId: string) => {
	if (!filters.value.tags.includes(tagId)) {
		filters.value.tags.push(tagId);
		batches.reset();
		void saveFiltersOnQueryString();
		await fetchWorkflows();
	}
};

// Query string methods

const saveFiltersOnQueryString = async () => {
	// Get current query parameters
	const currentQuery = { ...route.query };

	// Update filter parameters
	if (filters.value.search) {
		currentQuery.search = filters.value.search;
	} else {
		delete currentQuery.search;
	}

	if (filters.value.status !== StatusFilter.ALL) {
		currentQuery.status = (filters.value.status === StatusFilter.ACTIVE).toString();
	} else {
		delete currentQuery.status;
	}

	if (filters.value.showArchived) {
		currentQuery.showArchived = 'true';
	} else {
		delete currentQuery.showArchived;
	}

	delete currentQuery.sharedWithMe;
	if (filters.value.ownership) {
		currentQuery.ownership = filters.value.ownership;
	} else {
		delete currentQuery.ownership;
	}

	if (filters.value.tags.length) {
		currentQuery.tags = filters.value.tags.join(',');
	} else {
		delete currentQuery.tags;
	}

	if (filters.value.executionBlockedBy.length) {
		currentQuery.executionBlockedBy = filters.value.executionBlockedBy.join(',');
	} else {
		delete currentQuery.executionBlockedBy;
	}

	if (filters.value.homeProject) {
		currentQuery.homeProject = filters.value.homeProject;
	} else {
		delete currentQuery.homeProject;
	}

	await router.replace({
		query: Object.keys(currentQuery).length ? currentQuery : undefined,
	});
};

const setFiltersFromQueryString = async () => {
	const { fullPath } = route;
	const newQuery: LocationQueryRaw = { ...route.query };
	const {
		tags,
		status,
		search,
		homeProject,
		sort,
		showArchived,
		sharedWithMe,
		ownership,
		executionBlockedBy,
	} = route.query ?? {};

	// Helper to check if string value is not empty
	const isValidString = (value: unknown): value is string =>
		typeof value === 'string' && value.trim().length > 0;

	// Handle home project
	if (isValidString(homeProject)) {
		await projectsStore.getAvailableProjects();
		if (isValidProjectId(homeProject)) {
			newQuery.homeProject = homeProject;
			filters.value.homeProject = homeProject;
		} else {
			delete newQuery.homeProject;
		}
	} else {
		delete newQuery.homeProject;
	}

	// Handle search
	if (isValidString(search) && !isClearingSearchOnFolderChange) {
		newQuery.search = search;
		filters.value.search = search;
	} else {
		delete newQuery.search;
	}

	// Handle tags
	if (isValidString(tags)) {
		await tagsStore.fetchAll();
		const validTags = tags
			.split(',')
			.filter((tag) => tagsStore.allTags.map((t) => t.id).includes(tag));

		if (validTags.length) {
			newQuery.tags = validTags.join(',');
			filters.value.tags = validTags;
		} else {
			delete newQuery.tags;
		}
	} else {
		delete newQuery.tags;
	}

	const validCauses =
		typeAvailabilityPoliciesStore.isEnabled && isValidString(executionBlockedBy)
			? parseExecutionBlockCauses(executionBlockedBy.split(','))
			: [];
	if (validCauses.length) {
		newQuery.executionBlockedBy = validCauses.join(',');
	} else {
		delete newQuery.executionBlockedBy;
	}
	filters.value.executionBlockedBy = validCauses;

	// Handle status
	if (isValidString(status)) {
		newQuery.status = status;
		filters.value.status = status === 'true' ? StatusFilter.ACTIVE : StatusFilter.DEACTIVATED;
	} else {
		delete newQuery.status;
	}

	// Handle sort
	if (isValidString(sort)) {
		const newSort = WORKFLOWS_SORT_MAP[sort as keyof typeof WORKFLOWS_SORT_MAP] ?? 'updatedAt:desc';
		newQuery.sort = sort;
		currentSort.value = newSort;
	} else {
		delete newQuery.sort;
	}

	if (isValidString(showArchived)) {
		newQuery.showArchived = showArchived;
		filters.value.showArchived = showArchived === 'true';
	} else {
		delete newQuery.showArchived;
		filters.value.showArchived = false;
	}

	// Old links use `sharedWithMe=true`. The URL keeps only `ownership`.
	delete newQuery.sharedWithMe;
	const ownershipValue = projectPages.isOverviewSubPage
		? parseResourceOwnership(ownership, sharedWithMe)
		: '';
	filters.value.ownership = ownershipValue;
	if (ownershipValue) {
		newQuery.ownership = ownershipValue;
	} else {
		delete newQuery.ownership;
	}

	// The route changed while the stores loaded. Do not write this query onto the new route.
	if (route.fullPath !== fullPath) return;

	// A replace cancels any pending navigation, e.g. a tab click made while this view loads.
	if (!isEqual(newQuery, route.query)) {
		void router.replace({ query: newQuery });
	}
};

// Misc methods

const addWorkflow = () => {
	uiStore.nodeViewInitialized = false;
	void router.push({
		name: VIEWS.NEW_WORKFLOW,
		query: { projectId: route.params?.projectId, parentFolderId: route.params?.folderId },
	});

	telemetry.track('User clicked add workflow button', {
		source: 'Workflows list',
	});
	trackEmptyCardClick('blank');
};

const trackEmptyCardClick = (option: 'blank' | 'templates' | 'courses') => {
	telemetry.track('User clicked empty page option', {
		option,
	});
};

function isValidProjectId(projectId: string) {
	return projectsStore.availableProjects.some((project) => project.id === projectId);
}

const createAIStarterWorkflows = async (source: 'card' | 'callout') => {
	try {
		const projectId = projectPages.isOverviewSubPage
			? personalProject.value?.id
			: (route.params.projectId as string);
		if (typeof projectId !== 'string') {
			toast.showError(new Error(), i18n.baseText('workflows.ai.starter.collection.error'));
			return;
		}
		const newFolder = await aiStarterTemplatesStore.createStarterWorkflows(
			projectId,
			currentFolderId.value ?? undefined,
		);
		// If we are on the overview page, navigate to the new folder
		if (projectPages.isOverviewSubPage) {
			await router.push({
				name: VIEWS.PROJECTS_FOLDERS,
				params: { projectId, folderId: newFolder.id },
			});
		} else {
			// If we are in a specific folder, just add the new folder to the list
			workflowsAndFolders.value.unshift({
				id: newFolder.id,
				name: newFolder.name,
				resource: 'folder',
				createdAt: newFolder.createdAt,
				updatedAt: newFolder.updatedAt,
				subFolderCount: 0,
				workflowCount: 3,
				parentFolder: newFolder.parentFolder,
			});
		}
		aiStarterTemplatesStore.trackUserCreatedStarterCollection(source);
	} catch (error) {
		toast.showError(error, i18n.baseText('workflows.ai.starter.collection.error'));
		return;
	}
};

const handleCreateReadyToRunWorkflows = async (source: 'card' | 'callout') => {
	try {
		const projectId = projectPages.isOverviewSubPage
			? personalProject.value?.id
			: (route.params.projectId as string);
		if (typeof projectId !== 'string') {
			toast.showError(new Error(), i18n.baseText('workflows.readyToRunWorkflows.error'));
			return;
		}
		const newFolder = await readyToRunWorkflowsStore.createWorkflows(
			projectId,
			currentFolderId.value ?? undefined,
		);
		readyToRunWorkflowsStore.trackCreateWorkflows(source);

		// If we are on the overview page, navigate to the new folder
		if (projectPages.isOverviewSubPage) {
			await router.push({
				name: VIEWS.PROJECTS_FOLDERS,
				params: { projectId, folderId: newFolder.id },
			});
		} else {
			// If we are in a specific folder, just add the new folder to the list
			workflowsAndFolders.value.unshift({
				id: newFolder.id,
				name: newFolder.name,
				resource: 'folder',
				createdAt: newFolder.createdAt,
				updatedAt: newFolder.updatedAt,
				subFolderCount: 0,
				workflowCount: 4,
				parentFolder: newFolder.parentFolder,
			});
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('workflows.readyToRunWorkflows.error'));
		return;
	}
};

const dismissStarterCollectionCallout = () => {
	aiStarterTemplatesStore.dismissCallout();
	aiStarterTemplatesStore.trackUserDismissedCallout();
};

const onShowArchived = async () => {
	filters.value.showArchived = true;
	await onFiltersUpdated();
};

const onClearWontExecuteFilter = async () => {
	filters.value.executionBlockedBy = [];
	telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_CHANGED_WILL_NOT_EXECUTE_FILTER, {
		selected_causes: [],
	});
	await onFiltersUpdated();
};

const handleDismissReadyToRunCallout = () => {
	readyToRunWorkflowsStore.dismissCallout();
	readyToRunWorkflowsStore.trackDismissCallout();
};

const onWorkflowActiveToggle = async (data: { id: string; active: boolean }) => {
	const workflow: WorkflowListItem | undefined = workflowsAndFolders.value.find(
		(w): w is WorkflowListItem => w.id === data.id,
	);
	if (!workflow) return;
	workflow.active = data.active;
	workflow.activeVersionId = data.active ? workflow.versionId : null;
	// The server-derived status outranks activeVersionId on the card and is now
	// stale either way; clearing it falls back to the legacy indicator until a refetch.
	workflow.publicationStatus = undefined;

	// Fetch the updated workflow to get the latest settings
	try {
		const updatedWorkflow = await workflowsListStore.fetchWorkflow(data.id);
		if (updatedWorkflow.settings) {
			workflow.settings = updatedWorkflow.settings;
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('workflows.list.error.fetching.one'));
	}
};

const onWorkflowUnpublished = async (data: { id: string }) => {
	const workflow: WorkflowListItem | undefined = workflowsAndFolders.value.find(
		(w): w is WorkflowListItem => w.id === data.id,
	);
	if (!workflow) return;

	// Update the workflow to reflect unpublished state
	workflow.activeVersionId = null;
	// A stale server-derived status would keep the card indicator lit; clear it too.
	workflow.publicationStatus = undefined;
};

const onWorkflowPublished = async (data: { id: string }) => {
	const workflow: WorkflowListItem | undefined = workflowsAndFolders.value.find(
		(w): w is WorkflowListItem => w.id === data.id,
	);
	if (!workflow) return;

	// Refresh the item so activeVersionId reflects the newly published version.
	// Publication status updates separately via the publication-status push.
	const updated = await workflowsListStore.fetchWorkflow(data.id).catch(() => null);
	if (!updated) return;
	workflow.activeVersionId = updated.activeVersionId ?? null;
};

const getFolderListItem = (folderId: string): FolderListItem | undefined => {
	return workflowsAndFolders.value.find(
		(resource): resource is FolderListItem =>
			resource.resource === 'folder' && resource.id === folderId,
	);
};

const getFolderContent = async (folderId: string) => {
	const folderListItem = getFolderListItem(folderId);
	if (folderListItem) {
		return {
			workflowCount: folderListItem.workflowCount,
			subFolderCount: folderListItem.subFolderCount,
		};
	}
	try {
		// Fetch the folder content from API
		const content = await foldersStore.fetchFolderContent(currentProject.value?.id ?? '', folderId);
		return { workflowCount: content.totalWorkflows, subFolderCount: content.totalSubFolders };
	} catch (error) {
		toast.showMessage({
			title: i18n.baseText('folders.delete.error.message'),
			message: i18n.baseText('folders.not.found.message'),
			type: 'error',
		});
		return { workflowCount: 0, subFolderCount: 0 };
	}
};

/* Drag and drop methods */

const onFolderCardDrop = async (event: MouseEvent) => {
	const { draggedResource, dropTarget } = folderHelpers.handleDrop(event);
	if (!draggedResource || !dropTarget) return;
	await moveResourceOnDrop(draggedResource, dropTarget);
};

const onBreadCrumbsItemDrop = async (item: PathItem) => {
	if (!foldersStore.draggedElement) return;
	await moveResourceOnDrop(
		{
			id: foldersStore.draggedElement.id,
			type: foldersStore.draggedElement.type,
			name: foldersStore.draggedElement.name,
		},
		{
			id: item.id,
			type: 'folder',
			name: item.label,
		},
	);
	folderHelpers.onDragEnd();
};

const moveFolderToProjectRoot = async (id: string, name: string) => {
	if (!foldersStore.draggedElement) return;
	await moveResourceOnDrop(
		{
			id: foldersStore.draggedElement.id,
			type: foldersStore.draggedElement.type,
			name: foldersStore.draggedElement.name,
		},
		{
			id,
			type: 'project',
			name,
		},
	);
	folderHelpers.onDragEnd();
};

/**
 * Perform resource move on drop, also handles toast messages and updating the UI
 * @param draggedResource
 * @param dropTarget
 */
const moveResourceOnDrop = async (draggedResource: DragTarget, dropTarget: DropTarget) => {
	if (draggedResource.type === 'folder') {
		await moveFolder({
			folder: { id: draggedResource.id, name: draggedResource.name },
			newParent: { id: dropTarget.id, name: dropTarget.name, type: dropTarget.type },
			options: { skipFetch: true, skipNavigation: true },
		});
		// Remove the dragged folder from the list
		workflowsAndFolders.value = workflowsAndFolders.value.filter(
			(folder) => folder.id !== draggedResource.id,
		);
		// Increase the count of the target folder
		const targetFolder = getFolderListItem(dropTarget.id);
		if (targetFolder) {
			targetFolder.subFolderCount += 1;
		}
	} else if (draggedResource.type === 'workflow') {
		await onWorkflowMoved({
			workflow: {
				id: draggedResource.id,
				name: draggedResource.name,
				oldParentId: currentFolderId.value ?? '',
			},
			newParent: { id: dropTarget.id, name: dropTarget.name, type: dropTarget.type },
			options: { skipFetch: true },
		});
		// Remove the dragged workflow from the list
		workflowsAndFolders.value = workflowsAndFolders.value.filter(
			(workflow) => workflow.id !== draggedResource.id,
		);
		// Increase the count of the target folder
		const targetFolder = getFolderListItem(dropTarget.id);
		if (targetFolder) {
			targetFolder.workflowCount += 1;
		}
	}
};

// Breadcrumbs methods

// Folder actions

// Main header action handlers
// These render next to the breadcrumbs and are applied to the current folder/project
const onBreadCrumbsAction = async (action: string) => {
	switch (action) {
		case MCP_ACCESS_ACTIONS.ENABLE:
			await toggleMcpAccess(true);
			break;
		case MCP_ACCESS_ACTIONS.DISABLE:
			await toggleMcpAccess(false);
			break;
		case FOLDER_LIST_ITEM_ACTIONS.CREATE:
			if (!currentBreadcrumbsProject.value) return;
			const currentParent = currentFolder.value?.name || currentBreadcrumbsProjectName.value;
			if (!currentParent) return;
			await createFolder({
				id: (route.params.folderId as string) ?? '-1',
				name: currentParent,
				type: currentFolder.value ? 'folder' : 'project',
			});
			break;
		case FOLDER_LIST_ITEM_ACTIONS.CREATE_WORKFLOW:
			addWorkflow();
			break;
		case FOLDER_LIST_ITEM_ACTIONS.DELETE:
			if (!route.params.folderId) return;
			const content = await getFolderContent(route.params.folderId as string);
			await deleteFolder(
				route.params.folderId as string,
				content.workflowCount,
				content.subFolderCount,
			);
			break;
		case FOLDER_LIST_ITEM_ACTIONS.TOGGLE_FAVORITE:
			if (currentFolder.value) {
				await favoritesStore.toggleFavorite(currentFolder.value.id, 'folder');
			} else if (currentBreadcrumbsProject.value) {
				await favoritesStore.toggleFavorite(currentBreadcrumbsProject.value.id, 'project');
			}
			break;
		case FOLDER_LIST_ITEM_ACTIONS.RENAME:
			onNameToggle();
			break;
		case FOLDER_LIST_ITEM_ACTIONS.MOVE:
			if (!currentFolder.value) return;
			uiStore.openMoveToFolderModal(
				'folder',
				{
					id: currentFolder.value?.id,
					name: currentFolder.value?.name,
					parentFolderId: currentFolder.value?.parentFolder,
				},
				workflowListEventBus,
			);
			break;
		default:
			break;
	}
};

function getMcpAccessTarget(scope: McpAccessScope | null = mcpAccessScope.value) {
	if (!scope) return null;

	return scope.type === 'folder' ? { folderId: scope.id } : { projectId: scope.id };
}

function openSettingsFromToast(event?: MouseEvent) {
	if (!(event?.target instanceof HTMLAnchorElement)) return;

	event.preventDefault();
	void router.push(settingsLink.value);
}

function getMCPAccessUpdatedSummary(enabled: boolean, count: number, scopeName: string) {
	return enabled
		? i18n.baseText('resourceActions.mcpAccess.summary.updated.enabled', {
				adjustToNumber: count,
				interpolate: { count: String(count), scopeName },
			})
		: i18n.baseText('resourceActions.mcpAccess.summary.updated.disabled', {
				adjustToNumber: count,
				interpolate: { count: String(count), scopeName },
			});
}

function getMCPAccessUnchangedSummary(enabled: boolean, count: number, scopeName: string) {
	return enabled
		? i18n.baseText('resourceActions.mcpAccess.summary.unchanged.enabled', {
				adjustToNumber: count,
				interpolate: { count: String(count), scopeName },
			})
		: i18n.baseText('resourceActions.mcpAccess.summary.unchanged.disabled', {
				adjustToNumber: count,
				interpolate: { count: String(count), scopeName },
			});
}

function getMCPAccessSkippedSummary(count: number, scopeName: string) {
	return i18n.baseText('resourceActions.mcpAccess.summary.skipped', {
		adjustToNumber: count,
		interpolate: { count: String(count), scopeName },
	});
}

function getMCPAccessOutcomeMessage(
	enabled: boolean,
	response: ToggleWorkflowsMcpAccessResponse,
	scopeName: string,
) {
	const summaries: string[] = [];

	if (response.updatedCount > 0) {
		summaries.push(getMCPAccessUpdatedSummary(enabled, response.updatedCount, scopeName));
	}

	if (response.unchangedCount > 0) {
		summaries.push(getMCPAccessUnchangedSummary(enabled, response.unchangedCount, scopeName));
	}

	if (response.skippedCount > 0) {
		summaries.push(getMCPAccessSkippedSummary(response.skippedCount, scopeName));
	}

	if (summaries.length === 0) {
		return i18n.baseText('resourceActions.mcpAccess.noWorkflows.message', {
			interpolate: { link: settingsLink.value, scopeName },
		});
	}

	return i18n.baseText('resourceActions.mcpAccess.outcome.message', {
		interpolate: { link: settingsLink.value, summary: `${summaries.join('. ')}.` },
	});
}

function showMCPAccessOutcomeToast(
	enabled: boolean,
	response: ToggleWorkflowsMcpAccessResponse,
	scopeName: string,
) {
	const hasUpdated = response.updatedCount > 0;
	const hasSkipped = response.skippedCount > 0;
	const hasUnchanged = response.unchangedCount > 0;
	let title = i18n.baseText('resourceActions.mcpAccess.noWorkflows.title');
	let type: 'info' | 'success' | 'warning' = 'info';

	if (hasSkipped) {
		title = i18n.baseText('resourceActions.mcpAccess.partial.title');
		type = 'warning';
	} else if (hasUpdated) {
		title = enabled
			? i18n.baseText('resourceActions.mcpAccess.success.enabled.title')
			: i18n.baseText('resourceActions.mcpAccess.success.disabled.title');
		type = 'success';
	} else if (hasUnchanged) {
		title = i18n.baseText('resourceActions.mcpAccess.noChanges.title');
	}

	toast.showToast({
		title,
		message: getMCPAccessOutcomeMessage(enabled, response, scopeName),
		onClick: openSettingsFromToast,
		type,
	});
}

function showMCPAccessErrorToast(enabled: boolean, scopeName: string) {
	const title = enabled
		? i18n.baseText('resourceActions.mcpAccess.error.enabled.title')
		: i18n.baseText('resourceActions.mcpAccess.error.disabled.title');
	const message = enabled
		? i18n.baseText('resourceActions.mcpAccess.error.enabled.message', {
				interpolate: {
					link: settingsLink.value,
					scopeName,
				},
			})
		: i18n.baseText('resourceActions.mcpAccess.error.disabled.message', {
				interpolate: {
					link: settingsLink.value,
					scopeName,
				},
			});

	toast.showToast({
		title,
		message,
		onClick: openSettingsFromToast,
		type: 'error',
		duration: 0,
	});
}

function showMCPAccessDisabledToast() {
	toast.showToast({
		title: i18n.baseText('resourceActions.mcpAccess.disabled.title'),
		message: i18n.baseText('resourceActions.mcpAccess.disabled.message', {
			interpolate: { link: settingsLink.value },
		}),
		onClick: openSettingsFromToast,
		type: 'warning',
	});
}

async function toggleMcpAccess(
	enabled: boolean,
	scope: McpAccessScope | null = mcpAccessScope.value,
) {
	if (!mcpEnabled.value) {
		showMCPAccessDisabledToast();
		return;
	}

	if (!scope) return;

	const target = getMcpAccessTarget(scope);
	if (!target) return;

	try {
		const response = await mcpStore.toggleWorkflowsMcpAccess(target, enabled);
		await fetchWorkflows();

		if (response.failedCount > 0) {
			showMCPAccessErrorToast(enabled, scope.name);
			return;
		}

		showMCPAccessOutcomeToast(enabled, response, scope.name);
	} catch {
		showMCPAccessErrorToast(enabled, scope.name);
	}
}

// Folder card action handlers
// These render on each folder card and are applied to the clicked folder
const onFolderCardAction = async (payload: { action: string; folderId: string }) => {
	const clickedFolder = foldersStore.getCachedFolder(payload.folderId);
	if (!clickedFolder) return;
	switch (payload.action) {
		case MCP_ACCESS_ACTIONS.ENABLE:
			await toggleMcpAccess(true, {
				type: 'folder',
				id: clickedFolder.id,
				name: clickedFolder.name,
			});
			break;
		case MCP_ACCESS_ACTIONS.DISABLE:
			await toggleMcpAccess(false, {
				type: 'folder',
				id: clickedFolder.id,
				name: clickedFolder.name,
			});
			break;
		case FOLDER_LIST_ITEM_ACTIONS.CREATE:
			await createFolder(
				{
					id: clickedFolder.id,
					name: clickedFolder.name,
					type: 'folder',
				},
				{ openAfterCreate: true },
			);
			break;
		case FOLDER_LIST_ITEM_ACTIONS.CREATE_WORKFLOW:
			currentFolderId.value = clickedFolder.id;
			void router.push({
				name: VIEWS.NEW_WORKFLOW,
				query: { projectId: route.params?.projectId, parentFolderId: clickedFolder.id },
			});
			break;
		case FOLDER_LIST_ITEM_ACTIONS.DELETE: {
			const content = await getFolderContent(clickedFolder.id);
			await deleteFolder(clickedFolder.id, content.workflowCount, content.subFolderCount);
			break;
		}
		case FOLDER_LIST_ITEM_ACTIONS.RENAME:
			await renameFolder(clickedFolder.id);
			break;
		case FOLDER_LIST_ITEM_ACTIONS.MOVE:
			uiStore.openMoveToFolderModal(
				'folder',
				{
					id: clickedFolder.id,
					name: clickedFolder.name,
					parentFolderId: clickedFolder.parentFolder,
				},
				workflowListEventBus,
			);
			break;
		default:
			break;
	}
};

// Reusable action handlers
// Both action handlers ultimately call these methods once folder to apply action to is determined
const createFolder = async (
	parent: { id: string; name: string; type: 'project' | 'folder' },
	options: { openAfterCreate: boolean } = { openAfterCreate: false },
) => {
	const projectId = currentBreadcrumbsProject.value?.id;
	if (!projectId) return;

	uiStore.openCreateFolderModal(parent.name, async (folderName) => {
		try {
			const newFolder = await foldersStore.createFolder(
				folderName,
				projectId,
				parent.type === 'folder' ? parent.id : undefined,
			);

			const newFolderURL = router.resolve({
				name: VIEWS.PROJECTS_FOLDERS,
				params: { projectId, folderId: newFolder.id },
			}).href;
			toast.showToast({
				title: i18n.baseText('folders.add.success.title'),
				message: i18n.baseText('folders.add.success.message', {
					interpolate: {
						link: newFolderURL,
						folderName: newFolder.name,
					},
				}),
				onClick: (event: MouseEvent | undefined) => {
					if (event?.target instanceof HTMLAnchorElement) {
						event.preventDefault();
						void router.push(newFolderURL);
					}
				},
				type: 'success',
			});
			telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_CREATED_FOLDER, {
				resource_type: 'workflow',
				folder_id: newFolder.id,
			});
			if (options.openAfterCreate) {
				// Navigate to parent folder id option specified by the caller
				await router.push({
					name: VIEWS.PROJECTS_FOLDERS,
					params: { projectId, folderId: parent.id },
				});
			} else {
				// If we are on an empty list, just add the new folder to the list
				if (!workflowsAndFolders.value.length) {
					workflowsAndFolders.value = [
						{
							id: newFolder.id,
							name: newFolder.name,
							resource: 'folder',
							createdAt: newFolder.createdAt,
							updatedAt: newFolder.updatedAt,
							homeProject: currentBreadcrumbsProject.value as ProjectSharingData,
							workflowCount: 0,
							subFolderCount: 0,
						},
					];
					foldersStore.cacheFolders([
						{ id: newFolder.id, name: newFolder.name, parentFolder: currentFolder.value?.id },
					]);
				} else {
					// Else fetch again with same filters & pagination applied
					await fetchWorkflows();
				}
			}
		} catch (error) {
			toast.showError(error, i18n.baseText('folders.create.error.title'));
		}
	});
};

const renameFolder = async (folderId: string) => {
	const folder = foldersStore.getCachedFolder(folderId);
	if (!folder || !currentProject.value) return;
	const promptResponsePromise = message.prompt(
		i18n.baseText('folders.rename.message', { interpolate: { folderName: folder.name } }),
		{
			confirmButtonText: i18n.baseText('generic.rename'),
			cancelButtonText: i18n.baseText('generic.cancel'),
			inputValue: folder.name,
			customClass: 'rename-folder-modal',
			inputValidator: folderHelpers.validateFolderName,
		},
	);
	const promptResponse = await promptResponsePromise;
	if (promptResponse.action === MODAL_CONFIRM) {
		const newFolderName = promptResponse.value;
		try {
			await foldersStore.renameFolder(currentProject.value?.id, folderId, newFolderName);
			foldersStore.breadcrumbsCache[folderId].name = newFolderName;
			toast.showMessage({
				title: i18n.baseText('folders.rename.success.message', {
					interpolate: { folderName: newFolderName },
				}),
				type: 'success',
			});
			await fetchWorkflows();
			telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_RENAMED_FOLDER, {
				resource_type: 'workflow',
				folder_id: folderId,
			});
		} catch (error) {
			toast.showError(error, i18n.baseText('folders.rename.error.title'));
		}
	}
};

const createFolderInCurrent = async () => {
	// Show the community plus enrollment modal if the user is self-hosted, and hasn't enabled folders
	if (showRegisteredCommunityCTA.value) {
		uiStore.openModalWithData({
			name: COMMUNITY_PLUS_ENROLLMENT_MODAL,
			data: { customHeading: i18n.baseText('folders.registeredCommunity.cta.heading') },
		});
		return;
	}
	if (!currentBreadcrumbsProject.value) return;
	const currentParent = currentFolder.value?.name || currentBreadcrumbsProjectName.value;
	if (!currentParent) return;
	await createFolder({
		id: (route.params.folderId as string) ?? '-1',
		name: currentParent,
		type: currentFolder.value ? 'folder' : 'project',
	});
};

const deleteFolder = async (folderId: string, workflowCount: number, subFolderCount: number) => {
	if (subFolderCount || workflowCount) {
		uiStore.openDeleteFolderModal(folderId, workflowListEventBus, {
			workflowCount,
			subFolderCount,
		});
	} else {
		await foldersStore.deleteFolder(route.params.projectId as string, folderId);
		toast.showMessage({
			title: i18n.baseText('folders.delete.success.message'),
			type: 'success',
		});
		await onFolderDeleted({ folderId, workflowCount, folderCount: subFolderCount });
	}
};

const moveFolder = async (payload: WorkflowListEventMap['folder-moved']) => {
	if (!route.params.projectId) return;

	loading.value = true;
	try {
		if (!payload.options?.skipApiCall) {
			await foldersStore.moveFolder(
				route.params.projectId as string,
				payload.folder.id,
				payload.newParent.type === 'folder' ? payload.newParent.id : '0',
			);
		}
		const isCurrentFolder = currentFolderId.value === payload.folder.id;

		const newFolderURL = router.resolve({
			name: VIEWS.PROJECTS_FOLDERS,
			params: {
				projectId: route.params.projectId,
				folderId: payload.newParent.type === 'folder' ? payload.newParent.id : undefined,
			},
		}).href;
		if (isCurrentFolder && !payload.options?.skipNavigation) {
			// If we just moved the current folder, automatically navigate to the new folder
			void router.push(newFolderURL);
			toast.showMessage({
				title: i18n.baseText('folders.move.success.title'),
				message: i18n.baseText('folders.move.success.messageNoAccess', {
					interpolate: { folderName: payload.folder.name, newFolderName: payload.newParent.name },
				}),
				type: 'success',
			});
		} else {
			// Else show success message and update the list
			toast.showToast({
				title: i18n.baseText('folders.move.success.title'),
				message: i18n.baseText('folders.move.success.message', {
					interpolate: {
						folderName: payload.folder.name,
						newFolderName: payload.newParent.name,
					},
				}),
				onClick: (event: MouseEvent | undefined) => {
					if (event?.target instanceof HTMLAnchorElement) {
						event.preventDefault();
						void router.push(newFolderURL);
					}
				},
				type: 'success',
			});
			if (!payload.options?.skipFetch) {
				await fetchWorkflows();
			}
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('folders.move.error.title'));
	} finally {
		loading.value = false;
	}
};

const onFolderTransferred = async (payload: WorkflowListEventMap['folder-transferred']) => {
	loading.value = true;
	try {
		const isCurrentFolder = currentFolderId.value === payload.source.folder.id;
		const newFolderURL = router.resolve({
			name: VIEWS.PROJECTS_FOLDERS,
			params: {
				projectId: payload.destination.canAccess
					? payload.destination.projectId
					: payload.source.projectId,
				folderId: payload.destination.canAccess ? payload.source.folder.id : undefined,
			},
		}).href;

		if (isCurrentFolder) {
			if (payload.destination.canAccess) {
				// If we just moved the current folder and can access the destination navigate there
				void router.push(newFolderURL);
			} else {
				// Otherwise navigate to the workflows page of the source project
				void router.push({
					name: VIEWS.PROJECTS_WORKFLOWS,
					params: {
						projectId: payload.source.projectId,
					},
				});
			}
		} else {
			await refreshWorkflows();

			if (payload.destination.canAccess) {
				toast.showToast({
					title: i18n.baseText('folders.move.success.title'),
					message: i18n.baseText('folders.move.success.message', {
						interpolate: {
							folderName: payload.source.folder.name,
							newFolderName: payload.destination.parentFolder.name,
						},
					}),
					onClick: (event: MouseEvent | undefined) => {
						if (event?.target instanceof HTMLAnchorElement) {
							event.preventDefault();
							void router.push(newFolderURL);
						}
					},
					type: 'success',
				});
			} else {
				toast.showToast({
					title: i18n.baseText('folders.move.success.title'),
					message: i18n.baseText('folders.move.success.messageNoAccess', {
						interpolate: {
							folderName: payload.source.folder.name,
							newFolderName: payload.destination.parentFolder.name,
						},
					}),
					type: 'success',
				});
			}
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('folders.move.error.title'));
	} finally {
		loading.value = false;
	}
};

const moveWorkflowToFolder = async (payload: {
	id: string;
	name: string;
	parentFolderId?: string;
	sharedWithProjects?: ProjectSharingData[];
	homeProjectId?: string;
}) => {
	if (showRegisteredCommunityCTA.value) {
		uiStore.openModalWithData({
			name: COMMUNITY_PLUS_ENROLLMENT_MODAL,
			data: { customHeading: i18n.baseText('folders.registeredCommunity.cta.heading') },
		});
		return;
	}
	uiStore.openMoveToFolderModal(
		'workflow',
		{
			id: payload.id,
			name: payload.name,
			parentFolderId: payload.parentFolderId,
			sharedWithProjects: payload.sharedWithProjects,
			homeProjectId: payload.homeProjectId,
		},
		workflowListEventBus,
	);
};

const onWorkflowTransferred = async (payload: WorkflowListEventMap['workflow-transferred']) => {
	loading.value = true;
	try {
		await refreshWorkflows();

		if (payload.destination.canAccess) {
			toast.showToast({
				title: i18n.baseText('folders.move.workflow.success.title'),
				message: i18n.baseText('folders.move.workflow.success.message', {
					interpolate: {
						workflowName: payload.source.workflow.name,
						newFolderName: payload.destination.parentFolder.name,
					},
				}),
				onClick: (event: MouseEvent | undefined) => {
					if (event?.target instanceof HTMLAnchorElement) {
						event.preventDefault();
						void router.push({
							name: VIEWS.PROJECTS_FOLDERS,
							params: {
								projectId: payload.destination.projectId,
								folderId: payload.destination.parentFolder.id,
							},
						});
					}
				},
				type: 'success',
			});
		} else {
			toast.showToast({
				title: i18n.baseText('folders.move.workflow.success.title'),
				message: i18n.baseText('folders.move.workflow.success.messageNoAccess', {
					interpolate: {
						workflowName: payload.source.workflow.name,
						newFolderName: payload.destination.parentFolder.name,
					},
				}),
				type: 'success',
			});
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('folders.move.workflow.error.title'));
	} finally {
		loading.value = false;
	}
};

const onWorkflowMoved = async (payload: WorkflowListEventMap['workflow-moved']) => {
	if (!route.params.projectId) return;

	loading.value = true;
	try {
		const newFolderURL = router.resolve({
			name: VIEWS.PROJECTS_FOLDERS,
			params: {
				projectId: route.params.projectId,
				folderId: payload.newParent.type === 'folder' ? payload.newParent.id : undefined,
			},
		}).href;
		if (!payload.options?.skipApiCall) {
			const workflowResource = workflowsAndFolders.value.find(
				(resource): resource is WorkflowListItem => resource.id === payload.workflow.id,
			);
			await workflowsStore.updateWorkflow(payload.workflow.id, {
				parentFolderId: payload.newParent.type === 'folder' ? payload.newParent.id : '0',
				versionId: workflowResource?.versionId,
			});
		}
		if (!payload.options?.skipFetch) {
			await fetchWorkflows();
		}
		toast.showToast({
			title: i18n.baseText('folders.move.workflow.success.title'),
			message: i18n.baseText('folders.move.workflow.success.message', {
				interpolate: {
					workflowName: payload.workflow.name,
					newFolderName: payload.newParent.name,
				},
			}),
			onClick: (event: MouseEvent | undefined) => {
				if (event?.target instanceof HTMLAnchorElement) {
					event.preventDefault();
					void router.push(newFolderURL);
				}
			},
			type: 'success',
		});
		telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_MOVED_CONTENT, {
			resource_type: 'workflow',
			workflow_id: payload.workflow.id,
			source_folder_id: payload.workflow.oldParentId,
			destination_folder_id: payload.newParent.id,
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('folders.move.workflow.error.title'));
	} finally {
		loading.value = false;
	}
};

const onCreateWorkflowClick = () => {
	void router.push({
		name: VIEWS.NEW_WORKFLOW,
		query: {
			projectId: currentProject.value?.id,
			parentFolderId: route.params.folderId as string,
		},
	});
};

const renameInput = useTemplateRef('renameInput');
function onNameToggle() {
	renameInput.value?.focusRename();
}

const onNameSubmit = async (name: string) => {
	if (!currentFolder.value || !currentProject.value) return;

	const newName = name.trim();
	if (!newName) {
		toast.showMessage({
			title: i18n.baseText('renameAction.emptyName.title'),
			message: i18n.baseText('renameAction.emptyName.message'),
			type: 'error',
		});

		return;
	}

	if (newName === currentFolder.value.name) {
		renameInput.value?.cancelRename();
		return;
	}

	const validationResult = folderHelpers.validateFolderName(newName);
	if (typeof validationResult === 'string') {
		toast.showMessage({
			title: i18n.baseText('renameAction.invalidName.title'),
			message: validationResult,
			type: 'error',
		});
		renameInput.value?.cancelRename();
		return;
	} else {
		try {
			await foldersStore.renameFolder(currentProject.value?.id, currentFolder.value.id, newName);
			foldersStore.breadcrumbsCache[currentFolder.value.id].name = newName;
			toast.showMessage({
				title: i18n.baseText('folders.rename.success.message', {
					interpolate: { folderName: newName },
				}),
				type: 'success',
			});
			telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_RENAMED_FOLDER, {
				resource_type: 'workflow',
				folder_id: currentFolder.value.id,
			});
		} catch (error) {
			toast.showError(error, i18n.baseText('folders.rename.error.title'));
			renameInput.value?.cancelRename();
		}
	}
};
</script>

<template>
	<div
		v-if="trialIntroModalStore.shouldSuppressTrialBackground"
		data-test-id="trial-intro-background-placeholder"
	/>
	<ResourcesListLoadingState
		v-else-if="deferChromeForOnboarding"
		data-test-id="workflows-onboarding-loading"
	/>
	<EmptyStateLayout v-else-if="shouldUseSimplifiedLayout" @click:add="addWorkflow" />

	<ResourcesListLayout
		v-else
		ref="resourcesListLayout"
		:sort-options="RESOURCE_LIST_SORT_OPTIONS"
		v-model:filters="filters"
		resource-key="workflows"
		type="list-paginated"
		:resources="workflowListResources"
		:type-props="{ itemSize: 80 }"
		:list-columns="listColumns"
		:shareable="isShareable"
		:scope-keys="showScopeMenu ? ['ownership', 'homeProject'] : []"
		:initialize="initialize"
		:disabled="readOnlyEnv || !projectPermissions.workflow.create"
		:loading="false"
		:resources-refreshing="loading"
		:resources-loading-more="batches.isLoadingMore.value"
		:resources-load-more-failed="batches.loadMoreFailed.value"
		:custom-page-size="DEFAULT_WORKFLOW_PAGE_SIZE"
		:total-items="workflowsListStore.totalWorkflowCount + agentItems.length"
		:dont-perform-sorting-and-filtering="true"
		:has-empty-state="foldersStore.totalWorkflowCount === 0 && !currentFolderId"
		:filters-explained-by-callout="wontExecuteCalloutFilters"
		@click:add="addWorkflow"
		@update:search="onSearchUpdated"
		@update:filters="onFiltersUpdated"
		@update:pagination-and-sort="setPaginationAndSort"
		@load-more="loadMoreWorkflows"
		@mouseleave="folderHelpers.resetDropTarget"
	>
		<template #header>
			<ProjectHeader
				:has-active-callouts="hasActiveCallouts"
				:menu-items="projectHeaderMenuItems"
				@create-folder="createFolderInCurrent"
				@menu-select="onBreadCrumbsAction"
			>
				<template
					v-if="showMainBreadcrumbs && currentFolder && currentBreadcrumbsProject"
					#page="{ page }"
				>
					<FolderHeaderPath
						ref="renameInput"
						:page-label="i18n.baseText('projects.tabs.automations')"
						:page-to="page?.to ?? projectRootRoute"
						:project="{
							id: currentBreadcrumbsProject.id,
							name: currentBreadcrumbsProjectName ?? '',
						}"
						:current-folder="currentFolder"
						:folder-to="folderRoute"
						:read-only="readOnlyEnv || !hasPermissionToUpdateFolders"
						@rename="onNameSubmit"
						@folder-drop="onBreadCrumbsItemDrop({ id: $event.id, label: $event.name })"
						@project-drop="moveFolderToProjectRoot($event.id, $event.name)"
					/>
				</template>
				<InsightsSummary
					v-if="showInsights"
					:loading="insightsStore.weeklySummary.isLoading"
					:summary="insightsStore.weeklySummary.state"
					time-range="week"
				/>
			</ProjectHeader>
		</template>
		<template #callout>
			<WontExecuteCallout
				v-if="showWontExecuteCallout"
				:count="workflowsListStore.totalWorkflowCount"
				:causes="filters.executionBlockedBy"
				:cause-counts="executionBlockedCounts"
				:class="$style['easy-ai-workflow-callout']"
				@clear="onClearWontExecuteFilter"
			/>
			<N8nCallout
				v-if="showAIStarterCollectionCallout"
				theme="secondary"
				icon="gift"
				:class="$style['easy-ai-workflow-callout']"
			>
				{{ i18n.baseText('workflows.ai.starter.collection.callout') }}
				<template #trailingContent>
					<div :class="$style['callout-trailing-content']">
						<N8nButton
							variant="outline"
							data-test-id="easy-ai-button"
							size="small"
							@click="createAIStarterWorkflows('callout')"
						>
							{{ i18n.baseText('generic.startNow') }}
						</N8nButton>
						<N8nIcon
							size="small"
							icon="x"
							:title="i18n.baseText('generic.dismiss')"
							class="clickable"
							@click="dismissStarterCollectionCallout"
						/>
					</div>
				</template>
			</N8nCallout>
			<SuggestedWorkflows v-else-if="showPersonalizedTemplates">
				<SuggestedWorkflowCard
					v-for="workflow in personalizedTemplatesStore.suggestedWorkflows"
					:key="workflow.id"
					data-test-id="resource-list-item-suggested-workflow"
					:data="{
						id: workflow.id,
						name: workflow.name,
					}"
				/>
			</SuggestedWorkflows>
			<N8nCallout
				v-if="showReadyToRunWorkflowsCallout"
				theme="secondary"
				icon="bolt-filled"
				:class="$style['easy-ai-workflow-callout']"
			>
				{{ readyToRunWorkflowsStore.getCalloutText() }}
				<template #trailingContent>
					<div :class="$style['callout-trailing-content']">
						<N8nButton
							variant="outline"
							data-test-id="easy-ai-button"
							size="small"
							@click="handleCreateReadyToRunWorkflows('callout')"
						>
							{{ i18n.baseText('generic.startNow') }}
						</N8nButton>
						<N8nIcon
							size="small"
							icon="x"
							:title="i18n.baseText('generic.dismiss')"
							class="clickable"
							@click="handleDismissReadyToRunCallout"
						/>
					</div>
				</template>
			</N8nCallout>
		</template>
		<template #item="{ item: data, index }">
			<Draggable
				v-if="(data as FolderResource | WorkflowResource).resourceType === 'folder'"
				:key="`folder-${index}`"
				:disabled="!isDragNDropEnabled"
				type="move"
				target-data-key="folder"
				@dragstart="folderHelpers.onDragStart"
				@dragend="folderHelpers.onDragEnd"
			>
				<template #preview>
					<N8nCard>
						<N8nText tag="h2" bold>
							{{ (data as FolderResource).name }}
						</N8nText>
					</N8nCard>
				</template>
				<FolderCard
					:data="data as FolderResource"
					:actions="folderCardActions"
					:read-only="
						readOnlyEnv || (!hasPermissionToDeleteFolders && !hasPermissionToCreateFolders)
					"
					:personal-project="personalProject"
					:data-resourceid="(data as FolderResource).id"
					:data-resourcename="(data as FolderResource).name"
					:class="{
						[$style['drag-active']]: isDragging,
						[$style.dragging]:
							foldersStore.draggedElement?.type === 'folder' &&
							foldersStore.draggedElement?.id === (data as FolderResource).id,
						[$style['drop-active']]:
							foldersStore.activeDropTarget?.id === (data as FolderResource).id,
					}"
					:show-ownership-badge="showCardsBadge"
					:show-mcp-access-actions="showMcpAccessActions"
					data-target="folder"
					data-droppable
					@action="onFolderCardAction"
					@mouseenter="folderHelpers.onDragEnter"
					@mouseup="onFolderCardDrop"
				/>
			</Draggable>
			<AgentCard
				v-else-if="(data as Resource).resourceType === 'agent'"
				:key="`agent-${index}`"
				:agent="data as AgentListRowResource"
				:project-id="(data as AgentListRowResource).projectId"
				:show-folder-path="Boolean(filters.search)"
				:show-ownership-badge="showCardsBadge"
				data-test-id="resources-list-item-agent"
				@select="onSelectAgent(data as AgentListRowResource)"
				@published="fetchWorkflows"
				@unpublished="fetchWorkflows"
				@deleted="fetchWorkflows"
				@archived="fetchWorkflows"
				@unarchived="fetchWorkflows"
				@duplicate="fetchWorkflows"
				@move="openAgentMove(data as AgentListRowResource)"
			/>
			<Draggable
				v-else
				:key="`workflow-${index}`"
				:disabled="!isDragNDropEnabled"
				type="move"
				target-data-key="workflow"
				@dragstart="folderHelpers.onDragStart"
				@dragend="folderHelpers.onDragEnd"
			>
				<template #preview>
					<N8nCard>
						<N8nText tag="h2" bold>
							{{ (data as WorkflowResource).name }}
						</N8nText>
					</N8nCard>
				</template>
				<!-- Experiment cleanup (P-GROX-1813 unpublished workflows reminder): remove the wrapper -->
				<UnpublishedWorkflowsReminderCardHighlight
					:workflow="data as WorkflowResource"
					:read-only="readOnlyEnv"
				>
					<WorkflowCard
						data-test-id="resources-list-item-workflow"
						data-target="workflow"
						:class="{
							[$style['drag-active']]: isDragging,
							[$style.dragging]:
								foldersStore.draggedElement?.type === 'workflow' &&
								foldersStore.draggedElement?.id === (data as WorkflowResource).id,
						}"
						:data="data as WorkflowResource"
						:workflow-list-event-bus="workflowListEventBus"
						:read-only="readOnlyEnv"
						:data-resourceid="(data as WorkflowResource).id"
						:data-resourcename="(data as WorkflowResource).name"
						:show-ownership-badge="showCardsBadge"
						:are-folders-enabled="settingsStore.isFoldersFeatureEnabled"
						:is-mcp-enabled="mcpEnabled"
						:is-mcp-module-active="mcpModuleActive"
						:can-manage-instance-mcp="canManageInstanceMcp"
						:is-workflow-card-mcp-toggle-enabled="isWorkflowCardMcpToggleEnabled"
						@click:tag="onClickTag"
						@workflow:deleted="refreshWorkflows"
						@workflow:archived="refreshWorkflows"
						@workflow:unarchived="refreshWorkflows"
						@workflow:moved="fetchWorkflows"
						@workflow:duplicated="fetchWorkflows"
						@workflow:unpublished="onWorkflowUnpublished"
						@workflow:published="onWorkflowPublished"
						@workflow:active-toggle="onWorkflowActiveToggle"
						@action:move-to-folder="moveWorkflowToFolder"
						@mouseenter="isDragging ? folderHelpers.resetDropTarget() : {}"
					/>
				</UnpublishedWorkflowsReminderCardHighlight>
				<!-- EOF Experiment cleanup -->
			</Draggable>
		</template>
		<template #empty>
			<EmptySharedSectionActionBox
				v-if="projectPages.isSharedSubPage && personalProject"
				resource-type="workflows"
			/>
			<div v-else>
				<ResourcesListEmptyState
					resource-key="workflows"
					:button-disabled="readOnlyEnv || !projectPermissions.workflow.create"
					:disabled-tooltip-text="
						readOnlyEnv ? i18n.baseText('readOnlyEnv.cantAdd.workflow') : undefined
					"
					:secondary-button-text="
						showEmptyStateAgentButton ? i18n.baseText('projects.header.create.agent') : undefined
					"
					secondary-button-icon="robot"
					@click:button="addWorkflow"
					@click:secondary-button="onEmptyStateCreateAgent"
				/>
				<TemplateRecommendationV3 v-if="showTemplateRecommendationV3" />
				<TemplateRecommendationV2 v-else-if="showTemplateRecommendationV2" />
			</div>
		</template>
		<template #filters="{ setKeyValue }">
			<div class="mb-s">
				<N8nInputLabel
					:label="i18n.baseText('workflows.filters.tags')"
					:bold="false"
					size="small"
					color="text-base"
					class="mb-3xs"
				/>
				<WorkflowTagsDropdown
					:placeholder="i18n.baseText('workflowOpen.filterWorkflows')"
					:model-value="filters.tags"
					:create-enabled="false"
					@update:model-value="setKeyValue('tags', $event)"
				/>
			</div>
			<div class="mb-s">
				<N8nInputLabel
					:label="i18n.baseText('workflows.filters.status')"
					:bold="false"
					size="small"
					color="text-base"
					class="mb-3xs"
				/>
				<N8nSelect
					data-test-id="status-dropdown"
					:model-value="filters.status"
					@update:model-value="setKeyValue('status', $event)"
				>
					<N8nOption
						v-for="option in statusFilterOptions"
						:key="option.label"
						:label="option.label"
						:value="option.value"
						data-test-id="status"
					>
					</N8nOption>
				</N8nSelect>
			</div>
			<div class="mb-s">
				<N8nCheckbox
					:label="i18n.baseText('workflows.filters.showArchived')"
					:model-value="filters.showArchived || false"
					data-test-id="show-archived-checkbox"
					@update:model-value="setKeyValue('showArchived', $event)"
				/>
			</div>
			<div v-if="typeAvailabilityPoliciesStore.isEnabled" class="mb-s">
				<WontExecuteFilter
					:model-value="filters.executionBlockedBy"
					@update:model-value="setKeyValue('executionBlockedBy', $event)"
				/>
			</div>
		</template>
		<template #scope>
			<ResourceScopeMenu
				v-if="showScopeMenu"
				:ownership="filters.ownership"
				:home-project="filters.homeProject"
				@update="onScopeChange"
			/>
		</template>
		<template #postamble>
			<!-- Empty states for shared section and folders -->
			<div
				v-if="workflowsAndFolders.length === 0 && !hasFilters"
				:class="$style['empty-folder-container']"
				data-test-id="empty-folder-container"
			>
				<N8nInfoTip v-if="showArchivedOnlyHint" :bold="false">
					{{ i18n.baseText('workflows.archivedOnly.hint') }}
					<N8nLink size="small" data-test-id="show-archived-link" @click="onShowArchived">
						{{ i18n.baseText('workflows.archivedOnly.hint.link') }}
					</N8nLink>
				</N8nInfoTip>
				<EmptySharedSectionActionBox
					v-if="projectPages.isSharedSubPage && personalProject"
					resource-type="workflows"
				/>
				<N8nEmptyState
					v-else-if="currentFolder"
					data-test-id="empty-folder-action-box"
					:heading="
						i18n.baseText('folders.empty.actionbox.title', {
							interpolate: { folderName: currentFolder.name },
						})
					"
					:button-text="i18n.baseText('generic.create.workflow')"
					button-type="secondary"
					:button-disabled="readOnlyEnv || !projectPermissions.workflow.create"
					@click:button="onCreateWorkflowClick"
				>
					<template #disabledButtonTooltip>
						{{
							readOnlyEnv
								? i18n.baseText('readOnlyEnv.cantAdd.workflow')
								: i18n.baseText('generic.missing.permissions')
						}}
					</template></N8nEmptyState
				>
				<ResourcesListEmptyState
					v-else-if="showArchivedOnlyHint"
					resource-key="workflows"
					:button-disabled="readOnlyEnv || !projectPermissions.workflow.create"
					:disabled-tooltip-text="
						readOnlyEnv ? i18n.baseText('readOnlyEnv.cantAdd.workflow') : undefined
					"
					@click:button="addWorkflow"
				/>
			</div>
		</template>
	</ResourcesListLayout>
	<AgentFolderDialog
		v-if="settingsStore.isAgentsEnabled"
		:project-id="agentFolderProjectId"
		:action="agentFolderAction"
		move-target-type="workflow"
		@close="agentFolderAction = null"
		@saved="fetchWorkflows"
	/>
</template>

<style lang="scss" module>
.easy-ai-workflow-callout {
	// Make the callout padding in line with workflow cards
	margin-top: var(--spacing--xs);
	padding-left: var(--spacing--sm);
	padding-right: var(--spacing--md);

	.callout-trailing-content {
		display: flex;
		align-items: center;
		gap: var(--spacing--md);
	}
}

.empty-folder-container {
	button {
		margin-top: var(--spacing--2xs);
	}
}

.drag-active *,
.drag-active :global(.action-dropdown-container) {
	cursor: grabbing !important;
}

.dragging {
	transition: opacity 0.3s ease;
	opacity: 0.3;
	border-style: dashed;
	pointer-events: none;
}

.drop-active {
	:global(.card) {
		border-color: var(--color--secondary);
		background-color: var(--callout--color--background--secondary);
	}
}
</style>
