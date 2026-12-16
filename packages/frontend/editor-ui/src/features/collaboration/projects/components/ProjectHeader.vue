<script setup lang="ts">
import { computed, defineAsyncComponent, inject, ref, useSlots } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useElementSize, useResizeObserver } from '@vueuse/core';
import type { TabOptions, UserAction } from '@n8n/design-system';
import type { SlotProjectHeaderMainButton, SlotProjectHeaderProps } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { ProjectTypes } from '../projects.types';
import { useProjectsStore } from '../projects.store';
import { canConfigureSelfHealing, hasProjectSettings } from '../projects.utils';
import ProjectTabs from './ProjectTabs.vue';
import { useAppNavigation } from '@/app/components/appNavigation/useAppNavigation';
import {
	ResourceListSearchTargetKey,
	ResourceListToolbarTargetKey,
} from '@/app/components/layouts/resourceListToolbar';
import ProjectIcon from './ProjectIcon.vue';
import { getResourcePermissions } from '@n8n/permissions';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import ProjectCreateResource from './ProjectCreateResource.vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { truncateTextToFitWidth } from '@/app/utils/formatters/textFormatter';
import { type IconName } from '@n8n/design-system';
import type { IUser } from 'n8n-workflow';
import { type IconOrEmoji, isIconOrEmoji } from '@n8n/design-system';
import { useUIStore } from '@/app/stores/ui.store';
import { PROJECT_DATA_TABLES } from '@/features/core/dataTable/constants';
import { SELF_HEALING_CONFIGURATION_VIEW } from '@n8n/frontend-constants/self-healing';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import ReadyToRunButton from '@/features/workflows/readyToRun/components/ReadyToRunButton.vue';
import { loadPromotionPreviewBadges } from '@n8n/frontend-module-promotions';

import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nIconButton,
	N8nPreviewBadge,
	N8nText,
	N8nTooltip,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { VARIABLE_MODAL_KEY } from '@/features/settings/environments.ee/environments.constants';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useCreateAgent } from '@/features/agents/composables/useCreateAgent';
import { PROJECT_AGENTS } from '@/features/agents/constants';
import { useUsersStore } from '@n8n/stores/users.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useCreateApp } from '@n8n/frontend-module-apps';
import { useOpenCreateMcpServerDialog } from '@n8n/frontend-module-mcp-servers';
import { customMcpServersEnabled } from '@/experiments/customMcpServers/customMcpServersEnabled';

// Lazy, so the badges and their preview code stay out of the boot chunk.
const PromotionPreviewBadges = defineAsyncComponent(loadPromotionPreviewBadges);

// A list page puts its search, sort and filters at the end of the tab row
const setListToolbarTarget = inject(ResourceListToolbarTargetKey, undefined);
const setListSearchTarget = inject(ResourceListSearchTargetKey, undefined);
const onListSearchTargetRef = (element: unknown) => {
	setListSearchTarget?.(element instanceof HTMLElement ? element : null);
};
const onListToolbarTargetRef = (element: unknown) => {
	setListToolbarTarget?.(element instanceof HTMLElement ? element : null);
};

const route = useRoute();
const router = useRouter();
const i18n = useI18n();
const projectsStore = useProjectsStore();
const sourceControlStore = useSourceControlStore();
const settingsStore = useSettingsStore();
const uiStore = useUIStore();
const telemetry = useTelemetry();
const { createAgent } = useCreateAgent();
const { createApp } = useCreateApp();
const openCreateMcpServerDialog = useOpenCreateMcpServerDialog();
const usersStore = useUsersStore();
const favoritesStore = useFavoritesStore();

const currentProjectId = computed(() => projectsStore.currentProject?.id);

const isTeamProject = computed(() => projectsStore.currentProject?.type === ProjectTypes.Team);

const isProjectFavorited = computed(() =>
	currentProjectId.value ? favoritesStore.isFavorite(currentProjectId.value, 'project') : false,
);

async function onToggleProjectFavorite() {
	if (!currentProjectId.value) return;
	await favoritesStore.toggleFavorite(currentProjectId.value, 'project');
}

const projectPages = useProjectPages();

