<script setup lang="ts">
import { computed, defineAsyncComponent, inject, ref, useSlots } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useElementSize, useResizeObserver } from '@vueuse/core';
import type { TabOptions, UserAction } from '@n8n/design-system';
import type { SlotProjectHeaderMainButton, SlotProjectHeaderProps } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { ProjectTypes } from '../projects.types';
import { useProjectsStore } from '../projects.store';
import { canConfigureSelfHealing, selfHealingLocation } from '../projects.utils';
import ProjectTabs from './ProjectTabs.vue';
import {
	useAppNavigation,
	type AppNavLink,
	type AppNavProject,
} from '@/app/components/appNavigation/useAppNavigation';
import ProjectSwitcher from '@/app/components/appNavigation/ProjectSwitcher.vue';
import { useCreateProjectAction } from '@/app/components/appNavigation/useCreateProjectAction';
import { ResourceListToolbarTargetKey } from '@/app/components/layouts/resourceListToolbar';
import ProjectIcon from './ProjectIcon.vue';
import { getResourcePermissions } from '@n8n/permissions';
import { EnterpriseEditionFeature, VIEWS } from '@/app/constants';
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
import {
	PERSONAL_SELF_HEALING_VIEW,
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
} from '@n8n/frontend-constants/self-healing';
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
import { openCreateMcpServerDialog } from '@n8n/frontend-module-mcp-servers';
import { customMcpServersEnabled } from '@/experiments/customMcpServers/customMcpServersEnabled';

// Lazy, so the badges and their preview code stay out of the boot chunk.
const PromotionPreviewBadges = defineAsyncComponent(loadPromotionPreviewBadges);

// A list page puts its search, sort and filters at the end of the tab row
const setListToolbarTarget = inject(ResourceListToolbarTargetKey, undefined);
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
	}
>();