const props = defineProps<
	SlotProjectHeaderProps & {
		disableAgentCreation?: boolean;
		hideFolderCreation?: boolean;
		/** Hide the create button, for a page that does not create resources, such as executions */
		hideCreateButton?: boolean;
		/** Actions of the open page, such as MCP access or the open folder. They show in the "…" menu, after the project actions. */
		menuItems?: Array<DropdownMenuItemProps<string>>;
	}
>();

const emit = defineEmits<{
	createFolder: [];
	/** The user selected one of `menuItems`. */
	menuSelect: [id: string];
}>();

const headerIcon = computed((): IconOrEmoji => {
	if (projectsStore.currentProject?.type === ProjectTypes.Personal) {
		return { type: 'icon', value: 'user' };
	} else if (projectsStore.currentProject?.name) {
		return isIconOrEmoji(projectsStore.currentProject.icon)
			? projectsStore.currentProject.icon
			: { type: 'icon', value: 'layers' };
	} else {
		return { type: 'icon', value: 'house' };
	}
});

// On a project route, wait for that project to load instead of falling back to the personal
// project or a stale project from the previous route.
const homeProject = computed(() => {
	const routeProjectId =
		typeof route?.params?.projectId === 'string' ? route.params.projectId : undefined;
	if (routeProjectId) {
		return projectsStore.currentProject?.id === routeProjectId
			? projectsStore.currentProject
			: null;
	}
	return projectsStore.currentProject ?? projectsStore.personalProject;
});

const { canCreate: canCreateAgent } = useAgentPermissions(() => homeProject.value?.id);

const isPersonalProject = computed(() => {
	return homeProject.value?.type === ProjectTypes.Personal;
});

const projectName = computed(() => {
	if (!projectsStore.currentProject) {
		if (projectPages.isSharedSubPage) {
			return i18n.baseText('projects.header.shared.title');
		} else if (projectPages.isOverviewSubPage) {
			return i18n.baseText('projects.menu.overview');
		} else if (isPersonalProject.value) {
			return i18n.baseText('projects.menu.personal');
		}
		return null;
	} else if (projectsStore.currentProject.type === ProjectTypes.Personal) {
		return i18n.baseText('projects.menu.personal');
	} else {
		return projectsStore.currentProject.name;
	}
});

const projectVariablePermissions = computed(
	() => getResourcePermissions(projectsStore.currentProject?.scopes).projectVariable,
);
const globalVariablesPermissions = computed(
	() => getResourcePermissions(usersStore.currentUser?.globalScopes).variable,
);

// Without team projects and without folders, the sidebar has no Personal row: Home is the
// personal project. The same rule as the sidebar, so Home leads to the personal settings.
const isHomeThePersonalProject = computed(
	() =>
		projectPages.isOverviewSubPage &&
		!projectPages.isSharedSubPage &&
		!projectsStore.isTeamProjectFeatureEnabled &&
		!settingsStore.isFoldersFeatureEnabled,
);

// The project that "Project settings" opens. Any one section's scope opens the page. A personal
// project has only the self-healing section.
const settingsProjectId = computed<string | undefined>(() => {
	const projectId = route?.params?.projectId;
	if (typeof projectId === 'string' && projectId) {
		return hasProjectSettings(projectsStore.currentProject) ? projectId : undefined;
	}
	const personal = projectsStore.personalProject;
	return isHomeThePersonalProject.value && personal && hasProjectSettings(personal)
		? personal.id
		: undefined;
});
const showSettings = computed(() => settingsProjectId.value !== undefined);

const showFolders = computed(() => {
	return (
		settingsStore.isFoldersFeatureEnabled &&
		[VIEWS.PROJECTS_WORKFLOWS, VIEWS.PROJECTS_FOLDERS, PROJECT_AGENTS].includes(String(route.name))
	);
});

const pageType = computed(() => {
	if (projectPages.isSharedSubPage) {
		return 'shared';
	} else if (projectPages.isOverviewSubPage) {
		return 'overview';
	} else {
		return 'project';
	}
});

// The current page, for a view that continues the title path, such as a list in a folder.
const navigation = useAppNavigation();
const currentPage = computed(() => navigation.currentLocation.value?.page);

// The sidebar lists only the projects. The pages of Overview, of a project and of the shared
// items show as tabs under the title. Inside a folder the title path leads back, so the tabs go.
const isInFolder = computed(() => {
	const folderId = route.params?.folderId;
	return typeof folderId === 'string' && folderId !== '';
});
const showTabs = computed(
	() =>
		!isInFolder.value &&
		(pageType.value === 'shared' ||
			pageType.value === 'overview' ||
			(pageType.value === 'project' && !!projectsStore.currentProject)),
);
const slots = useSlots();
// A view can continue the path after the project name, such as a list that shows the open
// folder. `slots` is not reactive in production builds, so this is a function that each
// render calls again, not a computed value that would keep the first answer.
const isPagePathShown = () => pageType.value !== 'shared' && !!projectName.value && !!slots.page;

type ProjectHeaderTab = TabOptions<string> & { hasPreviewBadge?: boolean };

const customProjectTabs = computed((): ProjectHeaderTab[] => {
	// Only pick up tabs from active modules
	const moduleTabs = uiStore.moduleTabs[pageType.value];
	const activeModules = Object.keys(moduleTabs).filter(
		(module) =>
			settingsStore.isModuleActive(module) &&
			// Agents are listed in the Automations tab with workflows, so the module has no tab of its own.
			module !== 'agents',
	);
	const tabs = activeModules.flatMap((module) => moduleTabs[module]);
	return tabs;
});

const ACTION_TYPES = {
	WORKFLOW: 'workflow',
	CREDENTIAL: 'credential',
	FOLDER: 'folder',
	DATA_TABLE: 'dataTable',
	VARIABLE: 'variable',
	AGENT: 'agent',
	APP: 'app',
	MCP_SERVER: 'mcpServer',
	SELF_HEALING: 'selfHealing',
} as const satisfies Record<string, SlotProjectHeaderMainButton | 'folder'>;
type ActionTypes = (typeof ACTION_TYPES)[keyof typeof ACTION_TYPES];

const createWorkflowButton = computed(() => ({
	value: ACTION_TYPES.WORKFLOW,
	label: i18n.baseText('projects.menu.create.workflow'),
	icon: sourceControlStore.preferences.branchReadOnly ? ('lock' as IconName) : undefined,
	size: 'mini' as const,
	disabled:
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(homeProject.value?.scopes).workflow.create,
}));

const createCredentialButton = computed(() => ({
	value: ACTION_TYPES.CREDENTIAL,
	label: i18n.baseText('projects.menu.create.credential'),
	icon: sourceControlStore.preferences.branchReadOnly ? ('lock' as IconName) : undefined,
	size: 'mini' as const,
	disabled:
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(homeProject.value?.scopes).credential.create,
}));

const createDataTableButton = computed(() => ({
	value: ACTION_TYPES.DATA_TABLE,
	label: i18n.baseText('projects.menu.create.dataTable'),
	icon: sourceControlStore.preferences.branchReadOnly ? ('lock' as IconName) : undefined,
	size: 'mini' as const,
	disabled:
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(homeProject.value?.scopes)?.dataTable?.create,
}));

const createVariableButton = computed(() => ({
	value: ACTION_TYPES.VARIABLE,
	label: i18n.baseText('projects.menu.create.variable'),
	icon: sourceControlStore.preferences.branchReadOnly ? ('lock' as IconName) : undefined,
	size: 'mini' as const,
	disabled:
		sourceControlStore.preferences.branchReadOnly ||
		!settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables] ||
		(!projectVariablePermissions.value.create && !globalVariablesPermissions.value.create),
}));

const createAgentButton = computed(() => ({
	value: ACTION_TYPES.AGENT,
	label: i18n.baseText('projects.menu.create.agent'),
	size: 'mini' as const,
	disabled: props.disableAgentCreation || !canCreateAgent.value,
}));

const canCreateApp = computed(
	() =>
		settingsStore.isAppsEnabled &&
		!sourceControlStore.preferences.branchReadOnly &&
		Boolean(getResourcePermissions(homeProject.value?.scopes).app?.create),
);
const createAppButton = computed(() => ({
	value: ACTION_TYPES.APP,
	label: i18n.baseText('projects.header.create.app'),
	size: 'mini' as const,
	disabled: !canCreateApp.value,
}));