const emit = defineEmits<{
	createFolder: [];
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

const homeProject = computed(() => projectsStore.currentProject ?? projectsStore.personalProject);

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

const projectPermissions = computed(
	() => getResourcePermissions(projectsStore.currentProject?.scopes).project,
);
const projectVariablePermissions = computed(
	() => getResourcePermissions(projectsStore.currentProject?.scopes).projectVariable,
);
const globalVariablesPermissions = computed(
	() => getResourcePermissions(usersStore.currentUser?.globalScopes).variable,
);

const externalSecretsProviderPermissions = computed(
	() => getResourcePermissions(projectsStore.currentProject?.scopes).externalSecretsProvider,
);

const showSettings = computed(
	() =>
		!!route?.params?.projectId &&
		// Each section of the settings page is entered by its own scope, so any one
		// of them is enough to reach the page.
		(!!projectPermissions.value.update ||
			!!projectPermissions.value.manageMembers ||
			!!externalSecretsProviderPermissions.value.read) &&
		projectsStore.currentProject?.type === ProjectTypes.Team,
);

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

// While the navigation panel is collapsed, the title shows the path to the page, such as
// "Monetization > Credentials", so the user still sees which page is open. The path only
// tells where the page is: the rail and the floating panel do the navigation.
const navigation = useAppNavigation();
const currentPage = computed(() => navigation.currentLocation.value?.page);

// The navigation panel lists the pages of Overview and of the user's projects. The shared
// pages, and a project that the panel does not list, such as another user's personal
// project that an admin opens, keep the tabs, so their pages stay reachable.
const showTabs = computed(
	() =>
		pageType.value === 'shared' ||
		(pageType.value === 'project' && !!projectsStore.currentProject && !currentPage.value),
);
const showPagePath = computed(
	() =>
		(uiStore.sidebarMenuCollapsed ?? false) && !showTabs.value && currentPage.value !== undefined,
);
const slots = useSlots();
// The navigation lists no page for a project that the user is not a member of, such as
// another user's personal project. A view that continues the path still shows it.
// `slots` is not reactive in production builds, so these are functions that each render
// calls again, not computed values that would keep the first answer.
const showPagePathWithoutPage = () =>
	currentPage.value === undefined &&
	pageType.value !== 'shared' &&
	!!projectName.value &&
	!!slots.page;
const isPagePathShown = () =>
	(showPagePath.value && !!projectName.value && !!currentPage.value) || showPagePathWithoutPage();

// Each part of the path switches: the project to another project, the page to another page.
const pathProject = computed(() => navigation.currentLocation.value?.project);
const { showCreateProject, createProjectDisabledReason, createProject } =
	useCreateProjectAction('project_header');

async function onSwitchProject(project: AppNavProject) {
	await router.push(navigation.switchTarget(project));
}

async function onOpenFavorite(link: AppNavLink) {
	if (link.to) await router.push(link.to);
}

const pathPages = computed(() => navigation.currentLocation.value?.pages ?? []);
const pathPageItems = computed<Array<DropdownMenuItemProps<string>>>(() =>
	pathPages.value.map((link) => ({
		id: link.id,
		label: link.label,
		icon: { type: 'icon', value: link.icon as IconName },
		checked: link.active,
		testId: 'project-page-switcher-item',
	})),
);

async function onSelectPage(id: string) {
	const link = pathPages.value.find((entry) => entry.id === id);
	if (!link || link.active) return;
	if (link.to) await router.push(link.to);
	else link.action?.();
}
// While the panel is open, its header names the project, so the title names the page.
const pageTitle = computed(() =>
	!(uiStore.sidebarMenuCollapsed ?? false) && !showTabs.value
		? currentPage.value?.label
		: undefined,
);

const personalSelfHealingTab = computed((): TabOptions<string> | null => {
	const project = projectsStore.currentProject;
	if (
		pageType.value !== 'project' ||
		!project ||
		project.id !== route?.params?.projectId ||
		selfHealingLocation(project) !== 'personalTab' ||
		!canConfigureSelfHealing(project)
	) {
		return null;
	}
	return {
		label: i18n.baseText('selfHealing.config.heading'),
		value: PERSONAL_SELF_HEALING_VIEW,
		preview: true,
		to: { name: PERSONAL_SELF_HEALING_VIEW, params: { projectId: project.id } },
	};
});

const customProjectTabs = computed((): Array<TabOptions<string>> => {
	// Only pick up tabs from active modules
	const moduleTabs = uiStore.moduleTabs[pageType.value];
	const activeModules = Object.keys(moduleTabs).filter(
		(module) =>
			settingsStore.isModuleActive(module) &&
			(module !== 'agents' || settingsStore.isAgentsEnabled),
	);
	const tabs = activeModules.flatMap((module) => moduleTabs[module]);
	return personalSelfHealingTab.value ? [...tabs, personalSelfHealingTab.value] : tabs;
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
	disabled: sourceControlStore.preferences.branchReadOnly || !personalSelfHealingTab.value,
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

	if (settingsStore.isAgentsEnabled && selectedMainButtonType.value !== ACTION_TYPES.AGENT) {
		items.push({
			value: ACTION_TYPES.AGENT,
			label: i18n.baseText('projects.menu.create.agent'),
			disabled: createAgentButton.value.disabled,
		});
	}

	if (settingsStore.isAppsEnabled && selectedMainButtonType.value !== ACTION_TYPES.APP) {
		items.push({
			value: ACTION_TYPES.APP,
			label: i18n.baseText('projects.header.create.app'),
			disabled: !canCreateApp.value,
		});
	}

	return items;
});

const showProjectIcon = computed(() => {
	return (
		!pageTitle.value &&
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
			name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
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
		openCreateMcpServerDialog(projectPages.isOverviewSubPage ? undefined : projectId);
	},
} as const;

const projectDescription = computed(() => {
	if (projectPages.isProjectsSubPage) {
		return projectsStore.currentProject?.description;
	}

	return null;
});

const favoriteIcon = computed(() => (isProjectFavorited.value ? 'star-filled' : 'star'));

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
				<ProjectIcon
					v-if="showProjectIcon && !(isPagePathShown() && pathProject)"
					:icon="headerIcon"
					:border-less="true"
					size="medium"
				/>
				<div ref="projectInfoRef" :class="$style.projectInfo">
					<div :class="$style.titleRow">
						<nav
							v-if="(showPagePath && projectName && currentPage) || showPagePathWithoutPage()"
							:class="$style.pagePath"
							:aria-label="i18n.baseText('projects.header.pagePath')"
							data-test-id="project-page-path"
						>
							<ProjectSwitcher
								v-if="pathProject"
								:class="$style.pagePathRootGroup"
								:project="pathProject"
								:projects="navigation.projects.value"
								:favorites="navigation.favorites.value"
								:show-create="showCreateProject"
								:create-disabled-reason="createProjectDisabledReason"
								@select="onSwitchProject"
								@open="onOpenFavorite"
								@create="createProject"
							>
								<template #trigger>
									<button
										type="button"
										:class="[$style.pagePathMenuButton, $style.pagePathRootButton]"
										:title="projectName ?? undefined"
										:aria-label="
											i18n.baseText('appNavigation.projectSwitcher.label', {
												interpolate: { project: pathProject.label },
											})
										"
										data-test-id="project-page-path-project-switcher"
									>
										<ProjectIcon
											:icon="pathProject.icon"
											border-less
											size="small"
											color="text-base"
										/>
										<span :class="$style.pagePathRootLabel" data-test-id="project-name">
											{{ projectName }}
										</span>
										<N8nIcon icon="chevron-down" size="small" :class="$style.pagePathChevron" />
									</button>
								</template>
							</ProjectSwitcher>
							<span
								v-else
								:class="$style.pagePathRoot"
								:title="projectName ?? undefined"
								data-test-id="project-name"
							>
								{{ projectName }}
							</span>
							<span :class="$style.pagePathSeparator" aria-hidden="true">/</span>
							<!-- A page can continue the path, such as a list that shows the open folder. -->
							<slot name="page" :page="currentPage">
								<N8nText
									:class="$style.pagePathPageHeading"
									bold
									tag="h2"
									step="xl"
									data-test-id="project-page-name"
								>
									<N8nDropdownMenu
										v-if="pathPageItems.length > 1"
										:items="pathPageItems"
										placement="bottom-start"
										max-height="360px"
										content-test-id="project-page-switcher-menu"
										@select="onSelectPage"
									>
										<template #trigger>
											<button
												type="button"
												:class="$style.pagePathMenuButton"
												:title="currentPage?.label"
												aria-current="page"
												:aria-label="
													i18n.baseText('projects.header.pageSwitcher.label', {
														interpolate: { page: currentPage?.label ?? '' },
													})
												"
												data-test-id="project-page-switcher"
											>
												<span :class="$style.projectName">{{ currentPage?.label }}</span>
												<N8nIcon icon="chevron-down" size="small" :class="$style.pagePathChevron" />
											</button>
										</template>
									</N8nDropdownMenu>
									<span
										v-else
										:class="$style.projectName"
										:title="currentPage?.label"
										aria-current="page"
									>
										{{ currentPage?.label }}
									</span>
								</N8nText>
							</slot>
						</nav>
						<template v-else-if="pageTitle && currentPage">
							<slot name="page" :page="currentPage">
								<N8nText
									:class="$style.projectName"
									:title="pageTitle"
									bold
									tag="h2"
									step="xl"
									data-test-id="project-page-name"
									>{{ pageTitle }}</N8nText
								>
							</slot>
						</template>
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
							v-if="(pageTitle || isPagePathShown()) && currentPage?.pagePreview"
							data-test-id="project-page-preview"
						/>
						<!-- The star belongs to the project, so it shows only next to the project name. -->
						<N8nIconButton
							v-if="isTeamProject && !pageTitle && !isPagePathShown()"
							:class="[$style.favoriteBtn, isProjectFavorited && $style.favoriteBtnActive]"
							:icon="favoriteIcon"
							:aria-label="i18n.baseText(isProjectFavorited ? 'favorites.remove' : 'favorites.add')"
							variant="ghost"
							size="medium"
							data-test-id="project-favorite-btn"
							@click.stop="onToggleProjectFavorite"
						/>
						<PromotionPreviewBadges :class="$style.promotionBadges" />
					</div>
					<div v-if="projectDescription && !pageTitle" :class="$style.projectDescriptionWrapper">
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
				<!-- The list search, sort and filter sit before the main button on every page. They
				stay outside the read-only tooltip, because they work in a read-only environment. -->
				<div
					v-if="setListToolbarTarget"
					:ref="onListToolbarTargetRef"
					:class="$style.listToolbar"
					data-test-id="project-header-list-toolbar"
				/>
				<N8nTooltip
					:disabled="!sourceControlStore.preferences.branchReadOnly"
					:content="i18n.baseText('readOnlyEnv.cantAdd.any')"
				>
					<div :class="$style.headerActionGroup">
						<ReadyToRunButton :has-active-callouts="props.hasActiveCallouts" />
						<!-- Secondary actions sit before the main button, so it stays at the end of the row. -->
						<slot name="actions"></slot>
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
		<slot></slot>
		<div v-if="showTabs" :class="$style.actions">
			<ProjectTabs
				:class="$style.tabs"
				:page-type="pageType"
				:show-executions="!projectPages.isSharedSubPage"
				:show-settings="showSettings"
				:additional-tabs="customProjectTabs"
			/>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/breakpoints';
@use '@n8n/design-system/css/mixins/focus';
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
	align-items: flex-end;
	gap: var(--spacing--sm);
	margin: var(--spacing--2xs) 0 var(--spacing--xs);
	// A hairline under the whole tab row; the active tab underline paints over it.
	box-shadow: inset 0 calc(-1 * var(--border-width, 1px)) 0 var(--border-color);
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

.listToolbar {
	display: flex;
	align-items: center;
	--resource-list-toolbar--gap: var(--project-header--control-gap);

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

.favoriteBtn {
	flex-shrink: 0;
	cursor: pointer;
	color: var(--color--text--tint-2);
	opacity: 0.8;

	&.favoriteBtnActive {
		color: var(--color--yellow-500);
	}
}

.pagePath {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
}

// A project the navigation does not list: its name, as plain text.
.pagePathRoot {
	@include utils.utils-ellipsis;
	min-width: 0;
	color: var(--text-color--subtle);
	font-size: var(--font-size--xl);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--sm);
	// The project name gives way first, so the page name stays readable.
	flex-shrink: 1;
}

.pagePathSeparator {
	flex-shrink: 0;
	color: var(--text-color--subtler);
	font-size: var(--font-size--xl);
	font-weight: var(--font-weight--regular);
	line-height: var(--line-height--sm);
	user-select: none;
}

// The project name gives way first, so the page name stays readable.
.pagePathRootGroup {
	display: flex;
	min-width: 0;
	flex-shrink: 1;
}

.pagePathPageHeading {
	display: flex;
	min-width: 0;
	flex-shrink: 0;
	max-width: 70%;
}

// Each part of the path is one ghost button: its whole width opens its menu.
.pagePathMenuButton {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
	height: var(--height--md);
	padding-inline: var(--spacing--3xs);
	border: none;
	border-radius: var(--radius);
	background-color: transparent;
	color: inherit;
	font: inherit;
	text-decoration: none;
	cursor: pointer;
	transition:
		background-color var(--duration--snappy) var(--easing--ease-out),
		color var(--duration--snappy) var(--easing--ease-out);

	&:hover,
	&[data-state='open'] {
		background-color: var(--background--hover);
	}

	&:active {
		background-color: var(--background--active);
	}

	@include focus.focus-visible-ring;
}

// The project is where the page lives; the page name carries the weight.
.pagePathRootButton {
	max-width: 100%;
	// The icon brings its own inset, so the button needs none before it.
	padding-inline-start: 0;
	color: var(--text-color--subtle);
	font-size: var(--font-size--md);

	&:hover,
	&[data-state='open'] {
		color: var(--text-color);
	}
}

.pagePathRootLabel {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--xl);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--sm);
}

// A path without a project starts with its label.
a.pagePathRootButton {
	padding-inline-start: var(--spacing--3xs);
}

.pagePathChevron {
	flex-shrink: 0;
	color: var(--text-color--subtler);
	transition:
		transform var(--duration--snappy) var(--easing--ease-out),
		color var(--duration--snappy) var(--easing--ease-out);

	.pagePathMenuButton:hover &,
	.pagePathMenuButton[data-state='open'] & {
		color: var(--text-color--subtle);
	}

	.pagePathMenuButton[data-state='open'] & {
		transform: rotate(180deg);
	}
}

@media (prefers-reduced-motion: reduce) {
	.pagePathMenuButton,
	.pagePathChevron {
		transition: none;
	}
}

.titleRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--md);
}

.projectDetails:hover .favoriteBtn {
	opacity: 1;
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