const isCustomMcpServersEnabled = computed(() => customMcpServersEnabled());
const createMcpServerButton = computed(() => ({
	value: ACTION_TYPES.MCP_SERVER,
	label: i18n.baseText('mcpServers.create.button'),
	icon: sourceControlStore.preferences.branchReadOnly ? ('lock' as IconName) : undefined,
	size: 'mini' as const,
	// On Overview the dialog lets the builder pick a project, so the check uses the home project.
	disabled:
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(homeProject.value?.scopes).mcpServer?.create,
}));

const createSelfHealingButton = computed(() => ({
	value: ACTION_TYPES.SELF_HEALING,
	label: i18n.baseText('selfHealing.config.create'),
	icon: sourceControlStore.preferences.branchReadOnly ? ('lock' as IconName) : undefined,
	size: 'mini' as const,
	// The loaded project must be the one in the route, or the new configuration lands in the wrong one.
	disabled:
		sourceControlStore.preferences.branchReadOnly ||
		projectsStore.currentProject?.id !== route?.params?.projectId ||
		!canConfigureSelfHealing(projectsStore.currentProject),
}));

const selectedMainButtonType = computed(() => {
	if (props.mainButton === ACTION_TYPES.AGENT && !settingsStore.isAgentsEnabled) {
		return ACTION_TYPES.WORKFLOW;
	}
	if (props.mainButton === ACTION_TYPES.APP && !settingsStore.isAppsEnabled) {
		return ACTION_TYPES.WORKFLOW;
	}
	if (props.mainButton === ACTION_TYPES.MCP_SERVER && !isCustomMcpServersEnabled.value) {
		return ACTION_TYPES.WORKFLOW;
	}
	return props.mainButton ?? ACTION_TYPES.WORKFLOW;
});

const mainButtonConfig = computed(() => {
	switch (selectedMainButtonType.value) {
		case ACTION_TYPES.CREDENTIAL:
			return createCredentialButton.value;
		case ACTION_TYPES.DATA_TABLE:
			return createDataTableButton.value;
		case ACTION_TYPES.VARIABLE:
			return createVariableButton.value;
		case ACTION_TYPES.SELF_HEALING:
			return createSelfHealingButton.value;
		case ACTION_TYPES.AGENT:
			return createAgentButton.value;
		case ACTION_TYPES.APP:
			return createAppButton.value;
		case ACTION_TYPES.MCP_SERVER:
			return createMcpServerButton.value;
		case ACTION_TYPES.WORKFLOW:
		default:
			return createWorkflowButton.value;
	}
});

const menu = computed(() => {
	const items: Array<UserAction<IUser>> = [];

	// Add workflow to menu if it's not the main button
	if (selectedMainButtonType.value !== ACTION_TYPES.WORKFLOW) {
		items.push({
			value: ACTION_TYPES.WORKFLOW,
			label: i18n.baseText('projects.menu.create.workflow'),
			disabled:
				sourceControlStore.preferences.branchReadOnly ||
				!getResourcePermissions(homeProject.value?.scopes).workflow.create,
		});
	}

	if (settingsStore.isAgentsEnabled && selectedMainButtonType.value !== ACTION_TYPES.AGENT) {
		items.push({
			value: ACTION_TYPES.AGENT,
			label: i18n.baseText('projects.menu.create.agent'),
			disabled: createAgentButton.value.disabled,
		});
	}

	// Add credential to menu if it's not the main button
	if (selectedMainButtonType.value !== ACTION_TYPES.CREDENTIAL) {
		items.push({
			value: ACTION_TYPES.CREDENTIAL,
			label: i18n.baseText('projects.menu.create.credential'),
			disabled:
				sourceControlStore.preferences.branchReadOnly ||
				!getResourcePermissions(homeProject.value?.scopes).credential.create,
		});
	}

	if (
		selectedMainButtonType.value !== ACTION_TYPES.VARIABLE &&
		settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables]
	) {
		items.push({
			value: ACTION_TYPES.VARIABLE,
			label: i18n.baseText('projects.menu.create.variable'),
			disabled:
				sourceControlStore.preferences.branchReadOnly ||
				!getResourcePermissions(homeProject.value?.scopes).projectVariable.create,
		});
	}

	if (showFolders.value && !props.hideFolderCreation) {
		items.push({
			value: ACTION_TYPES.FOLDER,
			label: i18n.baseText('projects.menu.create.folder'),
			disabled:
				sourceControlStore.preferences.branchReadOnly ||
				!getResourcePermissions(homeProject.value?.scopes).folder.create,
		});
	}

	if (
		settingsStore.isDataTableFeatureEnabled &&
		selectedMainButtonType.value !== ACTION_TYPES.DATA_TABLE
	) {
		// TODO: this should probably be moved to the module descriptor as a setting
		items.push({
			value: ACTION_TYPES.DATA_TABLE,
			label: i18n.baseText('projects.menu.create.dataTable'),
			disabled:
				sourceControlStore.preferences.branchReadOnly ||
				!getResourcePermissions(homeProject.value?.scopes)?.dataTable?.create,
		});
	}

	if (settingsStore.isAppsEnabled && selectedMainButtonType.value !== ACTION_TYPES.APP) {
		items.push({
			value: ACTION_TYPES.APP,
			label: i18n.baseText('projects.header.create.app'),
			disabled: !canCreateApp.value,
		});
	}

	if (isCustomMcpServersEnabled.value && selectedMainButtonType.value !== ACTION_TYPES.MCP_SERVER) {
		items.push({
			value: ACTION_TYPES.MCP_SERVER,
			label: i18n.baseText('mcpServers.create.button'),
			disabled: createMcpServerButton.value.disabled,
		});
	}

	return items;
});

const showProjectIcon = computed(() => {
	return (
		!isPagePathShown() &&
		!projectPages.isOverviewSubPage &&
		!projectPages.isSharedSubPage &&
		!isPersonalProject.value
	);
});

function isCredentialsListView(routeName: string) {
	const CREDENTIAL_VIEWS: string[] = [
		VIEWS.PROJECTS_CREDENTIALS,
		VIEWS.CREDENTIALS,
		VIEWS.SHARED_CREDENTIALS,
	];

	return CREDENTIAL_VIEWS.includes(routeName);
}

function isWorkflowListView(routeName: string) {
	const WORKFLOWS_VIEWS: string[] = [
		VIEWS.PROJECTS_WORKFLOWS,
		VIEWS.WORKFLOWS,
		VIEWS.SHARED_WORKFLOWS,
		VIEWS.PROJECTS_FOLDERS,
	];

	return WORKFLOWS_VIEWS.includes(routeName);
}

function getUIContext(routeName: string) {
	if (isCredentialsListView(routeName)) {
		return 'credentials_list';
	} else if (isWorkflowListView(routeName)) {
		return 'workflow_list';
	} else {
		return;
	}
}

type CreateSource = 'button' | 'dropdown';

const actions: Record<ActionTypes, (projectId: string, source: CreateSource) => void> = {
	[ACTION_TYPES.WORKFLOW]: (projectId: string) => {
		void router.push({
			name: VIEWS.NEW_WORKFLOW,
			query: {
				projectId,
				parentFolderId: route.params.folderId as string,
				uiContext: getUIContext(route.name?.toString() ?? ''),
			},
		});
	},
	[ACTION_TYPES.CREDENTIAL]: (projectId: string) => {
		void router.push({
			name: VIEWS.PROJECTS_CREDENTIALS,
			params: {
				projectId,
				credentialId: 'create',
			},
			query: {
				uiContext: getUIContext(route.name?.toString() ?? ''),
			},
		});
	},
	[ACTION_TYPES.FOLDER]: () => {
		emit('createFolder');
	},
	[ACTION_TYPES.DATA_TABLE]: (projectId: string) => {
		void router.push({
			name: PROJECT_DATA_TABLES,
			params: { projectId, new: 'new' },
		});
	},
	[ACTION_TYPES.VARIABLE]: () => {
		uiStore.openModalWithData({ name: VARIABLE_MODAL_KEY, data: { mode: 'new' } });
		telemetry.track('User clicked header add variable button');
	},
	[ACTION_TYPES.SELF_HEALING]: (projectId) => {
		void router.push({
			name: SELF_HEALING_CONFIGURATION_VIEW,
			params: { projectId, configurationId: 'new' },
		});
	},
	[ACTION_TYPES.AGENT]: (projectId, source) => {
		createAgent(source, projectId);
	},
	[ACTION_TYPES.APP]: (projectId) => {
		createApp(projectId);
	},
	[ACTION_TYPES.MCP_SERVER]: (projectId) => {
		void openCreateMcpServerDialog(projectPages.isOverviewSubPage ? undefined : projectId);
	},
} as const;

const projectDescription = computed(() => {
	if (projectPages.isProjectsSubPage) {
		return projectsStore.currentProject?.description;
	}

	return null;
});

// One "…" menu holds every action on the project, then the actions of the open page. The
// project actions show only next to the project name, not in a page path such as a folder.
const PROJECT_MENU_FAVORITE = 'project-favorite';
const PROJECT_MENU_SETTINGS = 'project-settings';

const headerMenuItems = computed<Array<DropdownMenuItemProps<string>>>(() => {
	const settingsItem: DropdownMenuItemProps<string> | null =
		showSettings.value && route.name !== VIEWS.PROJECT_SETTINGS
			? {
					id: PROJECT_MENU_SETTINGS,
					testId: 'project-settings-btn',
					label: i18n.baseText('projects.settings'),
					icon: { type: 'icon', value: 'settings' },
				}
			: null;
	// In a page path, such as a folder, the menu acts on the open page. Project settings is
	// only a way to the settings page, so it stays at the end. The other project actions are
	// on the project page, one click away through the project name in the path.
	if (isPagePathShown()) {
		const pageItems = props.menuItems ?? [];
		if (!settingsItem) return pageItems;
		return [...pageItems, { ...settingsItem, divided: pageItems.length > 0 }];
	}
	const projectItems: Array<DropdownMenuItemProps<string>> = [];
	if (settingsItem) projectItems.push(settingsItem);
	if (isTeamProject.value) {
		// The filled star shows that the project is a favorite.
		projectItems.push({
			id: PROJECT_MENU_FAVORITE,
			testId: 'project-favorite-btn',
			label: i18n.baseText(isProjectFavorited.value ? 'favorites.remove' : 'favorites.add'),
			icon: { type: 'icon', value: isProjectFavorited.value ? 'star-filled' : 'star' },
		});
	}
	const pageItems = props.menuItems ?? [];
	if (projectItems.length && pageItems.length) {
		return [...projectItems, { ...pageItems[0], divided: true }, ...pageItems.slice(1)];
	}
	return [...projectItems, ...pageItems];
});

// The project name in a page path leads back to the project.
const projectRootRoute = computed(() => ({
	name: VIEWS.PROJECTS_WORKFLOWS,
	params: { projectId: route.params?.projectId },
}));

async function onHeaderMenuSelect(id: string) {
	if (id === PROJECT_MENU_FAVORITE) {
		await onToggleProjectFavorite();
	} else if (id === PROJECT_MENU_SETTINGS) {
		await router.push({
			name: VIEWS.PROJECT_SETTINGS,
			params: { projectId: settingsProjectId.value },
		});
	} else {
		emit('menuSelect', id);
	}
}

const projectHeaderRef = ref<HTMLElement | null>(null);
const projectInfoRef = ref<HTMLElement | null>(null);
const { width: projectInfoWidth } = useElementSize(projectInfoRef);

const projectSubtitleFontSizeInPxs = ref<number | null>(null);

useResizeObserver(projectHeaderRef, () => {
	if (!projectHeaderRef.value) {
		return;
	}

	const projectSubtitleEl = projectHeaderRef.value.querySelector(
		'span[data-test-id="project-subtitle"]',
	);
	if (projectSubtitleEl) {
		const computedStyle = window.getComputedStyle(projectSubtitleEl);
		projectSubtitleFontSizeInPxs.value = parseFloat(computedStyle.fontSize);
	}
});

const projectDescriptionTruncated = computed(() => {
	if (!projectDescription.value) {
		return '';
	}

	// Fallback to N8nText component default font-size, small
	const fontSizeInPixels = projectSubtitleFontSizeInPxs.value ?? 14;
	return truncateTextToFitWidth(projectDescription.value, projectInfoWidth.value, fontSizeInPixels);
});

const onSelect = (action: string, source: CreateSource) => {
	const executableAction = actions[action as ActionTypes];
	if (!homeProject.value) {
		return;
	}

	executableAction(homeProject.value.id, source);
};
</script>

<template>
	<div>
		<div ref="projectHeaderRef" :class="$style.projectHeader">
			<div :class="$style.projectDetails">
				<ProjectIcon v-if="showProjectIcon" :icon="headerIcon" :border-less="true" size="medium" />
				<div ref="projectInfoRef" :class="$style.projectInfo">
					<div :class="$style.titleRow">
						<nav
							v-if="isPagePathShown()"
							:class="$style.pagePath"
							:aria-label="i18n.baseText('projects.header.pagePath')"
							data-test-id="project-page-path"
						>
							<RouterLink
								:to="projectRootRoute"
								:class="$style.pagePathRoot"
								:title="projectName ?? undefined"
								data-test-id="project-name"
							>
								{{ projectName }}
							</RouterLink>
							<N8nIcon icon="chevron-right-12" :size="12" :class="$style.pagePathSeparator" />
							<!-- A page can continue the path, such as a list that shows the open folder. -->
							<slot name="page" :page="currentPage">
								<N8nText
									:class="$style.projectName"
									:title="currentPage?.label"
									bold
									tag="h2"
									step="xl"
									aria-current="page"
									data-test-id="project-page-name"
									>{{ currentPage?.label }}</N8nText
								>
							</slot>
						</nav>
						<N8nText
							v-else-if="projectName"
							:class="$style.projectName"
							:title="projectName"
							bold
							tag="h2"
							step="xl"
							data-test-id="project-name"
							>{{ projectName }}</N8nText
						>
						<N8nPreviewBadge
							v-if="isPagePathShown() && currentPage?.pagePreview"
							data-test-id="project-page-preview"
						/>
						<N8nDropdownMenu
							v-if="headerMenuItems.length"
							:items="headerMenuItems"
							placement="bottom-start"
							content-test-id="project-header-actions-dropdown"
							@select="onHeaderMenuSelect"
						>
							<template #trigger>
								<N8nIconButton
									variant="ghost"
									icon="ellipsis-12"
									size="medium"
									:aria-label="i18n.baseText('projects.header.moreActions')"
									data-test-id="project-header-actions"
								/>
							</template>
						</N8nDropdownMenu>
						<PromotionPreviewBadges :class="$style.promotionBadges" />
					</div>
					<div
						v-if="projectDescription && !isPagePathShown()"
						:class="$style.projectDescriptionWrapper"
					>
						<N8nText
							:class="$style.descriptionText"
							color="text-light"
							data-test-id="project-subtitle"
						>
							{{ projectDescriptionTruncated || projectDescription }}
						</N8nText>
						<div v-if="projectDescriptionTruncated" :class="$style.tooltip">
							<N8nText color="text-light">{{ projectDescription }}</N8nText>
						</div>
					</div>
				</div>
			</div>
			<div v-if="route.name !== VIEWS.PROJECT_SETTINGS" :class="[$style.headerActions]">
				<!-- The list search sits next to the main button. It works in a read-only environment,
				so it stays outside the read-only tooltip. -->
				<div
					v-if="setListSearchTarget"
					:ref="onListSearchTargetRef"
					:class="$style.listSearch"
					data-test-id="project-header-list-search"
				/>
				<N8nTooltip
					:disabled="!sourceControlStore.preferences.branchReadOnly"
					:content="i18n.baseText('readOnlyEnv.cantAdd.any')"
				>
					<div :class="$style.headerActionGroup">
						<ReadyToRunButton :has-active-callouts="props.hasActiveCallouts" />
						<ProjectCreateResource
							v-if="!props.hideCreateButton"
							data-test-id="add-resource-buttons"
							:actions="menu"
							variant="brand"
							:disabled="sourceControlStore.preferences.branchReadOnly"
							@action="(action: string) => onSelect(action, 'dropdown')"
						>
							<N8nButton
								:data-test-id="`add-resource-${selectedMainButtonType}`"
								v-bind="mainButtonConfig"
								size="medium"
								variant="brand"
								@click="onSelect(selectedMainButtonType, 'button')"
							/>
						</ProjectCreateResource>
					</div>
				</N8nTooltip>
			</div>
		</div>
		<!-- The pages on the left, and the list search, sort and filter on the right. The list
		controls work in a read-only environment, so they stay outside the read-only tooltip. -->
		<div
			v-if="showTabs || setListToolbarTarget"
			:class="[$style.actions, { [$style.actionsWithoutTabs]: !showTabs }]"
		>
			<ProjectTabs
				v-if="showTabs"
				:class="$style.tabs"
				variant="filled"
				:page-type="pageType"
				:show-executions="!projectPages.isSharedSubPage"
				:additional-tabs="customProjectTabs"
			/>
			<div
				v-if="setListToolbarTarget && route.name !== VIEWS.PROJECT_SETTINGS"
				:ref="onListToolbarTargetRef"
				:class="$style.listToolbar"
				data-test-id="project-header-list-toolbar"
			/>
		</div>
		<!-- Content under the tabs, such as the insights summary of the page -->
		<slot></slot>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/breakpoints';
@use '@n8n/design-system/css/mixins/utils';

.projectHeader {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--sm);
	min-height: var(--spacing--2xl);
}

.projectDetails {
	display: flex;
	align-items: flex-start;
	flex: 1;
	min-width: 0;
}

.projectInfo {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-width: 0;
	gap: var(--spacing--4xs);
}

.projectName {
	@include utils.utils-ellipsis;
	min-width: 0;
}

.promotionBadges {
	flex-shrink: 0;
}

.actions {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	margin: var(--spacing--xs) 0 var(--spacing--xs);
	// A hairline under the whole row separates the header from the list.
	padding-bottom: var(--spacing--xs);
	border-bottom: var(--border-width, 1px) solid var(--border-color--subtle);
}

// Without tabs, the list controls still sit on the right.
.actionsWithoutTabs {
	justify-content: flex-end;
}

.tabs {
	flex: 1;
	min-width: 0;
}

// Every control in the header row sits the same distance from the next one: the list search,
// sort and filter, the secondary actions and the main button.
.headerActions,
.headerActionGroup {
	--project-header--control-gap: var(--spacing--2xs);
	display: flex;
	align-items: center;
	gap: var(--project-header--control-gap);
}

.listSearch {
	display: flex;
	align-items: center;

	&:empty {
		display: none;
	}
}

.listToolbar {
	--resource-list-toolbar--gap: var(--spacing--2xs);

	display: flex;
	align-items: center;
	flex: none;

	&:empty {
		display: none;
	}
}

.projectDescriptionWrapper {
	position: relative;

	&:hover .tooltip {
		display: block;
	}
}

.descriptionText {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.tooltip {
	display: none;
	position: absolute;
	top: 0;
	left: calc(-1 * var(--spacing--3xs));
	background-color: var(--color--background--light-2);
	padding: 0 var(--spacing--3xs) var(--spacing--3xs);
	z-index: 10;
	white-space: normal;
	border-radius: 6px;
	box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
}

.pagePath {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
}

// The page name carries the weight.
.pagePathRoot {
	@include utils.utils-ellipsis;
	min-width: 0;
	color: var(--text-color--subtle);
	font-size: var(--font-size--xl);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--sm);
	text-decoration: none;
	// The project name gives way first, so the page name stays readable.
	flex-shrink: 1;

	&:hover {
		color: var(--text-color);
	}
}

.pagePathSeparator {
	flex-shrink: 0;
	color: var(--text-color--subtler);
}

.titleRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--md);
}

@include breakpoints.breakpoint('xs-only') {
	.projectHeader {
		flex-direction: column;
		align-items: flex-start;
		gap: var(--spacing--xs);
	}

	.projectDetails {
		width: 100%;
	}

	.headerActions {
		margin-left: auto;
	}
}
</style>
